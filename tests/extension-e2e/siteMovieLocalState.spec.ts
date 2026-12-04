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
/** 关闭「访问录入番号库」：进入作品页即自动录入一次已浏览（`65987d0c7`，2026-11-16）会把从未写过的行翻成 browsed，
 *  与本 spec 要验的手动标记/关联语义抢时序——新作品页首次进入时的 untracked 断言按写库先后翻牌，解除关联后
 *  「恢复独立本机状态」的 untracked 期望也变成"自动录入是否已落地"的竞态（该用例写于 11-10，早于这条特性）。
 *  做法照同族既有裁决：`siteMovieLists.spec.ts:13` 在 setup 预置同一开关（research/2026-11-21-sitemovielists-e2e-triage.md:5，
 *  修法 `871b7ab30`），断言目标一字不改。getSettings 对 userExperience 做 deep-merge（storage.ts:234-236），其余默认值不受影响。 */
async function disableVisitRecording(context: BrowserContext) {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => new Promise<void>(resolve => chrome.storage.local.get('settings', stored => {
    const next = ((stored && stored.settings) || {}) as Record<string, unknown>;
    next.userExperience = { ...((next.userExperience as Record<string, unknown> | undefined) || {}), enableVisitRecording: false };
    chrome.storage.local.set({ settings: next }, () => resolve());
  })));
}
/** 统一 setup：注册合成详情页 + 压掉更新公告 + 关闭访问录入（理由见上）。 */
async function setup(context: BrowserContext) {
  await suppressReleaseAnnouncementForTest(context); await fixture(context); await disableVisitRecording(context);
}
const status = (page: Page, value: string) => page.locator(`[data-site-movie-status] [data-status="${value}"]`);
test('local status survives navigation, reload and full browser restart in a separate database', async ({}, info) => {
  const config = options(info.outputPath('profile')); let context = await launchExtensionContext(config, { headless: true });
  try {
    await setup(context);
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
    expect(databases).toContainEqual({ name: 'javdb_multisite_v1', version: 8 }); // 11-23 提交 7e25388dd 把站点新库升到 8，用例当时没跟上（之后一直恒红）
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
    await setup(context);
    const id = await readExtensionId(context); const popup = await context.newPage(); await popup.goto(extensionPageUrl(id, 'popup/popup.html'));
    const record = { id: 'fixture-old-id', title: 'Existing ABC-001', videoCode: 'ABC-001', status: 'viewed', notes: 'preserve me', tags: ['synthetic'], createdAt: 1, updatedAt: 2 };
    expect((await message(popup, { type: 'DB:VIEWED_PUT', payload: { record } })).success).toBe(true);
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'untracked')).toHaveAttribute('aria-pressed', 'true');
    await status(page, 'want').click(); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await page.getByText('关联已有记录', { exact: true }).click();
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
    await setup(context);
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

test('list and favorites cards share detail status across tabs, appended cards and reload', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  const card = (code: string) => `<div class="item" style="width:250px;height:220px;position:relative;border:1px solid #ddd"><a class="movie-box" href="/${code}"><div class="photo-frame" style="height:160px;background:#eee"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
  const cards = (page: Page) => page.locator('[data-site-movie-card]');
  const action = (page: Page, index: number, value: string) => cards(page).nth(index).locator(`button[data-status="${value}"]`);
  try {
    // 本用例自带列表/收藏页路由替身，不走 setup 的详情页注册，只复用同一份访问录入预置。
    await suppressReleaseAnnouncementForTest(context); await disableVisitRecording(context);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, listEnhancement: { ...settings.listEnhancement, enabled: true, showStatusBadge: true, enableStatusQuickAction: true } } });
    });
    await context.route('https://www.javbus.com/**', route => {
      const pathname = new URL(route.request().url()).pathname;
      return route.fulfill({ contentType: 'text/html', body: pathname === '/' || pathname.startsWith('/member/')
        ? `<!doctype html><html><body><div id="waterfall" style="display:flex;gap:12px">${card('ABC-001')}${card('XYZ-002')}${card('ABC-001')}</div></body></html>`
        : detail(pathname.slice(1)) });
    });
    const list = await context.newPage(); await list.goto('https://www.javbus.com/');
    await expect(cards(list)).toHaveCount(3); await expect(action(list, 0, 'want')).toBeEnabled();
    await action(list, 0, 'want').click(); await expect(action(list, 2, 'want')).toHaveAttribute('aria-pressed', 'true');
    expect(list.url()).toBe('https://www.javbus.com/');
    const movie = await context.newPage(); await movie.goto('https://www.javbus.com/ABC-001');
    await expect(status(movie, 'want')).toHaveAttribute('aria-pressed', 'true');
    await status(movie, 'viewed').click(); await expect(action(list, 0, 'viewed')).toHaveAttribute('aria-pressed', 'true');
    const favorites = await context.newPage(); await favorites.goto('https://www.javbus.com/member/&mdl=favor&mod=ce&sort=0');
    await expect(action(favorites, 0, 'viewed')).toHaveAttribute('aria-pressed', 'true');
    await action(favorites, 0, 'browsed').click(); await expect(status(movie, 'browsed')).toHaveAttribute('aria-pressed', 'true');
    await list.evaluate(html => document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', html), card('NEW-003'));
    await expect(cards(list)).toHaveCount(4); await action(list, 3, 'want').click();
    await expect(action(list, 3, 'want')).toHaveAttribute('aria-pressed', 'true');
    await list.reload(); await expect(action(list, 0, 'browsed')).toHaveAttribute('aria-pressed', 'true');
    await list.screenshot({ path: info.outputPath('list-status.png'), fullPage: true });
    await favorites.screenshot({ path: info.outputPath('collection-status.png'), fullPage: true });
  } finally { await context.close(); }
});

test('shared details and media stay tied to an explicit record across changes, errors and unlink', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  try {
    await setup(context);
    const id = await readExtensionId(context); const popup = await context.newPage(); await popup.goto(extensionPageUrl(id, 'popup/popup.html'));
    const old = { id: 'fixture-old', title: 'Existing ABC-001', videoCode: 'ABC-001', status: 'want', notes: 'Fixture note', userTags: ['Keep tag'], isFavorite: true, createdAt: 1, updatedAt: 2 };
    expect((await message(popup, { type: 'DB:VIEWED_PUT', payload: { record: old } })).success).toBe(true);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(async () => {
      await chrome.storage.local.set({ local_media_library_state: { version: 1, updatedAt: 1, entries: [{ serverType: 'local', serverName: 'Fixture', relativePath: 'ABC-001.mp4', fileName: 'ABC-001.mp4', code: 'ABC-001', size: 1, mtime: 1, updatedAt: 1, producerId: 'fixture-device', sourceId: 'fixture-source', key: JSON.stringify(['fixture-device', 'fixture-source', 'ABC-001.mp4']) }] } });
    });
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    const panel = page.locator('[data-site-movie-status]');
    await expect(panel).not.toContainText('Fixture note');
    expect((await message(popup, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: 'fixture-old', expectedBindingRevision: 0 })).success).toBe(true);
    await expect(panel).toContainText('已入库'); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await panel.getByText('已有记录资料', { exact: true }).click();
    await expect(panel).toContainText('Fixture note'); await expect(panel).toContainText('Keep tag'); await expect(panel).toContainText('已收藏');
    await worker.evaluate(async () => { await chrome.storage.local.set({ local_media_library_state: { version: 1, updatedAt: 2, entries: [] } }); });
    await expect(panel).toContainText('当前未命中媒体库'); await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    const pinned = { ...old, notes: 'Updated fixture note', mediaStateOverrides: { inLibrary: false, realWatched: true } };
    expect((await message(popup, { type: 'DB:VIEWED_PUT', payload: { record: pinned } })).success).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(panel).toContainText('Updated fixture note'); await expect(panel).toContainText('真实已看（手动）'); await expect(panel).toContainText('入库标记已手动关闭');
    await worker.evaluate(() => {
      const original = chrome.storage.local.get;
      Object.assign(globalThis, { restoreMediaRead: () => { chrome.storage.local.get = original; } });
      chrome.storage.local.get = function (...args: Parameters<typeof chrome.storage.local.get>) {
        if (Array.isArray(args[0]) && args[0].includes('local_media_library_state')) return Promise.reject(new Error('synthetic media read failure'));
        return original.apply(chrome.storage.local, args);
      } as typeof chrome.storage.local.get;
    });
    await panel.getByRole('button', { name: '重新读取', exact: true }).click(); await expect(panel).toContainText('媒体状态暂时无法读取');
    await status(page, 'viewed').click(); await expect(panel).toContainText('已保存'); await expect(status(page, 'viewed')).toHaveAttribute('aria-pressed', 'true');
    expect((await message(popup, { type: 'DB:VIEWED_GET', payload: { id: 'fixture-old' } })).record).toMatchObject({ status: 'viewed', notes: 'Updated fixture note', userTags: ['Keep tag'] });
    await worker.evaluate(() => { (globalThis as typeof globalThis & { restoreMediaRead: () => void }).restoreMediaRead(); });
    await panel.getByRole('button', { name: '重新读取', exact: true }).click(); await expect(panel).not.toContainText('媒体状态暂时无法读取');
    await page.screenshot({ path: info.outputPath('shared-record-media.png'), fullPage: true });
    await panel.getByRole('button', { name: '解除关联', exact: true }).click();
    await expect(panel).not.toContainText('Updated fixture note'); await expect(panel).not.toContainText('真实已看');
    await expect(status(page, 'untracked')).toHaveAttribute('aria-pressed', 'true');
    expect((await message(popup, { type: 'DB:VIEWED_GET', payload: { id: 'fixture-old' } })).record).toMatchObject({ status: 'viewed', notes: 'Updated fixture note' });
  } finally { await context.close(); }
});

test('a background refresh keeps unlink usable and cannot replace the subsequent explicit result', async ({}, info) => {
  const context = await launchExtensionContext(options(info.outputPath('profile')), { headless: true });
  try {
    await setup(context);
    const id = await readExtensionId(context); const popup = await context.newPage(); await popup.goto(extensionPageUrl(id, 'popup/popup.html'));
    const record = { id: 'refresh-fixture', title: 'Existing ABC-001', videoCode: 'ABC-001', status: 'browsed', createdAt: 1, updatedAt: 2 };
    expect((await message(popup, { type: 'DB:VIEWED_PUT', payload: { record } })).success).toBe(true);
    expect((await message(popup, { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0 })).success).toBe(true);
    expect((await message(popup, { type: 'SITE_MOVIE:BIND', ref, legacyRecordId: record.id, expectedBindingRevision: 0 })).success).toBe(true);
    const page = await context.newPage(); await page.goto('https://www.javbus.com/ABC-001');
    await expect(status(page, 'browsed')).toHaveAttribute('aria-pressed', 'true');
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await worker.evaluate(() => {
      const original = chrome.storage.local.get;
      const releases: Array<() => void> = [];
      const probe = { reads: 0, unlinks: 0, release: () => { chrome.storage.local.get = original; for (const resolve of releases) resolve(); } };
      Object.assign(globalThis, { sourceRefreshProbe: probe });
      chrome.runtime.onMessage.addListener(message => { if (message.type === 'SITE_MOVIE:UNBIND') probe.unlinks += 1; });
      chrome.storage.local.get = function (...args: Parameters<typeof chrome.storage.local.get>) {
        const result = original.apply(chrome.storage.local, args);
        if (Array.isArray(args[0]) && args[0].includes('local_media_library_state')) {
          probe.reads += 1;
          return Promise.resolve(result).then(value => new Promise(resolve => releases.push(() => resolve(value))));
        }
        return result;
      } as typeof chrome.storage.local.get;
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => worker.evaluate(() => (globalThis as typeof globalThis & { sourceRefreshProbe: { reads: number } }).sourceRefreshProbe.reads)).toBeGreaterThan(0);
    const unlink = page.getByRole('button', { name: '解除关联', exact: true });
    await expect(unlink).toBeEnabled(); await unlink.click();
    await expect.poll(() => worker.evaluate(() => (globalThis as typeof globalThis & { sourceRefreshProbe: { unlinks: number } }).sourceRefreshProbe.unlinks)).toBe(1);
    await worker.evaluate(() => (globalThis as typeof globalThis & { sourceRefreshProbe: { release: () => void } }).sourceRefreshProbe.release());
    await expect(status(page, 'want')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-site-movie-status]')).not.toContainText('共用已有记录');
    await page.screenshot({ path: info.outputPath('refresh-unlink.png'), fullPage: true });
  } finally { await context.close(); }
});
