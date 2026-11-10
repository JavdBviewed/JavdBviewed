/** 合成来源通过真实MV3/IDB验分组、CAS、回滚与备份；不冒充真实provider验收。 */
import { test, expect, type Page, type Worker } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { options, dashboard, send, exported, fixtureProxy } from './helpers/sourceSubscriptionFixture';
import { changeSubscription, mergeDiscovery, changeDiscoveryState } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceLibraryBackup } from '../../apps/extension/src/shared/protocols/sourceLibraryBackup';
import type { SourceDiscoveredWork } from '../../apps/extension/src/shared/protocols/sourceSubscription';
import type { SourceDiscoveryGroup } from '../../apps/extension/src/shared/protocols/sourceDiscoveryGroup';
function fixture(siteId: string, id = 'SYN-001', legacyRecordId?: string) {
  const ref = { siteId, kind: 'movie', externalId: id } as const;
  const subscription = changeSubscription(undefined, { ref: { siteId, kind: 'actor', externalId: id + '-actor' }, name: `${siteId} synthetic actor`, url: `https://source.example/star/${id}-actor`, enabled: true, removed: false, expectedRevision: 0 }, 1);
  const work = mergeDiscovery(undefined, subscription, { ref, sourceUrl: `https://source.example/${id}`, localeHint: 'und', fields: { code: { value: id, coverage: 'complete' }, title: { value: `Synthetic ${id}`, coverage: 'complete' } } }, 2);
  const state: SiteMovieRecord = { key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'want', updatedAt: 1, bindingRevision: legacyRecordId ? 1 : 0, ...(legacyRecordId ? { legacyRecordId } : {}) };
  return { state, subscription, work };
}
function backup(fixtures: ReturnType<typeof fixture>[]): SourceLibraryBackup {
  return { format: 'javdb-source-library', version: 2, exportedAt: 10, movieStates: fixtures.map(f => f.state), sourceHeads: [], sourceObservations: [], sourceSubscriptions: fixtures.map(f => f.subscription), sourceWorks: fixtures.map(f => f.work) };
}
async function importRows(page: Page, data: SourceLibraryBackup) { const result = await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(data) });expect(result.success, result.error).toBe(true); }
async function groups(page: Page, filter = 'all', after?: string): Promise<{ groups: SourceDiscoveryGroup[]; next?: string }> {
  const result = await send(page, { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter, ...(after ? { after } : {}) });expect(result.success, result.error).toBe(true);return result;
}
const action = (group: SourceDiscoveryGroup, field: 'isRead' | 'isHidden', value: boolean) => ({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: group.key, field, value, expectedMembers: group.members });
async function rowData(page: Page) { const data = await exported(page);delete data.exportedAt;return data; }
async function withBrowser(info: { outputPath(name: string): string }, run: (page: Page, worker: Worker, context: Awaited<ReturnType<typeof launchExtensionContext>>, launch: (profile: string) => ReturnType<typeof launchExtensionContext>) => Promise<void>) {
  const profile = info.outputPath('profile');const proxy = await fixtureProxy((_url, response) => response.writeHead(404).end());
  const launch = (profile: string) => launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  const context = await launch(profile);
  try { await context.route(/^https?:\/\//, route => route.abort());await suppressReleaseAnnouncementForTest(context);const page = await dashboard(context, 'discoveries');const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');await run(page, worker, context, launch); }
  finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
}
test('groups explicit sources, preserves defaults and conflicts, unbinds and restores all choices', async ({}, info) => {
  await withBrowser(info, async (page, _worker, _context, launch) => {
    const a = fixture('javbus', 'SYN-001', 'legacy-one');const b = fixture('missav', 'SYN-001', 'legacy-one');const independent = fixture('future-site');
    a.work = changeDiscoveryState(a.work, 'isRead', true, 0, 3);
    await importRows(page, backup([a, b, independent]));
    expect((await groups(page, 'unread')).groups.map(g => g.key)).toEqual([independent.work.key]);
    let list = (await groups(page)).groups;expect(list).toHaveLength(2);
    let shared = list.find(g => g.works.length === 2)!;expect(shared.isRead).toBe(true);expect(shared.conflicts.isRead).toBe(false);
    await page.getByRole('combobox', { name: '发现筛选' }).selectOption('all');
    await expect(page.locator('[data-source-discovery-group]')).toHaveCount(2);
    const card = page.locator('[data-source-discovery-group]').filter({ hasText: '2 个影片来源' });
    await expect(card.getByRole('link')).toHaveCount(2);await expect(card).toContainText('javbus synthetic actor');await expect(card).toContainText('missav synthetic actor');
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:STATE', key: b.work.key, field: 'isRead', value: false, expectedRevision: 0 })).success).toBe(true);
    await page.getByRole('button', { name: '刷新列表' }).click();await expect(card).toContainText('已读状态不一致');
    await card.getByRole('button', { name: '整组标为已读', exact: true }).click();await expect(card).not.toContainText('已读状态不一致');
    shared = (await groups(page)).groups.find(g => g.works.length === 2)!;expect(shared.isRead).toBe(true);
    expect((await send(page, action(shared, 'isHidden', true))).success).toBe(true);
    expect((await groups(page, 'hidden')).groups).toHaveLength(1);
    // 新成员默认false不改已有已读/隐藏意图。
    const extra = fixture('fourth-site', 'SYN-001', 'legacy-one');await importRows(page, backup([extra]));
    shared = (await groups(page, 'hidden')).groups[0];expect(shared.works).toHaveLength(3);expect(shared.isRead).toBe(true);
    expect((await send(page, action(shared, 'isHidden', false))).success).toBe(true);
    await page.getByRole('button', { name: '刷新列表' }).click();await expect(page.locator('[data-source-discovery-group]').filter({ hasText: '3 个影片来源' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('discovery-groups-mobile.png'), fullPage: true });
    const before = await rowData(page);
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref: b.work.movie.ref, expectedBindingRevision: 1 })).success).toBe(true);
    list = (await groups(page)).groups;expect(list).toHaveLength(3);expect(list.find(g => g.works.length === 2)?.works.some(w => w.key === b.work.key)).toBe(false);
    const after = await rowData(page);expect(after.sourceWorks).toEqual(before.sourceWorks);expect(after.sourceHeads).toEqual(before.sourceHeads);
    const profile = info.outputPath('restored-profile');const restored = await launch(profile);
    try { await restored.route(/^https?:\/\//, route => route.abort());await suppressReleaseAnnouncementForTest(restored);const target = await dashboard(restored, 'discoveries');await importRows(target, { ...after, exportedAt: 10 });expect(await rowData(target)).toEqual(after);expect((await groups(target)).groups).toEqual(list); }
    finally { await restored.close();await rm(profile, { recursive: true, force: true }); }
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ explicitGroupCounts: [2, 3], sameCodeUnboundSeparate: true, newDefaultsDoNotResetChoices: true, conflictResolvedInUI: true, unbindPreservesOriginalWorks: true, freshProfileBackupPreserved: true, providerAcceptance: false }));
  });
});
test('rejects stale members and state, rolls back late writes and preserves concurrent metadata', async ({}, info) => {
  await withBrowser(info, async (page, worker) => {
    const a = fixture('javbus', 'SYN-001', 'legacy-one');const b = fixture('missav', 'SYN-001', 'legacy-one');await importRows(page, backup([a, b]));
    let shared = (await groups(page)).groups[0];
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:STATE', key: b.work.key, field: 'isHidden', value: true, expectedRevision: 0 })).success).toBe(true);
    let before = await rowData(page);expect((await send(page, action(shared, 'isRead', true))).success).toBe(false);expect(await rowData(page)).toEqual(before);
    shared = (await groups(page, 'hidden')).groups[0];
    const extra = fixture('future-site', 'SYN-001', 'legacy-one');const extraBackup = backup([extra]);if (extraBackup.version !== 2) throw Error('version');extraBackup.sourceWorks = [];
    await importRows(page, extraBackup);before = await rowData(page);expect((await send(page, action(shared, 'isRead', true))).success).toBe(false);expect(await rowData(page)).toEqual(before);
    shared = (await groups(page, 'hidden')).groups[0];expect(shared.members.find(m => m.key === extra.work.key)?.stateRevision).toBe(null);
    await importRows(page, backup([extra]));before = await rowData(page);expect((await send(page, action(shared, 'isRead', true))).success).toBe(false);expect(await rowData(page)).toEqual(before);
    shared = (await groups(page, 'hidden')).groups[0];
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref: extra.work.movie.ref, expectedBindingRevision: 1 })).success).toBe(true);
    before = await rowData(page);expect((await send(page, action(shared, 'isRead', true))).success).toBe(false);expect(await rowData(page)).toEqual(before);
    shared = (await groups(page, 'hidden')).groups[0];
    await worker.evaluate(() => {
      const original = IDBObjectStore.prototype.put;let writes = 0;(globalThis as any).restoreGroupPut = () => { IDBObjectStore.prototype.put = original; };
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) { if (this.name === 'sourceWorks' && ++writes === 2) throw new DOMException('Synthetic late failure', 'QuotaExceededError');return original.call(this, value, key); };
    });
    try { expect((await send(page, action(shared, 'isRead', true))).success).toBe(false); }
    finally { await worker.evaluate(() => { (globalThis as any).restoreGroupPut();delete (globalThis as any).restoreGroupPut; }); }
    expect(await rowData(page)).toEqual(before);
    // 独立扫描只补资料而不改状态版本；组动作必须读最新正文，不能写回预览里的旧标题。
    await worker.evaluate(async key => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_multisite_v1');r.onsuccess = () => resolve(r.result);r.onerror = () => reject(r.error); });
      const tx = db.transaction('sourceWorks', 'readwrite');const store = tx.objectStore('sourceWorks');
      const row = await new Promise<any>((resolve, reject) => { const r = store.get(key);r.onsuccess = () => resolve(r.result);r.onerror = () => reject(r.error); });
      row.movie.fields.title = { value: 'Synthetic latest metadata', coverage: 'complete' };store.put(row);
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve();tx.onerror = () => reject(tx.error); });db.close();
    }, b.work.key);
    expect((await send(page, action(shared, 'isRead', true))).success).toBe(true);
    const saved = await rowData(page);expect(saved.sourceWorks.filter((w: SourceDiscoveredWork) => w.isRead)).toHaveLength(2);expect(saved.sourceWorks.find((w: SourceDiscoveredWork) => w.key === b.work.key).isHidden).toBe(true);
    expect(saved.sourceWorks.find((w: SourceDiscoveredWork) => w.key === b.work.key).movie.fields.title.value).toBe('Synthetic latest metadata');
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ concurrentMetadataPreserved: true, staleStateRejected: true, newMemberWithoutDiscoveryRejected: true, laterDiscoveryRejected: true, unbindRejected: true, lateSecondWriteRolledBack: true, unchangedTokenRetrySucceeded: true }));
  });
});
test('does not split groups across pages and refuses incomplete over-limit membership', async ({}, info) => {
  await withBrowser(info, async page => {
    const pairs = Array.from({ length: 30 }, (_, n) => ['site-a', 'site-z'].map(site => fixture(site, `SYN-${String(n).padStart(3, '0')}`, `legacy-${n}`))).flat();
    await importRows(page, backup(pairs));const first = await groups(page);expect(first.groups).toHaveLength(25);expect(first.next).toBeTruthy();const second = await groups(page, 'all', first.next);expect(second.groups).toHaveLength(5);expect(second.next).toBeUndefined();
    expect([...first.groups, ...second.groups].every(g => g.works.length === 2)).toBe(true);expect(new Set([...first.groups, ...second.groups].map(g => g.key)).size).toBe(30);
    const large = Array.from({ length: 64 }, (_, n) => fixture(`large-${String(n).padStart(2, '0')}`, 'SYN-999', 'legacy-large'));await importRows(page, backup(large));
    const group = (await groups(page)).groups.find(g => g.works.length === 64)!;expect(group.members).toHaveLength(64);expect((await send(page, action(group, 'isRead', true))).success).toBe(true);
    const extra = fixture('large-last', 'SYN-999', 'legacy-large');await importRows(page, backup([extra]));const before = await rowData(page);
    expect((await send(page, { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'all' })).success).toBe(false);expect((await send(page, action(group, 'isHidden', true))).success).toBe(false);expect(await rowData(page)).toEqual(before);
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref: extra.work.movie.ref, expectedBindingRevision: 1 })).success).toBe(true);
    expect((await groups(page)).groups.some(g => g.works.length === 64)).toBe(true);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ groups: 30, rawDiscoveries: 60, pageGroups: [25, 5], allSourcesOnEachCard: true, member64Accepted: true, member65RejectedWithoutWrites: true }));
  });
});
