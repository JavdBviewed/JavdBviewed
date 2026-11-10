/** 真实MV3/IndexedDB与普通标签检查；页面为合成JavBus结构，不代表真站验收。 */
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
const origin = 'http://www.javbus.com';
async function fixtureProxy(handler: (url: URL, response: ServerResponse) => void) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin);
    if (url.origin !== origin || request.method !== 'GET' || !url.pathname.startsWith('/star/')) { response.writeHead(404).end();return; }
    handler(url, response);
  });
  server.on('connect', (_request, socket) => { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();if (!address || typeof address === 'string') throw new Error('fixture listen');
  return { proxy: `http://127.0.0.1:${address.port}`, close: () => { server.closeAllConnections();server.close(); } };
}
function fulfill(response: ServerResponse, url: URL) { response.writeHead(200, { 'content-type': 'text/html' }).end(html(url)); }
const actor = { siteId: 'javbus', kind: 'actor', externalId: 'synthetic-a' } as const;
const actorUrl = `${origin}/star/${actor.externalId}`;
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result))), body); }
const cards = (codes: string[]) => codes.map(code => `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-info"><span>${code} Synthetic title</span><date>${code}</date></div></a></div>`).join('');
function html(url: URL) {
  const second = url.pathname.endsWith('/2');
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="container"><h3>Synthetic actor</h3></div><div id="waterfall">${cards(second ? ['ABC-002', 'ABC-003'] : ['ABC-001', 'ABC-002'])}</div>${second ? '' : `<a id="next" href="${url.pathname}/2">Next</a>`}</body></html>`;
}
async function dashboard(context: BrowserContext, view = 'subscriptions') {
  const page = await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-sources/' + view);
  await expect(page.locator('[data-source-subscriptions]')).toBeVisible();return page;
}
async function exported(page: Page) { const response = await send(page, { type: 'SOURCE_BACKUP:EXPORT' });expect(response.success).toBe(true);return JSON.parse(response.text); }
const subscriptionData = (value: any) => ({ sourceSubscriptions: value.sourceSubscriptions, sourceWorks: value.sourceWorks });
test('subscribes, scans ordinary tabs, preserves user states, resumes after restart and restores backups', async ({}, info) => {
  test.setTimeout(150000);
  const profiles = [info.outputPath('profile-a'), info.outputPath('profile-b')];
  const reads: string[] = [];let nativeWrites = 0;let otherBlockedWrites = 0;
  const proxy = await fixtureProxy((url, response) => { reads.push(url.pathname);fulfill(response, url); });
  const launch = (profile: string) => launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  let context = await launch(profiles[0]);
  async function routes(target: BrowserContext) { await target.route(/^https?:\/\//, route => {
    if (!['GET', 'HEAD'].includes(route.request().method())) { if (new URL(route.request().url()).origin === origin) nativeWrites++;else otherBlockedWrites++;return route.abort(); }
    return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
  }); }
  try {
    await routes(context);await suppressReleaseAnnouncementForTest(context);
    let dash = await dashboard(context);
    const page = await context.newPage();await page.goto(actorUrl);
    const panel = page.locator('[data-source-subscription]');await expect(panel.getByRole('button', { name: '订阅演员', exact: true })).toBeVisible();
    await panel.getByRole('button', { name: '订阅演员', exact: true }).click();await expect(panel.getByRole('button', { name: '暂停订阅' })).toBeVisible();
    await dash.getByRole('button', { name: '刷新列表' }).click();await expect(dash.getByRole('link', { name: 'Synthetic actor', exact: true })).toBeVisible();

    await dash.getByRole('button', { name: '检查作品', exact: true }).click();
    await expect(dash.getByText('本次检查完成', { exact: true })).toBeVisible({ timeout: 40000 });
    let saved = await exported(dash);expect(saved.sourceSubscriptions[0].scan).toMatchObject({ pages: 2, status: 'complete' });expect(saved.sourceWorks).toHaveLength(3);
    expect(context.pages().filter(p => p.url().startsWith(origin))).toHaveLength(1);
    await dash.getByRole('button', { name: '新发现', exact: true }).click();await expect(dash.locator('[data-source-subscriptions="discoveries"] article')).toHaveCount(3);
    await dash.locator('[data-source-subscriptions] article').first().getByRole('button', { name: '标为已读' }).click();await expect(dash.locator('[data-source-subscriptions] article')).toHaveCount(2);
    await dash.locator('[data-source-subscriptions] article').first().getByRole('button', { name: '隐藏', exact: true }).click();await expect(dash.locator('[data-source-subscriptions] article')).toHaveCount(1);
    await dash.getByRole('button', { name: '演员订阅', exact: true }).click();await dash.getByRole('button', { name: '从第一页重新检查' }).click();await expect(dash.getByText('本次检查完成', { exact: true })).toBeVisible({ timeout: 40000 });
    saved = await exported(dash);expect(saved.sourceWorks.filter((w: any) => w.isRead)).toHaveLength(1);expect(saved.sourceWorks.filter((w: any) => w.isHidden)).toHaveLength(1);
    // 第二个准确演员提供相同影片，合并来源边而不复制作品或重置状态。
    const second = { ...actor, externalId: 'synthetic-b' };
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SET', ref: second, name: 'Synthetic actor B', url: `${origin}/star/synthetic-b`, enabled: true, removed: false, expectedRevision: 0 })).success).toBe(true);
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: second, expectedRevision: 1, restart: false })).success).toBe(true);
    saved = await exported(dash);expect(saved.sourceWorks).toHaveLength(3);expect(saved.sourceWorks.every((w: any) => w.sources.length === 2)).toBe(true);
    await dash.setViewportSize({ width: 390, height: 844 });await dash.screenshot({ path: info.outputPath('subscriptions-mobile.png'), fullPage: true });expect(await dash.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const before = subscriptionData(saved);await context.close();context = await launch(profiles[0]);await routes(context);dash = await dashboard(context);
    expect(subscriptionData(await exported(dash))).toEqual(before);
    const callsAtRestart = reads.length;await expect(dash.locator('[data-source-subscriptions] article')).toHaveCount(2);expect(reads.length).toBe(callsAtRestart);
    await context.close();context = await launch(profiles[1]);await routes(context);await suppressReleaseAnnouncementForTest(context);dash = await dashboard(context);
    const callsBeforeImport = reads.length;expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(saved) })).success).toBe(true);
    expect(subscriptionData(await exported(dash))).toEqual(before);expect(reads.length).toBe(callsBeforeImport);
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: false, removed: true, expectedRevision: 1 })).success).toBe(true);
    expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(saved) })).success).toBe(true);
    const restored = await exported(dash);expect(restored.sourceSubscriptions.find((s: any) => s.ref.externalId === actor.externalId)).toMatchObject({ enabled: false, revision: 2 });expect(restored.sourceWorks).toEqual(saved.sourceWorks);
    expect(nativeWrites).toBe(0);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ kind: 'synthetic-pages-real-mv3', nativeWrites, otherBlockedWrites, workCount: 3, sourcesPerWork: 2, pagesPerSubscription: 2, reads: reads.length, backupRestore: true, restart: true }, null, 2));
  } finally { await context.close();await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })));proxy.close(); }
});
test('late results after stop and a failed IDB write cannot advance the saved page', async ({}, info) => {
  const profile = info.outputPath('profile-failure');
  let held: { response: ServerResponse; url: URL } | undefined;let hold = false;
  const proxy = await fixtureProxy((url, response) => { if (hold) { held = { response, url };return; }fulfill(response, url); });
  const context = await launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  try {
    await suppressReleaseAnnouncementForTest(context);const dash = await dashboard(context);const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: true, removed: false, expectedRevision: 0 })).success).toBe(true);
    hold = true;const running = send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: actor, expectedRevision: 1, restart: false });void running.catch(() => {});
    await expect.poll(() => Boolean(held)).toBe(true);expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:STOP', ref: actor, expectedRevision: 1 })).success).toBe(true);
    hold = false;fulfill(held!.response, held!.url);expect((await running).success).toBe(false);
    let saved = await exported(dash);expect(saved.sourceSubscriptions[0].scan.pages).toBe(0);expect(saved.sourceWorks).toEqual([]);
    await worker.evaluate(() => {
      const g = globalThis as any;g.sourcePut = IDBObjectStore.prototype.put;let count = 0;
      IDBObjectStore.prototype.put = function(value: unknown, key?: IDBValidKey) { if (this.name === 'sourceWorks' && ++count === 2) throw new DOMException('Synthetic quota failure', 'QuotaExceededError');return g.sourcePut.call(this, value, key); };
    });
    try { expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: actor, expectedRevision: 2, restart: false })).success).toBe(false); }
    finally { await worker.evaluate(() => { const g = globalThis as any;IDBObjectStore.prototype.put = g.sourcePut;delete g.sourcePut; }); }
    saved = await exported(dash);expect(saved.sourceSubscriptions[0].scan.pages).toBe(0);expect(saved.sourceWorks).toEqual([]);
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: actor, expectedRevision: 2, restart: false })).success).toBe(true);
    expect((await exported(dash)).sourceWorks).toHaveLength(3);
    await writeFile(info.outputPath('safe-failure-result.json'), JSON.stringify({ latePageRejected: true, transactionRolledBack: true, explicitResume: true }));
  } finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
});
test('resumes a durable partial scan after browser restart and rolls back a late backup failure', async ({}, info) => {
  const profile = info.outputPath('profile-partial');let hold = true;let secondRequested = false;
  const proxy = await fixtureProxy((url, response) => {
    if (hold && url.pathname.endsWith('/2')) { secondRequested = true;return; }
    fulfill(response, url);
  });
  const launch = () => launchExtensionContext(options(profile), { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`] });
  let context = await launch();
  try {
    await suppressReleaseAnnouncementForTest(context);let dash = await dashboard(context);
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: true, removed: false, expectedRevision: 0 })).success).toBe(true);
    const running = send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: actor, expectedRevision: 1, restart: false });void running.catch(() => {});
    await expect.poll(() => secondRequested).toBe(true);
    const partial = await exported(dash);expect(partial.sourceSubscriptions[0].scan).toMatchObject({ pages: 1, nextUrl: actorUrl + '/2', status: 'partial' });expect(partial.sourceWorks).toHaveLength(2);
    await context.close();hold = false;context = await launch();dash = await dashboard(context);
    await dash.getByRole('button', { name: '继续检查' }).click();await expect(dash.getByText('本次检查完成', { exact: true })).toBeVisible({ timeout: 40000 });
    const saved = await exported(dash);expect(saved.sourceWorks).toHaveLength(3);expect(saved.sourceSubscriptions[0].scan).toMatchObject({ pages: 2, status: 'complete' });
    const extra = structuredClone(saved);extra.movieStates = [];extra.sourceHeads = [];extra.sourceObservations = [];
    for (const sub of extra.sourceSubscriptions) { sub.ref.siteId = 'future-site';sub.key = JSON.stringify(['site', 1, 'future-site', 'actor', sub.ref.externalId]); }
    for (const work of extra.sourceWorks) {
      work.movie.ref.siteId = 'future-site';work.key = JSON.stringify(['site', 1, 'future-site', 'movie', work.movie.ref.externalId]);
      for (const edge of work.sources) { edge.ref.siteId = 'future-site';edge.subscriptionKey = JSON.stringify(['site', 1, 'future-site', 'actor', edge.ref.externalId]); }
    }
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => { const g = globalThis as any;g.sourceAdd = IDBObjectStore.prototype.add;IDBObjectStore.prototype.add = function(value: unknown, key?: IDBValidKey) { if (this.name === 'sourceWorks') throw new DOMException('Synthetic failure', 'QuotaExceededError');return g.sourceAdd.call(this, value, key); }; });
    try { expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(extra) })).success).toBe(false); }
    finally { await worker.evaluate(() => { const g = globalThis as any;IDBObjectStore.prototype.add = g.sourceAdd;delete g.sourceAdd; }); }
    expect(subscriptionData(await exported(dash))).toEqual(subscriptionData(saved));
    expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(extra) })).success).toBe(true);
    const imported = await exported(dash);expect(imported.sourceSubscriptions).toHaveLength(2);expect(imported.sourceWorks).toHaveLength(6);
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: { ...actor, siteId: 'future-site' }, expectedRevision: 1, restart: false })).success).toBe(false);
    await writeFile(info.outputPath('safe-partial-result.json'), JSON.stringify({ restartResumedSecondPage: true, lateBackupFailureAtomic: true, unknownSitePreserved: true, unknownSiteExecutionRejected: true }));
  } finally { await context.close();await rm(profile, { recursive: true, force: true });proxy.close(); }
});
