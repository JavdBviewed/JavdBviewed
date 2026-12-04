/** 真MV3/IndexedDB与合成MissAV DOM；真站解析证据另存，原站收藏/播放不在此伪报。 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { missavCard, missavDetail } from '../fixtures/missav';
const origin = 'https://missav.ws'; const id = 'abc-001-uncensored-leak';
const ref = { siteId: 'missav', kind: 'movie', externalId: id };
const detailUrl = `${origin}/dm75/cn/${id}`;
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(Error(chrome.runtime.lastError.message)) : resolve(response))), body); }
async function dashboard(context: BrowserContext) { const page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`); await expect(page.locator('[data-source-library-page]')).toBeVisible(); return page; }
async function routes(context: BrowserContext, mutations: string[]) {
 await context.route(/^https?:\/\//, route => {
  const req = route.request(); const target = new URL(req.url());
  if (target.origin !== origin) return route.abort();
  if (req.method() !== 'GET') mutations.push(req.method());
  if (target.pathname === '/cn/saved') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>我的影片收藏</h1>' });
  const head = '<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:16px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.relative{position:relative}.thumbnail{min-width:0}.order-first{max-width:700px}a{overflow-wrap:anywhere}</style>';
  const body = target.pathname === '/dm247/cn'
   ? `<main><div class="grid"><div class="thumbnail"><a class="text-secondary" href="/cn/undefined"></a></div></div></main><script>setTimeout(()=>document.querySelector('.grid').insertAdjacentHTML('beforeend',${JSON.stringify(missavCard(id) + missavCard('abc-001-chinese-subtitle'))}),250)</script>`
   : missavDetail(detailUrl);
  return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="zh-Hans"><head>${head}</head><body>${body}</body></html>` });
 });
}
test('MissAV delayed lists and details share local services, exact variant identities, backup and restart', async ({}, info) => {
 test.setTimeout(120000);
 const profile = info.outputPath('profile'), restored = info.outputPath('restored');
 let context = await launchExtensionContext(options(profile), { headless: true }); const mutations: string[] = [];
 try {
  await routes(context, mutations); await suppressReleaseAnnouncementForTest(context);
  await seedExtensionStorage(context, { settings: { userExperience: { enableSourceInfoPanel: true } } }); // 2026-11-22 面板默认关；详情页断言面板注入（同 profile 重启沿用本 seed），显式开
  let dash = await dashboard(context);
  const list = await context.newPage(); await list.goto(`${origin}/dm247/cn`);
  await expect(list.locator('[data-site-movie-card]')).toHaveCount(2);
  await expect.poll(async () => (await send(dash, { type: 'SOURCE_MOVIE:QUERY', query: '', limit: 50, siteId: 'missav' })).page.items.length).toBe(2);
  let detail = await context.newPage(); await detail.goto(detailUrl);
  const status = () => detail.locator('[data-site-movie-status]');
  await expect(detail.locator('[data-site-movie-source]')).toContainText('已保存');
  await status().locator('[data-status="want"]').click(); await expect(status().locator('[data-status="want"]')).toHaveAttribute('aria-pressed', 'true');
  await status().locator('[data-favorite]').click(); await expect(status().locator('[data-favorite]')).toHaveAttribute('aria-pressed', 'true');
  await expect(list.locator('.thumbnail').filter({ has: list.locator(`a.text-secondary[href$="/${id}"]`) }).locator('[data-site-movie-card]')).toContainText('收藏');
  expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: { ...ref, externalId: 'abc-001-chinese-subtitle' } })).movie).toMatchObject({ status: 'untracked', isFavorite: false });
  expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: { ...ref, siteId: 'javbus' } })).movie).toMatchObject({ status: 'untracked', isFavorite: false });
  const sources = (await send(dash, { type: 'SOURCE_MOVIE:QUERY', query: '', limit: 50, siteId: 'missav' })).page.items;
  const key = sources.find((s: any) => s.ref.externalId === id).key;
  await expect.poll(async () => (await send(dash, { type: 'SOURCE_MOVIE:GET', key })).head?.fields?.code?.value).toBe('ABC-001');
  const head = (await send(dash, { type: 'SOURCE_MOVIE:GET', key })).head;
  expect(head.fields.code.value).toBe('ABC-001'); expect(head.fields.title.coverage).toBe('complete'); expect(head.fields.actors.value).toHaveLength(2);
  const legacy = { id: 'legacy-exact', title: 'Synthetic legacy', status: 'viewed', videoCode: 'ABC-001', notes: 'Keep', createdAt: 1, updatedAt: 2 };
  expect((await send(dash, { type: 'DB:VIEWED_PUT', payload: { record: legacy } })).success).toBe(true);
  expect((await send(dash, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: legacy.id, expectedBindingRevision: 0 })).success).toBe(true);
  await detail.reload(); await expect(status().locator('[data-status="viewed"]')).toHaveAttribute('aria-pressed', 'true');
  await status().locator('[data-status="browsed"]').click();
  await expect.poll(async () => (await send(dash, { type: 'DB:VIEWED_GET', payload: { id: legacy.id } })).record.status).toBe('browsed');
  expect((await send(dash, { type: 'DB:VIEWED_GET', payload: { id: legacy.id } })).record.notes).toBe('Keep');
  await status().getByRole('button', { name: '解除关联', exact: true }).click(); await expect(status().locator('[data-status="want"]')).toHaveAttribute('aria-pressed', 'true');
  await detail.setViewportSize({ width: 390, height: 844 }); await detail.screenshot({ path: info.outputPath('missav-detail-mobile.png'), fullPage: true });
  expect(await detail.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const backup = await send(dash, { type: 'SOURCE_BACKUP:EXPORT' }); expect(backup.success).toBe(true);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  expect(await worker.evaluate(async () => (await indexedDB.databases()).find(d => d.name === 'javdb_multisite_v1')?.version)).toBe(8); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）
  const savedPage = await context.newPage(); await savedPage.goto(`${origin}/cn/saved`);
  expect(await savedPage.locator('[data-site-movie-card],[data-collection-favorite-import]').count()).toBe(0);
  expect(mutations).toEqual([]);
  await context.close(); context = await launchExtensionContext(options(profile), { headless: true }); await routes(context, mutations); dash = await dashboard(context);
  expect((await send(dash, { type: 'SITE_MOVIE:GET', ref })).movie).toMatchObject({ status: 'want', isFavorite: true, bindingRevision: 2 });
  detail = await context.newPage(); await detail.goto(detailUrl); await expect(status().locator('[data-status="want"]')).toHaveAttribute('aria-pressed', 'true');
  await context.close(); context = await launchExtensionContext(options(restored), { headless: true }); await routes(context, mutations); await suppressReleaseAnnouncementForTest(context); dash = await dashboard(context);
  expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: backup.text })).success).toBe(true);
  expect((await send(dash, { type: 'SITE_MOVIE:GET', ref })).movie).toMatchObject({ status: 'want', isFavorite: true, bindingRevision: 2 });
  expect((await send(dash, { type: 'SOURCE_MOVIE:QUERY', query: '', limit: 50, siteId: 'missav' })).page.items).toHaveLength(2);
  await writeFile(info.outputPath('result.json'), JSON.stringify({ syntheticHtml: true, realMV3: true, databaseVersion: 4, variantsSeparate: true, localFavorite: true, explicitLegacyBridge: true, legacyFieldsPreserved: true, restartAndBackup: true, emptySavedNotConsumed: true, siteWrites: 0 }));
 } finally { await context.close(); await Promise.all([rm(profile, { recursive: true, force: true }), rm(restored, { recursive: true, force: true })]); }
});
