/** @file sourceLibraryDashboard.spec.ts @description Dashboard来源资料真实MV3/IDB检索、操作与重启 @module tests/extension-e2e */
import { test, expect, type Worker, type Page } from '@playwright/test';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
const head = (siteId: string, id: string, title: string) => {
  const ref = { siteId, kind: 'movie' as const, externalId: id };
  const key = JSON.stringify([JSON.stringify(['site', 1, siteId, 'movie', id]), 'und']);
  return { key, schemaVersion: 1, ref, sourceUrl: `https://${siteId === 'javbus' ? 'www.javbus.com' : 'future.example'}/${id}`, localeHint: 'und', revision: 1, observedAt: 1, signature: `${siteId}-${id}`, fields: { code: { value: id, coverage: 'complete' }, title: { value: title, coverage: 'complete' } } };
};
async function seed(worker: Worker, values = [head('javbus', 'BUS-001', 'JavBus 资料'), head('future-site', 'FUT-001', '未知站点资料')]): Promise<void> {
  await worker.evaluate(async (heads) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('javdb_multisite_v1', 2);
      request.onupgradeneeded = () => {
        const result = request.result;
        if (!result.objectStoreNames.contains('movieStates')) result.createObjectStore('movieStates', { keyPath: 'key' });
        if (!result.objectStoreNames.contains('sourceHeads')) result.createObjectStore('sourceHeads', { keyPath: 'key' });
        if (!result.objectStoreNames.contains('sourceObservations')) result.createObjectStore('sourceObservations', { keyPath: 'key' }).createIndex('by-head', 'headKey');
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const tx = db.transaction('sourceHeads', 'readwrite');
    for (const value of heads) tx.objectStore('sourceHeads').put(value);
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
  }, values);
}
async function send(page: Page, body: Record<string, unknown>) {
  return page.evaluate(request => new Promise<{success: boolean; record?: Record<string, unknown>}>((resolve, reject) => {
    chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result));
  }), body);
}
test('source dashboard saves status and explicit association across a full browser restart', async ({}, info) => {
  const config = options(info.outputPath('profile')); let context = await launchExtensionContext(config, { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await seed(worker);
    const url = `${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`;
    let page = await context.newPage(); await page.goto(url);
    let library = page.locator('[data-source-library-page]');
    await expect(library).toContainText('BUS-001'); await expect(library).toContainText('FUT-001');
    await library.getByRole('button', { name: 'BUS-001 · JavBus 资料', exact: true }).click();
    await library.getByRole('button', { name: '想看', exact: true }).click();
    await expect(library.getByRole('button', { name: '想看', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const record = { id: 'synthetic-legacy-record', videoCode: 'BUS-001', title: '已有影片', status: 'viewed', notes: '保留已有备注', tags: ['合成标签'], createdAt: 1, updatedAt: 2 };
    expect((await send(page, {type: 'DB:VIEWED_PUT', payload: { record }})).success).toBe(true);
    await library.getByRole('button', {name: '查找已有记录', exact: true}).click();
    await library.getByRole('button', {name: 'BUS-001 · 已有影片', exact: true}).click();
    await expect(library.getByRole('button', {name: '想看', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await library.getByRole('button', {name: '确认关联', exact: true}).click();
    await expect(library.getByRole('button', {name: '已看', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await library.getByText('已有记录资料', {exact: true}).click();
    await expect(library).toContainText('保留已有备注');
    await library.getByRole('button', {name: '想看', exact: true}).click();
    await expect(library.getByRole('button', {name: '想看', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({width: 1440, height: 1000});
    await page.screenshot({path: info.outputPath('sources-desktop.png'), fullPage: true});
    await page.setViewportSize({width: 390, height: 844});
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({path: info.outputPath('sources-narrow.png'), fullPage: true});
    await context.close(); context = await launchExtensionContext(config, {headless: true});
    await context.route(/^https?:\/\//, route => route.abort());
    page = await context.newPage(); await page.goto(url); library = page.locator('[data-source-library-page]');
    await library.getByRole('button', {name: 'BUS-001 · JavBus 资料', exact: true}).click();
    await expect(library).toContainText('已关联：已有影片');
    await expect(library.getByRole('button', {name: '想看', exact: true})).toHaveAttribute('aria-pressed', 'true');
    await library.getByRole('button', {name: '解除关联', exact: true}).click();
    await expect(library).toContainText('这条来源使用独立的拓展状态');
    expect((await send(page, {type: 'DB:VIEWED_GET', payload: {id: record.id}})).record).toMatchObject({status: 'want', notes: '保留已有备注', tags: ['合成标签']});
    await expect(library).not.toContainText('保留已有备注');
    const databases = await context.serviceWorkers()[0].evaluate(() => indexedDB.databases());
    expect(databases).toContainEqual({name: 'javdb_multisite_v1', version: 8}); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）
    expect(databases).toContainEqual({name: 'javdb_v1', version: 14});
  } finally { await context.close();await rm(info.outputPath('profile'),{recursive:true,force:true}); }
});
test('filtered scans continue past an empty scan window without skipping or duplicating results', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), {headless: true});
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const unknown = Array.from({length: 501}, (_, i) => head('future-site', `FUT-${String(i).padStart(3, '0')}`, '未知站点资料'));
    const known = Array.from({length: 31}, (_, i) => head('javbus', `BUS-${String(i).padStart(3, '0')}`, '来源资料'));
    await seed(worker, [...unknown, ...known]);
    const page = await context.newPage();
    await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`);
    const library = page.locator('[data-source-library-page]');
    await expect(library).toContainText('FUT-000');
    await library.getByLabel('筛选站点').fill('javbus'); await library.getByRole('button', {name: '搜索', exact: true}).click();
    await expect(library).toContainText('这一页没有匹配资料');
    await library.getByRole('button', {name: '下一页', exact: true}).click();
    await expect(library).toContainText('本页 25 条');
    const first = await library.getByRole('button', {name: /^BUS-\d+ · 来源资料$/}).allTextContents();
    await library.getByRole('button', {name: '下一页', exact: true}).click();
    await expect(library).toContainText('本页 6 条');
    const second = await library.getByRole('button', {name: /^BUS-\d+ · 来源资料$/}).allTextContents();
    expect(new Set([...first, ...second]).size).toBe(31);
    await expect(library.getByRole('button', {name: '下一页', exact: true})).toBeDisabled();
    await library.getByRole('button', {name: '上一页', exact: true}).click();
    await expect(library).toContainText('本页 25 条');
    expect(await library.getByRole('button', {name: /^BUS-\d+ · 来源资料$/}).allTextContents()).toEqual(first);
    await library.getByLabel('搜索来源资料').fill('bus-030'); await library.getByRole('button', {name: '搜索', exact: true}).click();
    await expect(library).toContainText('这一页没有匹配资料');
    await library.getByRole('button', {name: '下一页', exact: true}).click();
    await expect(library).toContainText('本页 1 条'); await expect(library).toContainText('BUS-030');
  } finally { await context.close();await rm(info.outputPath('profile'),{recursive:true,force:true}); }
});
