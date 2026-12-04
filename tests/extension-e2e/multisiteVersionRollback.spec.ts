/** @file multisiteVersionRollback.spec.ts @description 发布包与多站点开发包在同一真实profile往返及完整备份恢复 */
import { test, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { fixtureProxy, fulfill, actor, actorUrl, origin as actorOrigin, send, exported } from './helpers/sourceSubscriptionFixture';
import { missavDetail } from '../fixtures/missav';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { changeSubscription, mergeDiscovery } from '../../apps/extension/src/features/sourceSubscriptions/state';
import type { SourceLibraryBackup } from '../../apps/extension/src/shared/protocols/sourceLibraryBackup';

const baselinePath = process.env.JAVDB_EXTENSION_BASELINE_ZIP;
// 基线包的出处（12-04 实测可比对）：扩展仓自己的 GitHub Release `v2.1.5`（预发布），
// 资产名 javdb-extension-v2.1.5-build-355.zip，3,937,618 字节，SHA-256 与下一行钉死的值逐字一致；
// 用法 JAVDB_EXTENSION_BASELINE_ZIP=<该文件路径> 跑本文件，缺它则整条用例跳过。
// 注意：扩展发布件走扩展仓的 Release，不在 JavdBviewed-release 仓（那边只放客户端，见 spec/frontend/release-process.md:4）。
const baselineHash = '1d4bfe949be384eaa6dcc1bc8c700714ef74a2f2189e8ae8a73f12ee73ca6ec3';
const dbNames = ['javdb_v1', 'javdb_multisite_v1'];
const movieStores = ['movieStates', 'sourceHeads', 'sourceObservations', 'sourceSubscriptions', 'sourceWorks'];
const busRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const unboundRef = { ...busRef, externalId: 'XYZ-002' };
const missavRef = { siteId: 'missav', kind: 'movie', externalId: 'abc-001-uncensored-leak' };
const missavUrl = `https://missav.ws/dm75/cn/${missavRef.externalId}`;
const legacy = { id: 'synthetic-old-id', videoCode: 'ABC-001', title: 'Legacy synthetic movie', status: 'viewed', isFavorite: true, notes: 'Before upgrade', tags: ['synthetic'], listIds: ['local-legacy'], createdAt: 1, updatedAt: 2 };
const otherLegacy = { ...legacy, id: 'synthetic-other-id', videoCode: 'XYZ-002', title: 'Other synthetic movie' };

async function installBaseline(zip: JSZip, directory: string) {
  await rm(directory, { recursive: true, force: true }); await mkdir(directory, { recursive: true });
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const target = path.resolve(directory, entry.name);
    if (!target.startsWith(path.resolve(directory) + path.sep)) throw new Error('Unsafe baseline archive path');
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, await entry.async('nodebuffer'));
  }
}
async function workerFor(context: BrowserContext): Promise<Worker> { return context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker'); }
async function openDashboard(context: BrowserContext, tab = 'records') {
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-' + tab);
  return page;
}
async function assertLegacy(page: Page, expected: typeof legacy) {
  expect((await send(page, { type: 'DB:VIEWED_GET', payload: { id: expected.id } })).record).toMatchObject(expected);
}
async function assertRecordsUi(page: Page) {
  await page.locator('#filterSelect').selectOption('viewed');
  await expect(page.locator('#searchResultCount')).toContainText(/找到\s*2\s*个结果/);
  await expect(page.locator('#videoList')).toContainText(legacy.title);
}
async function databaseSnapshot(context: BrowserContext) {
  return (await workerFor(context)).evaluate(async ({ dbNames, movieStores }) => {
    const available = await indexedDB.databases();
    const results = [];
    for (const name of dbNames) {
      if (!available.some(db => db.name === name)) { results.push({ name, missing: true }); continue; }
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open(name); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try {
        const names = [...db.objectStoreNames]; const tx = db.transaction(names, 'readonly');
        const stores = await Promise.all(names.map(async storeName => {
          const store = tx.objectStore(storeName);
          const rows = name === 'javdb_multisite_v1' && movieStores.includes(storeName)
            ? await new Promise<unknown[]>((resolve, reject) => { const request = store.getAll(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }) : undefined;
          return { name: storeName, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
            indexes: [...store.indexNames].map(indexName => { const index = store.index(indexName); return { name: indexName, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry }; }), ...(rows ? { rows } : {}) };
        }));
        results.push({ name, version: db.version, stores });
      } finally { db.close(); }
    }
    return results;
  }, { dbNames, movieStores });
}
async function loadedBackgroundScript(context: BrowserContext): Promise<string[]> {
  const debuggerSession = await context.browser()!.newBrowserCDPSession();
  const scripts: string[] = [];
  try {
    const targets = await debuggerSession.send('Target.getTargets');
    for (const target of targets.targetInfos.filter(target => target.type === 'service_worker' && target.url.startsWith('chrome-extension:'))) {
      const attached = await debuggerSession.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Debugger script census timed out')), 5000);
        const onMessage = (event: { sessionId: string; message: string }) => {
          if (event.sessionId !== attached.sessionId) return;
          const message = JSON.parse(event.message);
          if (message.method === 'Debugger.scriptParsed' && message.params.url) scripts.push(message.params.url.split('/').pop());
          if (message.id === 1) { clearTimeout(timeout); debuggerSession.off('Target.receivedMessageFromTarget', onMessage); resolve(); }
        };
        debuggerSession.on('Target.receivedMessageFromTarget', onMessage);
        void debuggerSession.send('Target.sendMessageToTarget', { sessionId: attached.sessionId, message: JSON.stringify({ id: 1, method: 'Debugger.enable' }) }).catch(error => { clearTimeout(timeout); reject(error); });
      });
      await debuggerSession.send('Target.detachFromTarget', { sessionId: attached.sessionId });
    }
    return scripts.filter(script => script.startsWith('background.ts-'));
  } finally { await debuggerSession.detach(); }
}
function unknownSiteBackup(): SourceLibraryBackup {
  const base = sourceBackupFixture();
  const ref = { siteId: 'future-site', kind: 'actor' as const, externalId: 'synthetic-retired-actor' };
  const sub = changeSubscription(undefined, { ref, name: 'Unknown synthetic actor', url: 'https://source.example/star/synthetic-retired-actor', enabled: false, removed: true, expectedRevision: 0 }, 1);
  const work = mergeDiscovery(undefined, sub, base.sourceObservations[0].input, 2);
  work.isRead = true; work.isHidden = true;
  return { ...base, version: 2, sourceSubscriptions: [sub], sourceWorks: [work] };
}
function sourceData(backup: SourceLibraryBackup) { const { exportedAt: _at, ...data } = backup; return data; }
async function exportFullBackup(page: Page, file: string) {
  await expect(page.locator('#exportBtn')).toBeVisible();
  const event = page.waitForEvent('download'); await page.locator('#exportBtn').click();
  await (await event).saveAs(file);
  const zip = await JSZip.loadAsync(await readFile(file)); const json = zip.file('backup.json');
  if (!json) throw new Error('Missing backup.json'); return JSON.parse(await json.async('string'));
}

