/**
 * @file siteMovieLocalState.spec.ts
 * @description 合成JavBus页上的真实MV3消息/IndexedDB/浏览器重启验收
 * @module tests/extension-e2e
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { launchExtensionContext, readExtensionId, resolveExtensionHarnessOptions, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
const detail = (code: string) => `<!doctype html><html><head><title>Local fixture</title></head><body><div class="container"><h3>${code} Local fixture</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>${code}</span></p></div></div></div></body></html>`;
const ref = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
async function fixture(context: BrowserContext) {
  await context.route('https://www.javbus.com/**', route => {
    const code = new URL(route.request().url()).pathname.slice(1);
    return route.fulfill({ contentType: 'text/html', body: detail(code) });
  });
}
async function message(page: Page, body: Record<string, unknown>) {
  return page.evaluate(request => new Promise<{ success: boolean; error?: string; record?: Record<string, unknown> }>((resolve, reject) => {
    chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result));
  }), body);
}
function options(profile: string) {
  return resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
}
const status = (page: Page, value: string) => page.locator(`[data-site-movie-status] [data-status="${value}"]`);
test('local status survives navigation, reload and full browser restart in a separate database', async ({}, info) => {
  const config = options(info.outputPath('profile')); let context = await launchExtensionContext(config, { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context); await fixture(context);
    let page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'want')).toBeEnabled(); await status(page, 'want').click();
    await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await page.reload(); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    const second = await context.newPage(); await second.goto('https://www.javbus.com/ABC-001');
    await expect(status(second, 'want')).toHaveAttribute('aria-pressed', 'true');
    await status(second, 'viewed').click(); await expect(status(page, 'viewed')).toHaveAttribute('aria-pressed', 'true');
    await status(page, 'want').click(); await expect(status(second, 'want')).toHaveAttribute('aria-pressed', 'true'); await second.close();
    await page.goto('https://www.javbus.com/XYZ-002'); await expect(status(page, 'untracked')).toHaveAttribute('aria-pressed', 'true');
    await context.close(); context = await launchExtensionContext(config, { headless: true });
    await fixture(context); page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const databases = await worker.evaluate(() => indexedDB.databases());
    expect(databases).toContainEqual({ name: 'javdb_multisite_v1', version: 1 });
    expect(databases).toContainEqual({ name: 'javdb_v1', version: 14 });
    const id = await readExtensionId(context); const popup = await context.newPage();
    await popup.goto(extensionPageUrl(id, 'popup/popup.html'));
    expect((await message(popup, { type: 'DB:VIEWED_GET', payload: { id: 'ABC-001' } })).record).toBeUndefined();
    await page.screenshot({ path: info.outputPath('local-status.png'), fullPage: true });
  } finally { await context.close(); }
});
test('explicit association shares the existing record without overwriting notes or reviving deleted records', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context); await fixture(context);
    const id = await readExtensionId(context); const popup = await context.newPage(); await popup.goto(extensionPageUrl(id, 'popup/popup.html'));
    const record = { id: 'fixture-old-id', title: 'Existing ABC-001', videoCode: 'ABC-001', status: 'viewed', notes: 'preserve me', tags: ['synthetic'], createdAt: 1, updatedAt: 2 };
    expect((await message(popup, { type: 'DB:VIEWED_PUT', payload: { record } })).success).toBe(true);
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'untracked')).toHaveAttribute('aria-pressed', 'true');
    await status(page, 'want').click(); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('[data-site-movie-status] summary').click();
    await page.getByRole('button', { name: '查找', exact: true }).click();
    await expect(page.getByRole('button', { name: '关联这条记录' })).toBeVisible();
    await page.getByRole('button', { name: '关联这条记录' }).click();
    await expect(status(page, 'viewed')).toHaveAttribute('aria-pressed', 'true');
    await status(page, 'browsed').click(); await expect(status(page, 'browsed')).toHaveAttribute('aria-pressed', 'true');
    expect((await message(popup, { type: 'DB:VIEWED_GET', payload: { id: record.id } })).record).toMatchObject({ status: 'browsed', notes: 'preserve me', tags: ['synthetic'] });
    const stale = await message(popup, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0 });
    expect(stale).toMatchObject({ success: false, error: '关联已变化，请重新读取后操作' });
    await page.getByRole('button', { name: '解除关联', exact: true }).click(); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await message(popup, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: record.id, expectedBindingRevision: 2 });
    await message(popup, { type: 'DB:VIEWED_DELETE', payload: { id: record.id } });
    await page.reload(); await expect(page.locator('[data-site-movie-status]')).toContainText('关联记录已删除或不可用');
    await expect(status(page, 'viewed')).toBeDisabled();
    const rejected = await message(popup, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', expectedBindingRevision: 3 });
    expect(rejected.success).toBe(false);
    await page.screenshot({ path: info.outputPath('deleted-association.png'), fullPage: true });
  } finally { await context.close(); }
});

test('a real IndexedDB transaction failure retains the prior state and permits retry', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context); await fixture(context);
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'want')).toBeEnabled(); await status(page, 'want').click();
    await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    // 仅在独立测试profile注入IDB API失败，不把故障注入说成真实磁盘耗尽。
    await worker.evaluate(() => {
      const saved = IDBObjectStore.prototype.put;
      Object.assign(globalThis, { restoreSiteMovieTestPut: () => { IDBObjectStore.prototype.put = saved; } });
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
        if (this.transaction.db.name === 'javdb_multisite_v1') throw new DOMException('fixture quota', 'QuotaExceededError');
        return saved.apply(this, args);
      };
    });
    await status(page, 'viewed').click();
    await expect(page.locator('[data-site-movie-status]')).toContainText('读取或保存失败');
    await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await worker.evaluate(() => {
      const scope = globalThis as unknown as { restoreSiteMovieTestPut: () => void }; scope.restoreSiteMovieTestPut();
    });
    await page.reload(); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await status(page, 'viewed').click(); await expect(status(page, 'viewed')).toHaveAttribute('aria-pressed', 'true');
  } finally { await context.close(); }
});
