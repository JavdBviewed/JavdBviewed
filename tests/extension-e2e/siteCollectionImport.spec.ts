/** @file siteCollectionImport.spec.ts @description 收藏页显式导入的真实MV3与IDB验收；页面为合成JavBus样本 @module tests/extension-e2e */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
const ref = (id: string) => ({ siteId: 'javbus', kind: 'movie', externalId: id });
const card = (id: string) => `<div class="item"><a class="movie-box" href="/${id}"><div class="photo-frame"><img title="Synthetic ${id}"></div><div class="photo-info"><date>${id}</date></div></a></div>`;
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
const panel = (page: Page) => page.locator('[data-collection-favorite-import]');
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), body); }
async function dashboard(context: BrowserContext) { const page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`); await expect(page.locator('[data-source-library-page]')).toBeVisible(); return page; }
async function routes(context: BrowserContext, posts: string[]) {
  await context.route(/^https?:\/\//, route => {
    if (route.request().url().startsWith('https://www.javbus.com/')) {
      if (route.request().method() !== 'GET') posts.push(route.request().method());
      return route.fulfill({ contentType: 'text/html', body: `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Synthetic saved movies</h1><div id="waterfall">${card('ABC-001')}${card('ABC-001')}${card('DEF-002')}${card('GHI-003')}</div></body></html>` });
    }
    return route.abort();
  });
}
test('preview imports only confirmed members, retains partial failures and survives restart and source backup', async ({}, info) => {
  const profile = info.outputPath('profile'); const restored = info.outputPath('restored'); const posts: string[] = [];
  let context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await routes(context, posts); await suppressReleaseAnnouncementForTest(context); let dash = await dashboard(context);
    const legacy = { id: 'exact-existing', title: 'Protected record', status: 'viewed', notes: 'Keep', userTags: ['mine'], listIds: ['L'], mediaStateOverrides: { realWatched: false }, createdAt: 1, updatedAt: 2 };
    expect((await send(dash, { type: 'DB:VIEWED_PUT', payload: { record: legacy } })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:BIND', ref: ref('DEF-002'), legacyRecordId: legacy.id, expectedBindingRevision: 0 })).success).toBe(true);
    const page = await context.newPage(); await page.goto('https://www.javbus.com/member/&mdl=favor&mod=ce&sort=0');
    await expect(panel(page)).toBeVisible(); await expect(panel(page)).toContainText('本页已加载 3');
    await panel(page).getByRole('button', { name: '导入本页收藏', exact: true }).click(); await expect(panel(page)).toContainText('待添加 3');
    expect(await send(dash, { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 })).toMatchObject({ success: true, page: { items: [] } });
    expect(await panel(page).evaluate(el => !!el.closest('a'))).toBe(false);
    await page.evaluate(markup => document.querySelector('#waterfall')!.insertAdjacentHTML('beforeend', markup), card('NEW-004'));
    await expect(panel(page)).toContainText('本页已加载 4'); await expect(panel(page).locator('li')).toHaveCount(3);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      Object.assign(globalThis, { restoreImportPut: () => { IDBObjectStore.prototype.put = put; } });
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'movieStates' && args[0]?.ref?.externalId === 'GHI-003' && args[0]?.isFavorite === true) throw new DOMException('Synthetic failure', 'QuotaExceededError');
        return put.apply(this, args);
      };
    });
    await panel(page).getByRole('button', { name: '确认添加', exact: true }).click();
    await expect(panel(page)).toContainText('新增 2'); await expect(panel(page)).toContainText('未确认 1');
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref('NEW-004') })).movie.isFavorite).toBe(false);
    expect((await send(dash, { type: 'DB:VIEWED_GET', payload: { id: legacy.id } })).record).toMatchObject({ ...legacy, updatedAt: expect.any(Number), isFavorite: true });
    await worker.evaluate(() => { (globalThis as unknown as { restoreImportPut(): void }).restoreImportPut(); });
    await panel(page).getByRole('button', { name: '重试未确认项' }).click(); await expect(panel(page)).toContainText('新增 3');
    await panel(page).getByRole('button', { name: '重新预览本页' }).click(); await expect(panel(page)).toContainText('待添加 1');
    await panel(page).getByRole('button', { name: '确认添加', exact: true }).click(); await expect(panel(page)).toContainText('新增 1');
    await dash.getByRole('button', { name: '扩展收藏', exact: true }).click(); await expect(dash.locator('[data-source-favorites] article')).toHaveCount(4);
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref('ABC-001') })).movie.status).toBe('untracked');
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: info.outputPath('import-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const backup = await send(dash, { type: 'SOURCE_BACKUP:EXPORT' }); expect(backup.success).toBe(true);
    await writeFile(info.outputPath('source-backup.json'), backup.text);
    await context.close(); context = await launchExtensionContext(options(profile), { headless: true }); await routes(context, posts);
    dash = await dashboard(context); await dash.getByRole('button', { name: '扩展收藏', exact: true }).click(); await expect(dash.locator('[data-source-favorites] article')).toHaveCount(4);
    await context.close(); context = await launchExtensionContext(options(restored), { headless: true }); await routes(context, posts); await suppressReleaseAnnouncementForTest(context);
    dash = await dashboard(context); expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: backup.text })).success).toBe(true);
    // 独立来源备份不包含旧库：三条独立收藏恢复，准确旧关联保留为不可用而不伪造旧影片。
    await dash.getByRole('button', { name: '扩展收藏', exact: true }).click(); await expect(dash.locator('[data-source-favorites] article')).toHaveCount(3);
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref('DEF-002') })).movie.authority.kind).toBe('unavailable'); expect(posts).toEqual([]);
    await writeFile(info.outputPath('result.json'), JSON.stringify({ syntheticPage: true, nativeWrites: 0, previewWrites: 0, imported: 4, unique: 4, oldRecordProtected: true, restartFavorites: 4, sourceBackupLocalFavorites: 3, absentLegacyUnavailable: true }));
  } finally { await context.close(); await Promise.all([rm(profile, { recursive: true, force: true }), rm(restored, { recursive: true, force: true })]); }
});
