/** @file siteMovieFavorites.spec.ts @description 新站收藏详情/卡片/无head查询/关联/备份的真实MV3验证 @module tests/extension-e2e */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { seedSourceLibrary as seed, readSourceLibrary, queryExtensionFavorites } from './helpers/sourceLibrarySeed';
const ref = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const detail = '<html><body><div class="container"><h3>ABC-001 Synthetic title</h3><div class="movie"><div class="info"><p><span class="header">ID:</span><span>ABC-001</span></p></div></div></div></body></html>';
const list = '<html><body><div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-frame"></div><div class="photo-info"><span>ABC-001 Synthetic title</span><date>ABC-001</date><date>2026-01-01</date></div></a></div></div></body></html>';
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function routes(context: BrowserContext) {
  await context.route(/^https?:\/\//, route => route.request().url().startsWith('https://www.javbus.com/')
    ? route.fulfill({ contentType: 'text/html', body: new URL(route.request().url()).pathname === '/' ? list : detail }) : route.abort());
}
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), body); }
async function dashboard(context: BrowserContext) { const page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`); await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 }); return page; }
/**
 * 预置「列表状态快捷操作」为关。卡片上的状态按钮与收藏按钮同由 `enableStatusQuickAction` 门控
 * （`movieStatusCards.ts:124` 状态按钮、`:132` 收藏按钮），而该开关自 `9855ccbe1`（2026-11-16 用户拍板）起默认开
 * （默认值锁见 `tests/regression/getSettingsListEnhancement.test.ts:67`）。本用例里"卡片上有收藏文案但没有收藏按钮"
 * 与后面"开启后按钮出现并能跨页签同步"是一组正反门控断言：默认翻开之后，"没有按钮"这一半不再由出厂值提供，
 * 所以在 setup 里显式把开关关掉，断言目标一字不改。该用例由 `6c31838b6`（2026-11-10）写下，早于那次翻默认。
 * 粒度提醒：不能用 `enableListFavoriteQuickAction`，那是 JavDB 遗留列表收藏按钮的开关
 * （`features/listEnhancement/content/favoriteQuickAction.ts:21`），管不到新站卡片；也不能用列表增强总开关，
 * 那会连状态牌子一起摘掉，"卡片上有收藏文案"这条就没内容可断。getSettings 对 listEnhancement 做 deep-merge
 * （`storage.ts:242-244`），其余默认值不受影响。
 */
async function disableCardQuickAction(context: BrowserContext) {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => new Promise<void>(resolve => chrome.storage.local.get('settings', stored => {
    const next = ((stored && stored.settings) || {}) as Record<string, unknown>;
    next.listEnhancement = { ...((next.listEnhancement as Record<string, unknown> | undefined) || {}), enableStatusQuickAction: false };
    chrome.storage.local.set({ settings: next }, () => resolve());
  })));
}
const star = (page: Page) => page.locator('[data-site-movie-status] [data-favorite]');
test('detail and card favorites survive restart and backup; state-only favorites are queryable and cancellable', async ({}, info) => {
  const profile = info.outputPath('profile'); const restored = info.outputPath('restored-profile');
  let context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await routes(context); await suppressReleaseAnnouncementForTest(context); await disableCardQuickAction(context);
    let panel = await dashboard(context); const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(star(page)).toBeEnabled(); await page.locator('[data-site-movie-status] [data-status="viewed"]').click();
    await star(page).click(); await expect(star(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-site-movie-status] [data-status="viewed"]')).toHaveAttribute('aria-pressed', 'true');
    const cards = await context.newPage(); await cards.goto('https://www.javbus.com/');
    await expect(cards.locator('[data-site-movie-card]')).toContainText('收藏');
    await expect(cards.locator('[data-site-movie-card] [data-favorite]')).toHaveCount(0);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    // 这一段是门控的正向半：显式开启后卡片必须出收藏按钮，并与详情页双向同步
    await worker.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, listEnhancement: { ...settings.listEnhancement, enabled: true, showStatusBadge: true, enableStatusQuickAction: true } } }); });
    await cards.reload();
    await expect(cards.locator('[data-site-movie-card] [data-favorite]')).toHaveAttribute('aria-pressed', 'true');
    await cards.locator('[data-site-movie-card] [data-favorite]').click(); await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
    await star(page).click(); await expect(cards.locator('[data-site-movie-card] [data-favorite]')).toHaveAttribute('aria-pressed', 'true');
    const future = { siteId: 'future-site', kind: 'movie', externalId: 'STATE-ONLY' };
    expect((await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref: future, isFavorite: true, expectedBindingRevision: 0, title: 'No captured metadata' })).success).toBe(true);
    // 12-07：这页的收藏汇总视图随页删除；「没有来源采集结果也查得到」这条判据不变——
    // 读的是同一条 SITE_MOVIE:QUERY_FAVORITES，拿到的仍是那两条。
    const listed = await queryExtensionFavorites(panel);
    expect(listed.items.map((row: any) => row.title ?? '').join('|')).toContain('No captured metadata');
    expect(listed.items).toHaveLength(2);
    await panel.screenshot({ path: info.outputPath('favorites-desktop.png'), fullPage: true });
    const backup = await readSourceLibrary(panel);
    expect(backup.movieStates.every((row: any) => row.isFavorite === true)).toBe(true);
    await writeFile(info.outputPath('favorites-backup.json'), JSON.stringify(backup));
    await context.close(); context = await launchExtensionContext(options(profile), { headless: true }); await routes(context);
    panel = await dashboard(context);
    const rows = (await queryExtensionFavorites(panel)).items;
    expect(rows).toHaveLength(2);
    // 取消那颗按钮原先由界面带着这条记录自己的版本回写；现在由用例从同一次读取里取版本再发。
    const stateOnly = rows.find((row: any) => row.ref.externalId === 'STATE-ONLY');
    expect((await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref: future, isFavorite: false, expectedBindingRevision: stateOnly.bindingRevision })).success).toBe(true);
    expect((await queryExtensionFavorites(panel)).items).toHaveLength(1);
    expect(await send(panel, { type: 'SITE_MOVIE:GET', ref: future })).toMatchObject({ success: true, movie: { isFavorite: false, status: 'untracked' } });
    await context.close(); context = await launchExtensionContext(options(restored), { headless: true }); await routes(context); await suppressReleaseAnnouncementForTest(context);
    panel = await dashboard(context); await seed(panel, backup);
    expect((await queryExtensionFavorites(panel)).items).toHaveLength(2);
    // 12-07：窄屏不溢出这条量的是被删页面的栅格；被测对象随页消失，这里改成量原站详情页
    // （它仍是这次注入产物的可见落点），确认 390 宽下不横向溢出。
    const narrow = await context.newPage(); await narrow.goto('https://www.javbus.com/ABC-001');
    await narrow.setViewportSize({ width: 390, height: 844 }); await narrow.screenshot({ path: info.outputPath('favorites-mobile.png'), fullPage: true });
    expect(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); await Promise.all([rm(profile, { recursive: true, force: true }), rm(restored, { recursive: true, force: true })]); }
});
test('a bound favorite changes only the old record and failed writes or deleted targets cannot report success', async ({}, info) => {
  const profile = info.outputPath('bound-profile'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await routes(context); await suppressReleaseAnnouncementForTest(context); const panel = await dashboard(context);
    const record = { id: 'exact-old-id', videoCode: 'ABC-001', title: 'Legacy title', status: 'viewed', isFavorite: false, notes: 'Keep notes', tags: ['synthetic'], listIds: ['synthetic-list'], positionMs: 90, durationMs: 100, completed: true, mediaStateOverrides: { realWatched: false }, createdAt: 1, updatedAt: 2 };
    expect((await send(panel, { type: 'DB:VIEWED_PUT', payload: { record } })).success).toBe(true);
    await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: true, expectedBindingRevision: 0 });
    await send(panel, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: record.id, expectedBindingRevision: 0 });
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001'); await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      Object.assign(globalThis, { restoreFavoriteWrite: () => { IDBObjectStore.prototype.put = put; } });
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) { if (this.name === 'viewedRecords') throw new DOMException('Synthetic failure', 'QuotaExceededError'); return put.apply(this, args); };
    });
    await star(page).click(); await expect(page.locator('[data-site-movie-status]')).toContainText('读取或保存失败'); await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
    await worker.evaluate(() => { (globalThis as unknown as { restoreFavoriteWrite(): void }).restoreFavoriteWrite(); });
    await star(page).click(); await expect(star(page)).toHaveAttribute('aria-pressed', 'true');
    const saved = (await send(panel, { type: 'DB:VIEWED_GET', payload: { id: record.id } })).record;
    expect(saved).toMatchObject({ ...record, isFavorite: true, updatedAt: expect.any(Number), favoriteIndexed: 1 });
    expect((await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: false, expectedBindingRevision: 0 })).success).toBe(false);
    await star(page).click(); await expect(star(page)).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: '解除关联', exact: true }).click(); await expect(star(page)).toHaveAttribute('aria-pressed', 'true');
    await send(panel, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: record.id, expectedBindingRevision: 2 });
    await send(panel, { type: 'DB:VIEWED_DELETE', payload: { id: record.id } }); await page.reload(); await expect(star(page)).toBeDisabled();
    expect((await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: true, expectedBindingRevision: 3 })).success).toBe(false);
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
test('real stored nonfavorites do not hide a later favorite behind an empty scan window', async ({}, info) => {
  const profile = info.outputPath('scan-profile'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await routes(context); await suppressReleaseAnnouncementForTest(context); const panel = await dashboard(context);
    await send(panel, { type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: false, expectedBindingRevision: 0 });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('javdb_multisite_v1'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const tx = db.transaction('movieStates', 'readwrite'); tx.objectStore('movieStates').clear();
      for (let i = 0; i < 501; i++) { const ref = { siteId: 'future-site', kind: 'movie', externalId: String(i).padStart(4, '0') }; tx.objectStore('movieStates').put({ key: JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]), schemaVersion: 1, ref, status: 'untracked', updatedAt: 1, bindingRevision: 0, isFavorite: i === 500 }); }
      await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }); db.close();
    });
    // 12-07：同样改按这条消息翻游标，判据仍是「本页空、下一页一条且是 0500」。
    const firstPage = await queryExtensionFavorites(panel);
    expect(firstPage.items).toHaveLength(0);
    const secondPage = await queryExtensionFavorites(panel, firstPage.nextCursor);
    expect(secondPage.items).toHaveLength(1); expect(secondPage.items[0].ref.externalId).toBe('0500');
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
