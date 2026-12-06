/** 合成详情证据驱动真实MV3发现分组；不作为实站或跨设备验收。 */
import { test, expect, type Page, type Worker, type BrowserContext } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, seedExtensionStorage } from '../../scripts/extensionHarness';
import { options, dashboard, send, exported, fixtureProxy } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { changeSubscription, mergeDiscovery, changeDiscoveryState } from '../../apps/extension/src/features/sourceSubscriptions/state';
import type { SourceMovieInput, SourceMovieHead, SourceMovieObservation } from '../../apps/extension/src/shared/protocols/sourceMovie';
import type { SourceDiscoveryGroup } from '../../apps/extension/src/shared/protocols/sourceDiscoveryGroup';
import type { SourceDiscoveredWork } from '../../apps/extension/src/shared/protocols/sourceSubscription';
import type { SourceLibraryBackup } from '../../apps/extension/src/shared/protocols/sourceLibraryBackup';
function fixture(id: string, classified = true, siteId = 'javbus') {
  const ref = { siteId, kind: 'movie' as const, externalId: id };
  const code = id.toUpperCase();
  const input: SourceMovieInput = { ref, sourceUrl: `https://www.javbus.com/${id}`, localeHint: 'und', fields: { code: { value: code, coverage: 'complete' }, title: { value: `Synthetic ${id}`, coverage: 'complete' } }, identity: { scheme: 'av-catalog', code, facts: classified ? [{ name: 'javbus.uc', value: '0' }] : [] } };
  const head = advanceSourceMovie(undefined, input, 1);
  if (!head) throw new Error('Synthetic source rejected');
  const observation: SourceMovieObservation = { key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input };
  const subscription = changeSubscription(undefined, { ref: { siteId, kind: 'actor', externalId: id + '-actor' }, name: `Actor ${id}`, url: `https://www.javbus.com/star/${id}-actor`, enabled: true, removed: false, expectedRevision: 0 }, 1);
  const work = mergeDiscovery(undefined, subscription, input, 2);
  return { input, head, observation, subscription, work };
}
type Fixture = ReturnType<typeof fixture>;
function backup(rows: Fixture[], discoveries = true): SourceLibraryBackup {
  return { format: 'javdb-source-library', version: 4, exportedAt: 10, movieStates: [], sourceHeads: rows.map(r => r.head), sourceObservations: rows.map(r => r.observation), sourceSubscriptions: rows.map(r => r.subscription), sourceWorks: discoveries ? rows.map(r => r.work) : [] };
}
async function importRows(page: Page, data: SourceLibraryBackup) { const r = await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(data) }); expect(r.success, r.error).toBe(true); }
async function groups(page: Page, filter = 'all', after?: string): Promise<{ groups: SourceDiscoveryGroup[]; next?: string }> {
  const r = await send(page, { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter, ...(after ? { after } : {}) }); expect(r.success, r.error).toBe(true); return r;
}
const action = (g: SourceDiscoveryGroup, field: 'isRead' | 'isHidden', value: boolean) => ({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: g.key, field, value, expectedMembers: g.members, ...(g.token ? { expectedGroupToken: g.token } : {}) });
async function savedWorks(page: Page): Promise<SourceDiscoveredWork[]> { return (await exported(page)).sourceWorks; }
async function withBrowser(info: { outputPath(name: string): string }, run: (page: Page, worker: Worker, context: BrowserContext, launch: (profile: string) => Promise<BrowserContext>) => Promise<void>) {
  const profile = info.outputPath('profile'); const proxy = await fixtureProxy((_url, r) => r.writeHead(404).end());
  const launch = (profile: string) => launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  const context = await launch(profile);
  try {
    await context.route(/^https?:\/\//, r => r.abort()); await suppressReleaseAnnouncementForTest(context);
    const page = await dashboard(context, 'discoveries'); const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await run(page, worker, context, launch);
  } finally { await context.close(); proxy.close(); await rm(profile, { recursive: true, force: true }); }
}
async function putProof(worker: Worker, head: SourceMovieHead, observations: SourceMovieObservation[]) {
  await worker.evaluate(async ({ head, observations }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_multisite_v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const tx = db.transaction(['sourceHeads', 'sourceObservations'], 'readwrite'); tx.objectStore('sourceHeads').put(head);
    for (const row of observations) tx.objectStore('sourceObservations').put(row);
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); }); db.close();
  }, { head, observations });
}

