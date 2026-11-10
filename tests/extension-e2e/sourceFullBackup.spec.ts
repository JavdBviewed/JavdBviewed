import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
/** @file sourceFullBackup.spec.ts @description 完整ZIP和本机合成WebDAV的真实拓展备份恢复 @module tests/extension-e2e */
import { test, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { createServer } from 'node:http';
import path from 'node:path';
import { readFile, rm, writeFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { changeSubscription, mergeDiscovery } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
function fullSourceFixture() {
  const source = sourceBackupFixture();
  source.sourceObservations[0].input.identity = { scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'future.edition', value: 'synthetic-original' }] };
  let current = advanceSourceMovie(undefined, source.sourceObservations[0].input, 1)!;
  current = advanceSourceMovie(current, source.sourceObservations[1].input, 2)!;
  source.sourceHeads = [current];
  const ref = { siteId: source.sourceHeads[0].ref.siteId, kind: 'actor' as const, externalId: 'synthetic-actor' };
  const sub = changeSubscription(undefined, { ref, name: 'Synthetic actor', url: new URL('/star/synthetic-actor', source.sourceHeads[0].sourceUrl).href, enabled: false, removed: true, expectedRevision: 0 }, 1);
  const work = mergeDiscovery(undefined, sub, source.sourceObservations[0].input, 2);work.isRead = true;work.isHidden = true;
  Object.assign(source.movieStates[0], { statusChoice: source.movieStates[0].status, listIds: [], listChoices: { 'explicit-cancel': false }, isFavorite: false });
  return { ...source, version: 4 as const, sourceSubscriptions: [sub], sourceWorks: [work] };
}
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), body); }
async function open(context: BrowserContext, allowedUrl = '') {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(allowed => {
    const originalFetch = fetch.bind(globalThis);
    globalThis.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(chrome.runtime.getURL('')) || (allowed && url.startsWith(allowed))) return originalFetch(input, init);
      return Promise.reject(new TypeError('External requests disabled by synthetic test'));
    };
  }, allowedUrl);
  await suppressReleaseAnnouncementForTest(context);
  const page = await context.newPage(); page.setDefaultTimeout(10_000); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-backup`);
  await expect(page.locator('#exportBtn')).toBeVisible(); return page;
}
async function sourceContents(page: Page) {
  const result = await send(page, { type: 'SOURCE_BACKUP:EXPORT' }); expect(result.success).toBe(true);
  const { exportedAt: _at, ...contents } = JSON.parse(result.text); return contents;
}
const onlySources = { categories: { settings: false, userProfile: false, viewed: false, actors: false, newWorks: false, lists: false, magnets: false, logs: false, magnetPushLogs: false, importStats: false, sourceLibrary: true } };
async function configureDav(worker: Worker, url: string) {
  await worker.evaluate(async url => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, webdav: { ...settings.webdav, enabled: true, url, username: 'synthetic', password: 'synthetic', configs: [], backupRange: { coreData: true, actorData: false, newWorksData: false, systemConfig: false, logsData: false } } } });
  }, url);
}
test('existing local ZIP buttons restore source history and exact legacy favorites into a fresh profile', async ({}, info) => {
  const profileA = info.outputPath('source-profile'); const profileB = info.outputPath('restored-profile');
  let context = await launchExtensionContext(options(profileA), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort()); let page = await open(context);
    const fixture = fullSourceFixture();fixture.movieStates[0].listIds = ['local-independent'];
    for (const id of ['local-independent', 'local-legacy']) expect((await send(page, { type: 'DB:LISTS_PUT', payload: { record: { id, name: id, type: 'local', source: 'local', createdAt: 1, updatedAt: 1 } } })).success).toBe(true);
    const old = { id: 'synthetic-old-id', title: 'Synthetic legacy', status: 'viewed', isFavorite: true, notes: 'Synthetic note', listIds: ['local-legacy'], createdAt: 1, updatedAt: 2 };
    expect((await send(page, { type: 'DB:VIEWED_PUT', payload: { record: old } })).success).toBe(true);
    expect((await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(fixture) })).success).toBe(true);
    const original = await sourceContents(page);
    expect(original.sourceHeads[0].identity.facts).toEqual([{ name: 'future.edition', value: 'synthetic-original' }]);
    const downloadPromise = page.waitForEvent('download'); await page.locator('#exportBtn').click();
    const download = await downloadPromise; const file = info.outputPath('complete-backup.zip'); await download.saveAs(file);
    const archive = await JSZip.loadAsync(await readFile(file)); const json = archive.file('backup.json'); expect(json).not.toBeNull();
    if (!json) throw new Error('backup.json missing');
    const text = await json.async('string'); const backup = JSON.parse(text);
    expect(backup.sourceLibrary.movieStates).toEqual(fixture.movieStates); expect(backup.sourceLibrary.sourceObservations).toHaveLength(2);
    expect(backup.sourceLibrary.sourceSubscriptions).toEqual(fixture.sourceSubscriptions);expect(backup.sourceLibrary.sourceWorks).toEqual(fixture.sourceWorks);
    expect(backup.idb.viewedRecords).toContainEqual(expect.objectContaining(old));
    await context.close(); context = await launchExtensionContext(options(profileB), { headless: true });
    await context.route(/^https?:\/\//, route => route.abort()); page = await open(context);
    await page.locator('#importFile').setInputFiles(file);
    await expect(page.locator('.confirm-modal')).toContainText('来源资料：1 条，影片状态 1 条');
    await expect(page.locator('.confirm-modal')).toContainText('保留当前收藏');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.confirm-modal').evaluate(async element => { await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))); });
    await page.screenshot({ path: info.outputPath('complete-import-mobile.png'), fullPage: true });
    await Promise.all([page.waitForEvent('load'), page.locator('#confirmOk').click()]);
    expect(await sourceContents(page)).toEqual(original);
    const restoredLists = await send(page, { type: 'DB:LISTS_GET_ALL' });expect(restoredLists.records.map((row: any) => row.id)).toEqual(expect.arrayContaining(['local-independent', 'local-legacy']));
    const ref = fixture.movieStates[0].ref;
    expect(await send(page, { type: 'SITE_MOVIE:GET', ref })).toMatchObject({ success: true, movie: { status: 'viewed', isFavorite: true, listIds: ['local-legacy'], authority: { kind: 'legacy' } } });
    expect((await send(page, { type: 'SITE_MOVIE:UNBIND', ref, expectedBindingRevision: 1 })).success).toBe(true);
    expect((await send(page, { type: 'SITE_MOVIE:SET_FAVORITE', ref, expectedBindingRevision: 2, isFavorite: true })).success).toBe(true);
    const second = await send(page, { type: 'restore-from-json', jsonData: text, ...onlySources });
    expect(second).toMatchObject({ success: true, summary: { categories: { sourceLibrary: { addedStates: 0, keptStates: 1, addedSources: 0, keptSources: 1 } } } });
    expect(await send(page, { type: 'SITE_MOVIE:GET', ref })).toMatchObject({ movie: { isFavorite: true, bindingRevision: 2, listIds: ['local-independent'], authority: { kind: 'local' } } });
    const beforeRestart = await sourceContents(page);
    await context.close(); context = await launchExtensionContext(options(profileB), { headless: true });
    await context.route(/^https?:\/\//, route => route.abort()); page = await open(context);
    expect(await sourceContents(page)).toEqual(beforeRestart);
  } finally { await context.close(); await Promise.all([rm(profileA, { recursive: true, force: true }), rm(profileB, { recursive: true, force: true })]); }
});
test('uploads and downloads a real ZIP through isolated WebDAV and protects both domains from malformed source data', async ({}, info) => {
  const files = new Map<string, Buffer>(); const requests: Array<{ method: string; status: number }> = [];
  const server = createServer(async (req, res) => {
    const method = req.method ?? ''; const key = req.url ?? '/';
    const reply = (status: number, body?: Buffer | string) => { requests.push({ method, status }); res.writeHead(status); res.end(body); };
    if (req.headers.authorization !== 'Basic ' + Buffer.from('synthetic:synthetic').toString('base64')) { reply(401); return; }
    if (method === 'PUT') { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); files.set(key, Buffer.concat(chunks)); reply(201); return; }
    if (method === 'PROPFIND') {
      const rows = [...files].filter(([name]) => name.endsWith('.zip')).map(([name, bytes]) => `<d:response><d:href>${name}</d:href><d:propstat><d:prop><d:getlastmodified>Tue, 10 Nov 2026 00:00:00 GMT</d:getlastmodified><d:getcontentlength>${bytes.length}</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`);
      reply(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${rows.join('')}</d:multistatus>`); return;
    }
    if (method === 'GET') { const file = files.get(key); reply(file ? 200 : 404, file); return; }
    reply(405);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('test server unavailable');
  const baseUrl = `http://127.0.0.1:${address.port}/dav/`;
  const profileA = info.outputPath('dav-source-profile'); const profileB = info.outputPath('dav-restored-profile');
  let context = await launchExtensionContext(options(profileA), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.request().url().startsWith(baseUrl) ? route.continue() : route.abort());
    let page = await open(context, baseUrl); let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await configureDav(worker, baseUrl);
    const fixture = fullSourceFixture(); expect((await send(page, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(fixture) })).success).toBe(true);
    const before = await sourceContents(page);
    expect(await send(page, { type: 'webdav-upload' })).toMatchObject({ success: true });
    const file = [...files.keys()].find(key => key.endsWith('.zip')); expect(file).toBeTruthy();
    if (!file) throw new Error('uploaded archive missing');
    const uploaded = files.get(file); expect(uploaded).toBeDefined(); if (!uploaded) throw new Error('uploaded bytes missing');
    const zip = await JSZip.loadAsync(uploaded); const entry = zip.file('backup.json'); if (!entry) throw new Error('backup.json missing');
    const backup = JSON.parse(await entry.async('string'));
    expect(backup.sourceLibrary.sourceObservations).toHaveLength(2);
    expect(backup.sourceLibrary.sourceSubscriptions).toEqual(fixture.sourceSubscriptions);expect(backup.sourceLibrary.sourceWorks).toEqual(fixture.sourceWorks); expect(backup).not.toHaveProperty('settings');
    await context.close(); context = await launchExtensionContext(options(profileB), { headless: true });
    await context.route(/^https?:\/\//, route => route.request().url().startsWith(baseUrl) ? route.continue() : route.abort());
    page = await open(context, baseUrl); worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker'); await configureDav(worker, baseUrl);
    const preview = await send(page, { type: 'WEB_DAV:RESTORE_PREVIEW', filename: file });
    expect(preview).toMatchObject({ success: true, preview: { counts: { sourceLibrary: 4 } } });
    // 从实际文件选择、类别勾选和确认入口恢复，不能只证明后台消息可调用。
    await page.locator('#syncDown').click();
    await page.locator('.webdav-file-item').filter({ hasText: file.split('/').pop()! }).click();
    await expect(page.locator('#webdavRestoreSourceLibrary')).toBeChecked();
    await expect(page.locator('#webdavRestoreSourceLibraryMode')).toHaveValue('merge');
    await expect(page.locator('#webdavRestoreSourceLibrary').locator('..').locator('..')).toContainText('状态 1');
    const checkedIds = await page.locator('.restore-options-grid input[type="checkbox"]:checked:enabled:visible').evaluateAll(elements => elements.map(element => element.id));
    for (const id of checkedIds) {
      if (id !== 'webdavRestoreSourceLibrary') await page.locator(`#${id}`).uncheck();
    }
    await page.locator('#webdavAutoBackupBeforeRestore').uncheck();
    await page.locator('#webdavRestoreSourceLibrary').uncheck();
    await page.locator('#webdavRestoreSourceLibrary').check();
    await page.locator('#webdavRestoreConfirm').click();
    await expect(page.locator('.confirm-modal')).toContainText('来源资料、收藏与订阅发现');
    await expect(page.locator('.confirm-modal')).toContainText('补充缺失');
    await page.locator('.confirm-modal').evaluate(async element => { await Promise.all(element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))); });
    await page.screenshot({ path: info.outputPath('webdav-confirm.png'), fullPage: true });
    await page.locator('#confirmOk').click();
    await expect(page.locator('#restoreResultsContainer')).toContainText('恢复完成');
    await expect(page.locator('#restoreResultsContainer')).toContainText('来源资料、收藏与订阅发现');
    expect(await sourceContents(page)).toEqual(before);
    // 原始坏字段必须在旧数据写入前失败，不能等JSON.parse覆盖后再判断。
    const old = { id: 'preserved-old', title: 'Keep current', status: 'viewed', createdAt: 1, updatedAt: 2 };
    await send(page, { type: 'DB:VIEWED_PUT', payload: { record: old } });
    const malformed = JSON.stringify({ idb: { viewedRecords: [] }, sourceLibrary: fixture }).replace('"status":"want"', '"status":"viewed","status":"want"');
    expect((await send(page, { type: 'restore-from-json', jsonData: malformed, categories: { viewed: true }, categoryModes: { viewed: 'replace' } })).success).toBe(false);
    expect(await send(page, { type: 'DB:VIEWED_GET', payload: { id: old.id } })).toMatchObject({ record: old });
    expect(await sourceContents(page)).toEqual(before);
    const empty = { format: 'javdb-source-library', version: 1, exportedAt: 1, movieStates: [], sourceHeads: [], sourceObservations: [] };
    expect((await send(page, { type: 'restore-from-json', jsonData: JSON.stringify({ sourceLibrary: empty }), ...onlySources })).success).toBe(true);
    expect((await send(page, { type: 'restore-from-json', jsonData: '{}', ...onlySources })).success).toBe(true); expect(await sourceContents(page)).toEqual(before);
    // IDB中途失败回滚新域，不宣称可回滚已完成的旧类别。
    const extra = sourceBackupFixture('another-site');
    await worker.evaluate(() => {
      const add = IDBObjectStore.prototype.add; Object.assign(globalThis, { restoreBackupAdd: () => { IDBObjectStore.prototype.add = add; } });
      IDBObjectStore.prototype.add = function (...args: Parameters<IDBObjectStore['add']>) { if (this.name === 'sourceObservations') throw new DOMException('Synthetic failure', 'QuotaExceededError'); return add.apply(this, args); };
    });
    try { expect((await send(page, { type: 'restore-from-json', jsonData: JSON.stringify({ sourceLibrary: extra }), ...onlySources })).success).toBe(false); }
    finally { await worker.evaluate(() => { (globalThis as unknown as { restoreBackupAdd(): void }).restoreBackupAdd(); }); }
    expect(await sourceContents(page)).toEqual(before);
    expect((await send(page, { type: 'restore-from-json', jsonData: JSON.stringify({ sourceLibrary: extra }), ...onlySources })).success).toBe(true);
    expect((await sourceContents(page)).sourceHeads).toHaveLength(2);
    await writeFile(info.outputPath('webdav-results.json'), JSON.stringify({ transport: 'loopback fixture', uploadedZip: true, downloadedRestored: true, actualRestoreUi: true, requestSummary: requests, sourceHeadsAfterRetry: 2, realProvider: false }, null, 2));
  } finally {
    await context.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await Promise.all([rm(profileA, { recursive: true, force: true }), rm(profileB, { recursive: true, force: true })]);
  }
});
