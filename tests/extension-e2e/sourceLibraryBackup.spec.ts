/** @file sourceLibraryBackup.spec.ts @description 真实MV3来源备份、独立配置恢复和事务失败回滚 @module tests/extension-e2e */
import { test, expect, type Page, type Worker } from '@playwright/test';
import path from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function send(page: Page, body: Record<string, unknown>): Promise<any> {
  return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result))), body);
}
const fixture = () => {
  const a = sourceBackupFixture('javbus'); const b = sourceBackupFixture('future-site');
  return { ...a, movieStates: [...a.movieStates, ...b.movieStates], sourceHeads: [...a.sourceHeads, ...b.sourceHeads], sourceObservations: [...a.sourceObservations, ...b.sourceObservations] };
};
async function preview(page: Page, text: string) {
  await page.getByLabel('选择来源资料备份').setInputFiles({ name: 'source-library.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.getByRole('region', { name: '资料导入预览' })).toBeVisible();
}
async function exported(page: Page) {
  const result = await send(page, { type: 'SOURCE_BACKUP:EXPORT' }); expect(result.success).toBe(true); return JSON.parse(result.text);
}
const contents = (value: any) => ({ ...value, exportedAt: 0 });
async function failObservationWrites(worker: Worker, enable: boolean) {
  await worker.evaluate(enabled => {
    const target = globalThis as typeof globalThis & { sourceBackupTestAdd?: typeof IDBObjectStore.prototype.add };
    if (enabled) {
      target.sourceBackupTestAdd = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value: unknown, key?: IDBValidKey) {
        if (this.name === 'sourceObservations') throw new DOMException('Synthetic quota failure', 'QuotaExceededError');
        return target.sourceBackupTestAdd!.call(this, value, key);
      };
    } else if (target.sourceBackupTestAdd) { IDBObjectStore.prototype.add = target.sourceBackupTestAdd; delete target.sourceBackupTestAdd; }
  }, enable);
}
test('exports the actual source library and restores it into another profile without rewriting current decisions', async ({}, info) => {
  const profileA = info.outputPath('profile-a'); const profileB = info.outputPath('profile-b');
  let context = await launchExtensionContext(options(profileA), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort()); await suppressReleaseAnnouncementForTest(context);
    let page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`);
    await expect(page.getByRole('heading', { name: '来源资料', exact: true })).toBeVisible();
    await preview(page, JSON.stringify(fixture()));
    await expect(page.getByRole('region', { name: '资料导入预览' })).toContainText('2 份来源资料、2 条状态和 4 条资料变化');
    await page.getByRole('button', { name: '确认补充导入' }).click();
    await expect(page.locator('[data-source-backup]')).toContainText('新增 2 份来源资料、2 条状态');
    await expect(page.locator('[data-source-library-page]')).toContainText('future-site');
    const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: '导出资料备份' }).click();
    const download = await downloadPromise; const output = info.outputPath('source-backup.json'); await download.saveAs(output);
    const text = await readFile(output, 'utf8'); expect(contents(JSON.parse(text))).toEqual(contents(await exported(page)));
    await page.screenshot({ path: info.outputPath('backup-desktop.png'), fullPage: true });
    await context.close();
    context = await launchExtensionContext(options(profileB), { headless: true });
    await context.route(/^https?:\/\//, route => route.abort()); await suppressReleaseAnnouncementForTest(context);
    const url = `${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`;
    page = await context.newPage(); await page.goto(url); await preview(page, text);
    await page.getByRole('button', { name: '确认补充导入' }).click();
    await expect(page.locator('[data-source-backup]')).toContainText('新增 2 份来源资料、2 条状态');
    expect(contents(await exported(page))).toEqual(contents(JSON.parse(text)));
    // 旧目标不存在仍只保留准确引用；明确解除后导入旧文件不能重新关联。
    const ref = fixture().movieStates[0].ref;
    expect(await send(page, { type: 'SITE_MOVIE:GET', ref })).toMatchObject({ success: true, movie: { authority: { kind: 'unavailable' } } });
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref, expectedBindingRevision: 1 })).success).toBe(true);
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', expectedBindingRevision: 2 })).success).toBe(true);
    await preview(page, text); await page.getByRole('button', { name: '确认补充导入' }).click();
    await expect(page.locator('[data-source-backup]')).toContainText('保留本机已有的 2 份资料、2 条状态');
    const state = await send(page, { type: 'SITE_MOVIE:GET', ref });
    expect(state).toMatchObject({ success: true, movie: { status: 'viewed', bindingRevision: 2, authority: { kind: 'local' } } });
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: info.outputPath('backup-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const beforeRestart = contents(await exported(page));
    await context.close(); context = await launchExtensionContext(options(profileB), { headless: true });
    await context.route(/^https?:\/\//, route => route.abort());
    page = await context.newPage(); await page.goto(url); await expect(page.locator('[data-source-backup]')).toBeVisible();
    expect(contents(await exported(page))).toEqual(beforeRestart);
  } finally { await context.close(); await Promise.all([rm(profileA, { recursive: true, force: true }), rm(profileB, { recursive: true, force: true })]); }
});
test('a late write failure rolls back all three stores and malformed input never changes the saved snapshot', async ({}, info) => {
  const profile = info.outputPath('failure-profile'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort()); await suppressReleaseAnnouncementForTest(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-sources`);
    await expect(page.locator('[data-source-backup]')).toBeVisible();
    const baseline = contents(await exported(page));
    await failObservationWrites(worker, true);
    try {
      const result = await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(fixture()) });
      expect(result.success).toBe(false); expect(JSON.stringify(result)).not.toContain('Synthetic quota');
    } finally { await failObservationWrites(worker, false); }
    expect(contents(await exported(page))).toEqual(baseline);
    expect((await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(fixture()) })).success).toBe(true);
    const saved = contents(await exported(page)); const broken = fixture(); broken.sourceObservations.shift();
    expect((await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(broken) })).success).toBe(false);
    expect(contents(await exported(page))).toEqual(saved);
    const versions = await worker.evaluate(async () => (await indexedDB.databases()).filter(db => ['javdb_v1', 'javdb_multisite_v1'].includes(db.name!)).map(db => [db.name, db.version]));
    expect(versions).toContainEqual(['javdb_v1', 14]); expect(versions).toContainEqual(['javdb_multisite_v1', 8]); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