test('automatic discoveries share a card, preserve conflicts and restore choices without creating manual bindings', async ({}, info) => {
  await withBrowser(info, async (page, _worker, context, launch) => {
    const a = fixture('ABC-001'), b = fixture('abc-001'), unknown = fixture('ABC-001', true, 'future-site');
    a.work = changeDiscoveryState(a.work, 'isRead', true, 0, 3);
    await importRows(page, backup([a, b, unknown]));
    let all = (await groups(page)).groups; expect(all).toHaveLength(2);
    let group = all.find(g => g.basis === 'proven-identity'); if (!group) throw new Error('Automatic group missing');
    expect(group.works).toHaveLength(2); expect(group.isRead).toBe(true); expect(group.token).toMatch(/^[a-f0-9]{64}$/);
    expect((await groups(page, 'unread')).groups).toHaveLength(1);
    expect((await exported(page)).movieStates).toEqual([]);
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:STATE', key: b.work.key, field: 'isRead', value: false, expectedRevision: 0 })).success).toBe(true);
    group = (await groups(page)).groups.find(g => g.basis === 'proven-identity'); if (!group) throw new Error('Automatic group missing');
    expect(group.conflicts.isRead).toBe(true); expect(group.isRead).toBe(false);
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    const card = page.locator('[data-source-discovery-group]').filter({ hasText: '已按作品依据自动关联' });
    await expect(card).toContainText('已读状态不一致'); await expect(card.locator('a')).toHaveCount(2);
    await card.getByRole('button', { name: '整组标为已读', exact: true }).click();
    group = (await groups(page)).groups.find(g => g.basis === 'proven-identity'); if (!group) throw new Error('Automatic group missing');
    expect(group.isRead).toBe(true); expect(group.conflicts.isRead).toBe(false);
    expect((await send(page, action(group, 'isHidden', true))).success).toBe(true);
    const c = fixture('aBc-001'); await importRows(page, backup([c]));
    group = (await groups(page, 'hidden')).groups[0]; expect(group.works).toHaveLength(3); expect(group.isRead).toBe(true); expect(group.isHidden).toBe(true);
    expect((await savedWorks(page)).find(w => w.key === c.work.key)?.stateChoices).toBeUndefined();
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:STATE', key: c.work.key, field: 'isHidden', value: false, expectedRevision: 0 })).success).toBe(true);
    group = (await groups(page)).groups.find(g => g.basis === 'proven-identity'); if (!group) throw new Error('Automatic group missing');
    expect(group.isHidden).toBe(false); expect(group.conflicts.isHidden).toBe(true);
    expect((await send(page, action(group, 'isHidden', false))).success).toBe(true);
    await page.getByLabel('发现筛选').selectOption('all'); await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await expect(card).toContainText('3 个影片来源');
    await page.setViewportSize({ width: 390, height: 844 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('automatic-discoveries-mobile.png'), fullPage: true });
    const data = await exported(page), before = (await groups(page)).groups;
    const profile = info.outputPath('restored-profile'); const restored = await launch(profile);
    try { await restored.route(/^https?:\/\//, r => r.abort()); await suppressReleaseAnnouncementForTest(restored); const target = await dashboard(restored, 'discoveries'); await importRows(target, data); expect((await groups(target)).groups).toEqual(before); }
    finally { await restored.close(); await rm(profile, { recursive: true, force: true }); }
    await context.close(); const restarted = await launch(info.outputPath('profile'));
    try { await restarted.route(/^https?:\/\//, r => r.abort()); await suppressReleaseAnnouncementForTest(restarted); expect((await groups(await dashboard(restarted, 'discoveries'))).groups).toEqual(before); }
    finally { await restarted.close(); }
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ synthetic: true, realProviderAcceptance: false, automaticMembers: 3, unknownSiteIndependent: true, noManualBindingsCreated: true, explicitConflictsPreserved: true, absentChoiceDidNotReset: true, UIGroupAction: true, restart: true, backupRestore: true }, null, 2));
  });
});

test('discovery writes reject stale proof, newly discovered members and partial writes', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    const a = fixture('ABC-001'), b = fixture('abc-001'); await importRows(page, backup([a, b]));
    let group = (await groups(page)).groups[0]; let before = await savedWorks(page);
    const missing = action(group, 'isRead', true); delete missing.expectedGroupToken;
    expect((await send(page, missing)).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    const c = fixture('aBc-001'); await importRows(page, backup([c], false));
    expect((await send(page, action(group, 'isRead', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    group = (await groups(page)).groups[0]; expect(group.members.find(m => m.key === c.work.key)?.stateRevision).toBe(null);
    await importRows(page, backup([c])); before = await savedWorks(page);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    group = (await groups(page)).groups[0];
    // 同一证明离开后又回来，成员仍相同，但head版本不同，旧操作必须被拒。
    const other = { ...b.input, identity: { ...b.input.identity, scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'javbus.uc', value: '1' }] } };
    const next = advanceSourceMovie(b.head, other, 4), back = next && advanceSourceMovie(next, b.input, 5);
    if (!next || !back) throw new Error('Synthetic proof transition failed');
    await putProof(worker, back, [{ key: [b.head.key, 2], headKey: b.head.key, revision: 2, observedAt: 4, input: other }, { key: [b.head.key, 3], headKey: b.head.key, revision: 3, observedAt: 5, input: b.input }]);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    group = (await groups(page)).groups[0];
    await worker.evaluate(() => { const original = IDBObjectStore.prototype.put; let calls = 0; IDBObjectStore.prototype.put = function (...args) { if (this.name === 'sourceWorks' && ++calls === 2) { IDBObjectStore.prototype.put = original; throw new DOMException('Synthetic late failure', 'QuotaExceededError'); } return original.apply(this, args); }; });
    expect((await send(page, action(group, 'isRead', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(true); expect((await savedWorks(page)).every(w => w.isRead)).toBe(true);
    const movie = await send(page, { type: 'SITE_MOVIE:GET', ref: b.input.ref });
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref: b.input.ref, expectedBindingRevision: 0, expectedGroupToken: movie.movie.group.token })).success).toBe(true);
    before = await savedWorks(page); expect((await send(page, action(group, 'isHidden', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    expect((await groups(page)).groups).toHaveLength(2);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ missingTokenRejected: true, memberWithoutDiscoveryRejected: true, firstDiscoveryRejected: true, proofABARejected: true, secondPutRollback: true, freshConfirmation: true, unlinkPreservedDiscoveries: true }, null, 2));
  });
});

test('a member arriving after the discovery hash is rejected by the transaction reread', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    const a = fixture('ABC-001'), b = fixture('abc-001'), extra = fixture('aBc-001'); await importRows(page, backup([a, b]));
    const group = (await groups(page)).groups[0], before = await savedWorks(page);
    await worker.evaluate(async row => {
      const original = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => {
        crypto.subtle.digest = original; const hash = await original(...args);
        const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_multisite_v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const tx = db.transaction(['sourceHeads', 'sourceObservations'], 'readwrite'); tx.objectStore('sourceHeads').put(row.head); tx.objectStore('sourceObservations').put(row.observation);
        await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); }); db.close(); return hash;
      };
    }, extra);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    const fresh = (await groups(page)).groups[0]; expect(fresh.members).toHaveLength(3); expect(fresh.works).toHaveLength(2);
    expect((await send(page, action(fresh, 'isRead', true))).success).toBe(true); expect((await savedWorks(page)).every(w => w.isRead)).toBe(true);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ postHashNewMemberRejected: true, zeroPartialChanges: true, unseenMemberNotInvented: true, freshConfirmation: true }, null, 2));
  });
});