test('published 2.x and multisite code preserve both databases through upgrade, rollback and full restore', async ({}, info) => {
  test.skip(!baselinePath, 'Set JAVDB_EXTENSION_BASELINE_ZIP to the verified 2.1.5 release ZIP');
  test.setTimeout(180000);
  const baselineBytes = await readFile(baselinePath!);
  expect(createHash('sha256').update(baselineBytes).digest('hex')).toBe(baselineHash);
  const baselineZip = await JSZip.loadAsync(baselineBytes, { checkCRC32: true });
  const baselineManifest = JSON.parse(await baselineZip.file('manifest.json')!.async('string'));
  const currentDist = resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd()).extensionDir;
  const currentManifest = JSON.parse(await readFile(path.join(currentDist, 'manifest.json'), 'utf8'));
  expect(baselineManifest.version).toBe('2.1.5'); expect(currentManifest.key).toBe(baselineManifest.key);
  const profile = info.outputPath('shared-profile'), restored = info.outputPath('restored-profile');
  const baselineDirectory = info.outputPath('baseline-extension'), developmentDirectory = info.outputPath('development-extension');
  let installed = baselineDirectory;
  const stages: Array<Record<string, unknown>> = []; const ids: string[] = []; let actorReads = 0;
  const checkpoint = async (stage: Record<string, unknown>) => { stages.push(stage); await writeFile(info.outputPath('progress.json'), JSON.stringify(stages, null, 2)); };
  const proxy = await fixtureProxy((url, response) => { actorReads++; fulfill(response, url); });
  let context: BrowserContext | undefined;
  const launch = async (selectedProfile: string) => {
    const options = resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_DIST: installed, JAVDB_EXTENSION_PROFILE: selectedProfile, JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
    const browser = await launchExtensionContext(options, { headless: true, extraArgs: [`--proxy-server=${proxy.proxy}`, '--proxy-bypass-list=<-loopback>'] });
    context = browser;
    await browser.route(/^https?:\/\//, route => {
      const request = route.request(); const url = new URL(request.url());
      if (request.method() !== 'GET') return route.abort();
      if (url.origin === actorOrigin && url.pathname.startsWith('/star/')) return route.continue();
      if (url.origin === 'https://missav.ws' && url.pathname === new URL(missavUrl).pathname) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<html lang="zh-Hans"><body>${missavDetail(missavUrl)}</body></html>` });
      if (url.origin === 'https://www.javbus.com' && ['ABC-001', 'XYZ-002'].includes(url.pathname.slice(1))) {
        const code = url.pathname.slice(1);
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<html><body><div class="container"><h3>${code} Synthetic</h3><div class="movie"><div class="info"><p><span class="header">ID:</span><span>${code}</span></p></div></div></div></body></html>` });
      }
      return route.abort();
    });
    browser.setDefaultTimeout(15000); browser.setDefaultNavigationTimeout(25000);
    await suppressReleaseAnnouncementForTest(browser);
    await seedExtensionStorage(browser, { settings: { userExperience: { enableSourceInfoPanel: true } } }); // 2026-11-22 面板默认关；本场景站点页断言面板注入（旧版本读 `!==false` 同为开），显式开
    await expect.poll(async () => (await workerFor(browser)).evaluate(() => chrome.runtime.onMessage.hasListeners())).toBe(true);
    const expectedScript = (await readFile(path.join(installed, 'service-worker-loader.js'), 'utf8')).match(/assets\/(background\.ts-[^']+\.js)/)?.[1];
    expect(expectedScript).toBeTruthy();
    // 安装后等待当前后台真正切换；只刷新SW脚本，不清理注册数据/IDB。
    const beforeScripts = await loadedBackgroundScript(browser);
    const id = await readExtensionId(browser);
    const manager = await browser.newPage(); await manager.goto('chrome://extensions/');
    const developerMode = manager.locator('extensions-toolbar #devMode');
    if (await developerMode.getAttribute('aria-pressed') !== 'true') await developerMode.click();
    // 与用户更新解压目录后点击Chrome“重新加载”相同，不卸载或清理任何资产。
    await manager.locator(`extensions-item[id="${id}"] #dev-reload-button`).click();
    await expect.poll(() => loadedBackgroundScript(browser), { timeout: 15000 }).toContain(expectedScript);
    await manager.close();
    await writeFile(info.outputPath(`scripts-${ids.length}.json`), JSON.stringify({ expectedScript, beforeScripts, afterScripts: await loadedBackgroundScript(browser) }, null, 2));
    await suppressReleaseAnnouncementForTest(browser); ids.push(await readExtensionId(browser)); return browser;
  };
  const close = async () => { await context?.close(); context = undefined; };
  const installCurrent = async () => { installed = developmentDirectory; };
  try {
    await installBaseline(baselineZip, baselineDirectory);
    await cp(currentDist, developmentDirectory, { recursive: true });
    context = await launch(profile); let dash = await openDashboard(context);
    for (const record of [legacy, otherLegacy]) expect((await send(dash, { type: 'DB:VIEWED_PUT', payload: { record } })).success).toBe(true);
    for (const id of ['local-independent', 'local-legacy']) expect((await send(dash, { type: 'DB:LISTS_PUT', payload: { record: { id, name: id, type: 'local', source: 'local', createdAt: 1, updatedAt: 1 } } })).success).toBe(true);
    await dash.reload(); await assertRecordsUi(dash); await assertLegacy(dash, legacy);
    const baselineSchema = await databaseSnapshot(context);
    expect(baselineSchema.find(db => db.name === 'javdb_v1')?.version).toBe(14);
    expect(baselineSchema.find(db => db.name === 'javdb_multisite_v1')).toEqual({ name: 'javdb_multisite_v1', missing: true });
    await checkpoint({ stage: 'published-2.1.5', oldRecordsUsable: true, newDatabaseAbsent: true });
    await close(); await installCurrent(); context = await launch(profile); dash = await openDashboard(context);
    await assertLegacy(dash, legacy); await assertRecordsUi(dash);
    const missav = await context.newPage(); await missav.goto(missavUrl);
    await missav.locator('[data-site-movie-status] [data-status="want"]').click();
    await expect(missav.locator('[data-site-movie-status] [data-status="want"]')).toHaveAttribute('aria-pressed', 'true');
    await missav.locator('[data-site-movie-status] [data-favorite]').click();
    await expect(missav.locator('[data-site-movie-status] [data-favorite]')).toHaveAttribute('aria-pressed', 'true');
    await expect(missav.locator('[data-site-movie-source]')).toContainText('已保存');
    const bus = await context.newPage(); await bus.goto('https://www.javbus.com/ABC-001');
    await expect(bus.locator('[data-site-movie-status] [data-status="untracked"]')).toBeEnabled();
    expect((await send(dash, { type: 'SITE_MOVIE:BIND', ref: busRef, legacyRecordId: legacy.id, expectedBindingRevision: 0 })).success).toBe(true);
    await bus.reload(); await expect(bus.locator('[data-site-movie-status] [data-status="viewed"]')).toHaveAttribute('aria-pressed', 'true');
    expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: unboundRef, status: 'want', expectedBindingRevision: 0 })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:BIND', ref: unboundRef, legacyRecordId: otherLegacy.id, expectedBindingRevision: 0 })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:UNBIND', ref: unboundRef, expectedBindingRevision: 1 })).success).toBe(true);
    expect((await send(dash, { type: 'SITE_MOVIE:SET_LIST', ref: missavRef, listId: 'local-independent', included: true, expectedBindingRevision: 0 })).success).toBe(true);
    const actorPage = await context.newPage(); await actorPage.goto(actorUrl);
    await actorPage.locator('[data-source-subscription]').getByRole('button', { name: '订阅演员', exact: true }).click();
    await expect(actorPage.locator('[data-source-subscription]').getByRole('button', { name: '暂停订阅' })).toBeVisible();
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: actor, expectedRevision: 1, restart: false })).success).toBe(true);
    let saved: SourceLibraryBackup = await exported(dash);
    expect(saved.sourceWorks).toHaveLength(3); expect(saved.sourceSubscriptions?.[0].scan).toMatchObject({ pages: 2, status: 'complete' });
    for (const [index, field] of ['isRead', 'isHidden'].entries()) {
      const work = saved.sourceWorks![index];
      expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:STATE', key: work.key, field, value: true, expectedRevision: work.stateRevision })).success).toBe(true);
    }
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SET', ref: actor, name: 'Synthetic actor', url: actorUrl, enabled: false, removed: true, expectedRevision: 1 })).success).toBe(true);
    expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(unknownSiteBackup()) })).success).toBe(true);
    for (const page of context.pages()) if (page !== dash) await page.close();
    saved = await exported(dash); const beforeRollback = sourceData(saved); const newSchema = await databaseSnapshot(context);
    expect(newSchema.find(db => db.name === 'javdb_v1')).toEqual(baselineSchema.find(db => db.name === 'javdb_v1'));
    expect(newSchema.find(db => db.name === 'javdb_multisite_v1')?.version).toBe(8); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天
    await checkpoint({ stage: 'multisite-first-upgrade', fiveStores: true, sourceHeads: saved.sourceHeads.length, states: saved.movieStates.length, discoveries: saved.sourceWorks?.length, subscriptions: saved.sourceSubscriptions?.length });
    const readCount = actorReads;
    await close(); installed = baselineDirectory; context = await launch(profile); dash = await openDashboard(context);
    await assertLegacy(dash, legacy); await assertRecordsUi(dash);
    expect(await databaseSnapshot(context)).toEqual(newSchema);
    const edited = { ...legacy, status: 'browsed', notes: 'Edited while running released 2.x', tags: ['edited-in-2x'], listIds: ['local-independent'], updatedAt: 3 };
    expect((await send(dash, { type: 'DB:VIEWED_PUT', payload: { record: edited } })).success).toBe(true); await assertLegacy(dash, edited);
    const oldBackup = await exportFullBackup(await openDashboard(context, 'backup'), info.outputPath('legacy-backup.zip'));
    expect(oldBackup.sourceLibrary).toBeUndefined();
    expect(oldBackup.idb.viewedRecords).toContainEqual(expect.objectContaining(edited));
    expect(await databaseSnapshot(context)).toEqual(newSchema);
    await checkpoint({ stage: 'published-rollback', newDataUnchanged: true, oldRecordWriteWorked: true, legacyBackupExcludesNewDomain: true });
    await close(); await installCurrent(); context = await launch(profile); dash = await openDashboard(context, 'sources');
    expect(sourceData(await exported(dash))).toEqual(beforeRollback); expect(await databaseSnapshot(context)).toEqual(newSchema);
    await assertLegacy(dash, edited);
    expect(await send(dash, { type: 'SITE_MOVIE:GET', ref: busRef })).toMatchObject({ success: true, movie: { status: 'browsed', bindingRevision: 1, authority: { kind: 'legacy', legacyRecordId: legacy.id }, shared: { notes: edited.notes }, listIds: ['local-independent'] } });
    expect(await send(dash, { type: 'SITE_MOVIE:GET', ref: unboundRef })).toMatchObject({ movie: { status: 'want', bindingRevision: 2, authority: { kind: 'local' } } });
    expect(await send(dash, { type: 'SITE_MOVIE:GET', ref: missavRef })).toMatchObject({ movie: { status: 'want', isFavorite: true, listIds: ['local-independent'], authority: { kind: 'local' } } });
    expect((await send(dash, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref: { siteId: 'future-site', kind: 'actor', externalId: 'synthetic-retired-actor' }, expectedRevision: 1, restart: false })).success).toBe(false);
    const resumed = await context.newPage(); await resumed.goto(missavUrl);
    await expect(resumed.locator('[data-site-movie-status] [data-status="want"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(resumed.locator('[data-site-movie-status] [data-favorite]')).toHaveAttribute('aria-pressed', 'true');
    await resumed.close();
    expect(actorReads).toBe(readCount);
    await checkpoint({ stage: 'multisite-reupgrade', exactAssetsPreserved: true, oldEditsVisibleThroughBinding: true, explicitUnbindPreserved: true, cancelledSubscriptionsNotExecuted: true });
    const fullPath = info.outputPath('multisite-full-backup.zip');
    const full = await exportFullBackup(await openDashboard(context, 'backup'), fullPath);
    expect(sourceData(full.sourceLibrary)).toEqual(beforeRollback);
    await close(); context = await launch(restored); dash = await openDashboard(context, 'backup');
    await dash.locator('#importFile').setInputFiles(fullPath);
    await expect(dash.locator('.confirm-modal')).toContainText('来源资料');
    await Promise.all([dash.waitForEvent('load'), dash.locator('#confirmOk').click()]);
    expect(sourceData(await exported(dash))).toEqual(beforeRollback); await assertLegacy(dash, edited);
    expect(await databaseSnapshot(context)).toEqual(newSchema);
    expect(new Set(ids).size).toBe(1); expect(actorReads).toBe(readCount);
    await checkpoint({ stage: 'fresh-profile-full-restore', exactAssetsPreserved: true, legacyEditsPreserved: true, noAutoScanning: true });
    await writeFile(info.outputPath('result.json'), JSON.stringify({ passed: true, baselineSha256: baselineHash, baselineVersion: baselineManifest.version, developmentManifestVersion: currentManifest.version, developmentCodeIsUnreleased: true, backgroundScriptsVerified: true, installationMethod: 'Chrome-extensions-manager-reload-same-key-and-profile', extensionId: ids[0], syntheticSites: true, fullBrowserStarts: ids.length, stages, actorReads }, null, 2));
  } finally {
    await close(); proxy.close(); await Promise.all([profile, restored, baselineDirectory, developmentDirectory].map(directory => rm(directory, { recursive: true, force: true })));
  }
});
