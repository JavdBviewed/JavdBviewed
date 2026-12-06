/** 收藏分页的真实MV3/IndexedDB验收；原站响应均为合成夹具，不证明真实分页/原站写能力。 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { queryExtensionFavorites } from './helpers/sourceLibrarySeed';
const base = 'https://www.javbus.com';
const url = (n = 1) => `${base}/member/&mdl=favor&mod=ce&sort=0${n === 1 ? '' : `&page=${n}`}`;
const ref = (n: number) => ({ siteId: 'javbus', kind: 'movie', externalId: `ABC-${n}` });
const card = (n: number) => `<div class="item"><a class="movie-box" href="/ABC-${n}"><div class="photo-frame"><img title="Synthetic ${n}"></div><div class="photo-info"><date>ABC-${n}</date></div></a></div>`;
function markup(n: number, last = 3, extras = '') {
  return `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="waterfall">${card(n)}</div>${n < last ? `<a id="next" href="${url(n + 1)}">Next</a>` : ''}${extras}</body></html>`;
}
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
const panel = (page: Page) => page.locator('[data-collection-favorite-import]');
async function send(page: Page, request: Record<string, unknown>): Promise<any> {
  return page.evaluate(body => new Promise((resolve, reject) => chrome.runtime.sendMessage(body, result => chrome.runtime.lastError ? reject(Error(chrome.runtime.lastError.message)) : resolve(result))), request);
}
async function dashboard(context: BrowserContext) {
  const page = await context.newPage(); await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
  await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 }); return page;
}
test('multi-page preview is inert and frozen, confirmation persists exact favorites across browser restart', async ({}, info) => {
  test.setTimeout(120000);
  const profile = info.outputPath('profile'); let context = await launchExtensionContext(options(profile), { headless: true });
  const requests: { url: string; method: string }[] = [];
  const installRoutes = async () => context.route(/^https?:\/\//, route => {
    const request = route.request(); const target = request.url(); requests.push({ url: target, method: request.method() });
    if (target.startsWith(`${base}/member/`)) {
      const n = Number(target.match(/page=(\d+)/)?.[1] || 1);
      const extras = n === 2 ? `<script>fetch('${base}/ajax/addfavorite.php',{method:'POST'})</script><iframe src="https://collection-fixture.invalid/frame"></iframe><img src="https://collection-fixture.invalid/image" srcset="https://collection-fixture.invalid/retina 2x"><link rel="stylesheet" href="https://collection-fixture.invalid/style"><style>body{background:url(https://collection-fixture.invalid/background)}</style><object data="https://collection-fixture.invalid/object"></object>` : '';
      return route.fulfill({ contentType: 'text/html', body: markup(n, 3, extras) });
    }
    return route.abort();
  });
  try {
    await installRoutes(); await suppressReleaseAnnouncementForTest(context);
    let dash = await dashboard(context); const page = await context.newPage(); await page.goto(url());
    await expect(panel(page)).toBeVisible(); await panel(page).getByRole('button', { name: '连同后续页预览', exact: true }).click();
    await expect(panel(page)).toContainText('待添加 3', { timeout: 15000 });
    expect((await send(dash, { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 })).page.items).toHaveLength(0);
    await page.evaluate(html => document.querySelector('#waterfall')!.insertAdjacentHTML('beforeend', html), card(99));
    await expect(panel(page)).toContainText('本页已加载 2'); await expect(panel(page).locator('li')).toHaveCount(3);
    await panel(page).getByRole('button', { name: '确认添加', exact: true }).click();
    await expect(panel(page)).toContainText('新增 3');
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref(99) })).movie.isFavorite).toBe(false);
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref(1) })).movie.status).toBe('untracked');
    // 12-07：这页的收藏汇总视图随页删除；条数改按同一条 SITE_MOVIE:QUERY_FAVORITES 读，判据一字未改。
    expect((await queryExtensionFavorites(dash)).items).toHaveLength(3);
    // 这条窄屏不溢出量的是原站收藏导入面板所在的站页面，与被删页面无关，原样保留。
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: info.outputPath('pagination-mobile.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const pageRequests = requests.filter(r => r.url.startsWith(`${base}/member/`));
    expect(pageRequests).toEqual([1, 2, 3].map(n => ({ url: url(n), method: 'GET' })));
    expect(requests.filter(r => r.url.includes('collection-fixture.invalid') || r.url.includes('/ajax/addfavorite.php'))).toEqual([]);
    await context.close(); context = await launchExtensionContext(options(profile), { headless: true }); await installRoutes();
    dash = await dashboard(context);
    expect((await queryExtensionFavorites(dash)).items).toHaveLength(3);
    await writeFile(info.outputPath('result.json'), JSON.stringify({ syntheticPages: true, pages: 3, previewWrites: 0, frozenMembers: 3, lateCardImported: false, nativeWrites: 0, detachedResourceRequests: 0, restartFavorites: 3 }));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
test('ten-page batches require a second confirmation and preserve retries and stop on the remaining page', async ({}, info) => {
  test.setTimeout(120000);
  const profile = info.outputPath('profile'); const context = await launchExtensionContext(options(profile), { headless: true });
  const calls: number[] = []; let failLast = true; let holdLast = false; let finish: (() => Promise<void>) | undefined;
  try {
    await context.route(/^https?:\/\//, async route => {
      const target = route.request().url();
      if (!target.startsWith(`${base}/member/`)) return route.abort();
      expect(route.request().method()).toBe('GET');
      const n = Number(target.match(/page=(\d+)/)?.[1] || 1); calls.push(n);
      if (n === 11 && failLast) return route.fulfill({ status: 503, contentType: 'text/html', body: 'Temporary synthetic failure' });
      if (n === 11 && holdLast) { finish = () => route.fulfill({ contentType: 'text/html', body: markup(n, 11) }).catch(() => {}); return; }
      return route.fulfill({ contentType: 'text/html', body: markup(n, 11) });
    });
    await suppressReleaseAnnouncementForTest(context); const dash = await dashboard(context); const page = await context.newPage(); await page.goto(url());
    await panel(page).getByRole('button', { name: '连同后续页预览', exact: true }).click();
    await expect(panel(page)).toContainText('待添加 10', { timeout: 35000 }); expect(calls).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    await expect(panel(page).getByRole('button', { name: '读取下一批预览' })).toBeDisabled();
    await panel(page).getByRole('button', { name: '确认添加', exact: true }).click(); await expect(panel(page)).toContainText('新增 10');
    await panel(page).getByRole('button', { name: '读取下一批预览' }).click(); await expect(panel(page)).toContainText('后续页读取失败', { timeout: 10000 });
    expect((await send(dash, { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 })).page.items).toHaveLength(10);
    failLast = false; holdLast = true;
    await panel(page).getByRole('button', { name: '读取下一批预览' }).click(); await expect.poll(() => !!finish).toBe(true);
    await panel(page).getByRole('button', { name: '停止读取' }).click(); await finish!();
    await expect(panel(page)).toContainText('已停止读取');
    holdLast = false;
    await panel(page).getByRole('button', { name: '重试本批预览' }).click();
    await expect(panel(page).getByRole('button', { name: '读取下一批预览' })).toBeEnabled();
    await panel(page).getByRole('button', { name: '读取下一批预览' }).click();
    await expect(panel(page)).toContainText('待添加 1', { timeout: 10000 });
    expect((await send(dash, { type: 'SITE_MOVIE:GET', ref: ref(11) })).movie.isFavorite).toBe(false);
    await panel(page).getByRole('button', { name: '确认添加', exact: true }).click(); await expect(panel(page)).toContainText('新增 1');
    expect((await send(dash, { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 })).page.items).toHaveLength(11);
    expect(calls).toEqual([...Array.from({ length: 10 }, (_, i) => i + 1), 11, 11, 11]);
    await writeFile(info.outputPath('result.json'), JSON.stringify({ syntheticPages: true, firstBatch: 10, finalFavorites: 11, lastPageAttempts: 3, failedReadPreserved: true, cancelledReadRejected: true, explicitSecondConfirmation: true, nativeWrites: 0 }));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