test('automatic groups spanning pages appear once and same-code unknown observations stay separate', async ({}, info) => {
  await withBrowser(info, async page => {
    const rows = Array.from({ length: 30 }, (_, n) => { const id = `SYN-${String(n).padStart(3, '0')}`; return [fixture(id), fixture(id.toLowerCase())]; }).flat();
    await importRows(page, backup(rows));
    const first = await groups(page); expect(first.groups).toHaveLength(25); expect(first.next).toBeTruthy();
    const second = await groups(page, 'all', first.next); expect(second.groups).toHaveLength(5); expect(second.next).toBeUndefined();
    expect(new Set([...first.groups, ...second.groups].map(g => g.key)).size).toBe(30);
    expect([...first.groups, ...second.groups].every(g => g.basis === 'proven-identity' && g.works.length === 2)).toBe(true);
    const noProof = fixture('sYn-000', false); await importRows(page, backup([noProof]));
    expect((await groups(page)).groups.some(g => g.works.length === 3)).toBe(false);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ groups: 30, rawDiscoveries: 60, pageSizes: [25, 5], noDuplicateGroups: true, sameCodeWithoutProofIndependent: true }, null, 2));
  });
});

test('ordinary actor scanning and actual detail capture converge into one discovery card', async ({}, info) => {
  const profile = info.outputPath('profile-live-flow'); let actorReads = 0;
  const proxy = await fixtureProxy((_url, response) => {
    actorReads += 1;
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><body><div class="container"><h3>Synthetic actor</h3></div><div id="waterfall">${['ABC-001', 'abc-001'].map(id => `<div class="item"><a class="movie-box" href="/${id}"><div class="photo-info"><span>ABC-001 Synthetic</span><date>ABC-001</date></div></a></div>`).join('')}</div></body></html>`);
  });
  const context = await launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  try {
    await context.route(/^https?:\/\//, route => {
      const url = new URL(route.request().url());
      if (route.request().method() !== 'GET' || url.origin !== 'http://www.javbus.com') return route.abort();
      if (url.pathname.startsWith('/star/')) return route.continue();
      if (!['/ABC-001', '/abc-001'].includes(url.pathname)) return route.abort();
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><div class="container"><h3>ABC-001 Synthetic</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div><script id="proof">var gid = 123; var uc = 0; var img = 'http://www.javbus.com/cover.jpg';</script></body></html>` });
    });
    await suppressReleaseAnnouncementForTest(context); const page = await dashboard(context);
    await seedExtensionStorage(context, { settings: { userExperience: { enableSourceInfoPanel: true } } }); // 2026-11-22 面板默认关；本测试详情页断言面板注入，显式开
    const actorPage = await context.newPage(); await actorPage.goto('http://www.javbus.com/star/synthetic-a');
    await actorPage.locator('[data-source-subscription]').getByRole('button', { name: '订阅演员', exact: true }).click();
    await expect(actorPage.locator('[data-source-subscription]').getByRole('button', { name: '暂停订阅' })).toBeVisible();
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await page.getByRole('button', { name: '检查作品', exact: true }).click();
    await expect(page.getByText('本次检查完成', { exact: true })).toBeVisible({ timeout: 40000 });
    expect((await groups(page)).groups).toHaveLength(2);
    const detail = await context.newPage();
    for (const id of ['ABC-001', 'abc-001']) {
      await detail.goto(`http://www.javbus.com/${id}`);
      await expect(detail.locator('[data-site-movie-source]')).toContainText('已保存');
    }
    // 订阅管理在演员库页，新发现仍在「来源资料」页：换页读同一批发现，卡片数与操作判据不变。
    const discoveries = await dashboard(context, 'discoveries');
    const cards = discoveries.locator('[data-source-discovery-group]'); await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('已按作品依据自动关联');
    await cards.getByRole('button', { name: '整组标为已读', exact: true }).click(); await expect(cards).toHaveCount(0);
    expect((await savedWorks(discoveries)).every(work => work.isRead)).toBe(true);
    const before = await savedWorks(discoveries);
    // 新有效详情不再提供原证明，原发现及选择仍在；重新查询后拆开显示。
    await detail.locator('#proof').evaluate(script => { script.textContent = "var gid = 123; var uc = 1; var img = 'http://www.javbus.com/cover.jpg';"; });
    await expect.poll(async () => (await groups(discoveries)).groups.length).toBe(2);
    expect(await savedWorks(discoveries)).toEqual(before);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ synthetic: true, actorReads, realRendererSubscription: true, ordinaryTabScan: true, realContentCapture: true, cardsBeforeProof: 2, cardsAfterProof: 1, groupReadAction: true, proofChangePreservedDiscoveries: true }, null, 2));
  } finally { await context.close(); proxy.close(); await rm(profile, { recursive: true, force: true }); }
});

test('automatic member limits reject the sixty-fifth source without silently truncating', async ({}, info) => {
  await withBrowser(info, async page => {
    const alias = (index: number) => [...'SYNTHET'].map((letter, bit) => index & (1 << bit) ? letter.toLowerCase() : letter).join('') + '-001';
    const rows = Array.from({ length: 64 }, (_, index) => fixture(alias(index)));
    await importRows(page, backup(rows)); const group = (await groups(page)).groups[0]; expect(group.members).toHaveLength(64);
    expect((await send(page, action(group, 'isRead', true))).success).toBe(true);
    await importRows(page, backup([fixture(alias(64))])); const before = await savedWorks(page);
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'all' })).success).toBe(false);
    expect((await send(page, action(group, 'isHidden', true))).success).toBe(false); expect(await savedWorks(page)).toEqual(before);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ member64Accepted: true, member65Rejected: true, noTruncatedSuccess: true, rejectedActionWroteNothing: true }, null, 2));
  });
});
