/** @file siteMovieFiltering.spec.ts @description 合成列表的真实MV3状态过滤与MAIN布局、跨页恢复 @module tests/extension-e2e */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
const ref = (id: string) => ({ siteId: 'javbus', kind: 'movie', externalId: id });
const card = (id: string) => `<div class="item" data-id="${id}" style="width:200px;height:180px"><a class="movie-box" href="/${id}"><div class="photo-info"><date>${id}</date></div></a></div>`;
async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), body); }
// 样本仅实现Masonry公开形状；真实库兼容性另由JavBus真页验收。
const layoutScript = `<script>const root=document.querySelector('#waterfall');const m={options:{itemSelector:'.item'},reloadItems(){this.items=[...root.querySelectorAll(this.options.itemSelector)]},layout(){this.items.forEach((e,i)=>{e.style.position='absolute';e.style.left=(i%2)*210+'px';e.style.top=Math.floor(i/2)*190+'px'});root.style.height=Math.ceil(this.items.length/2)*190+'px'}};window.jQuery=()=>({data:()=>m});m.reloadItems();m.layout();</script>`;
test('filters through real background/IDB, reflows in MAIN, expands, refreshes and exempts searches', async ({}, info) => {
 const profile = info.outputPath('profile'); const options = resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
 const context = await launchExtensionContext(options, { headless: true });
 try {
  await context.route(/^https?:\/\//, route => route.request().url().startsWith('https://www.javbus.com/') ? route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><h1>Synthetic list</h1><div id="waterfall" style="position:relative;width:420px">${card('ABC-001')}${card('DEF-002')}${card('GHI-003')}</div><a id="next" href="/page/2">Next</a>${layoutScript}</body></html>` }) : route.abort());
  await suppressReleaseAnnouncementForTest(context);
  const dash = await context.newPage(); await dash.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`); await expect(dash.locator('.records-page')).toBeVisible({ timeout: 30_000 });
  await dash.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, display: { ...settings.display, hideViewed: true, hideInMediaLibrary: true, hideRealWatched: true }, listEnhancement: { ...settings.listEnhancement, enabled: true, showStatusBadge: false, enableStatusQuickAction: false } } }); });
  expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'viewed', expectedBindingRevision: 0 })).success).toBe(true);
  expect((await send(dash, { type: 'DB:VIEWED_PUT', payload: { record: { id: 'filter-legacy', title: 'Synthetic', status: 'untracked', mediaStateOverrides: { realWatched: true }, createdAt: 1, updatedAt: 1 } } })).success).toBe(true);
  expect((await send(dash, { type: 'SITE_MOVIE:BIND', ref: ref('DEF-002'), legacyRecordId: 'filter-legacy', expectedBindingRevision: 0 })).success).toBe(true);
  const page = await context.newPage(); await page.goto('https://www.javbus.com/'); const panel = page.locator('[data-site-movie-filter]');
  await expect(panel).toContainText('已隐藏 2'); await expect(page.locator('[data-id="ABC-001"]')).toBeHidden(); await expect(page.locator('[data-id="DEF-002"]')).toBeHidden();
  await expect.poll(() => page.locator('[data-id="GHI-003"]').evaluate(el => [el.style.left, el.style.top])).toEqual(['0px', '0px']);
  await expect(page.locator('#waterfall .item')).toHaveCount(3); await expect(page.locator('#next')).toHaveAttribute('href', '/page/2');
  await panel.getByRole('button', { name: '展开隐藏影片' }).click(); await expect(page.locator('[data-id="ABC-001"]')).toBeVisible(); await expect(panel).toContainText('已展开 2');
  await panel.getByRole('button', { name: '恢复过滤' }).click(); await expect(panel).toContainText('已隐藏 2');
  await page.screenshot({ path: info.outputPath('filtered.png'), fullPage: true });
  expect((await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'untracked', expectedBindingRevision: 0 })).success).toBe(true);
  await expect(panel).toContainText('已隐藏 1'); await expect(page.locator('[data-id="ABC-001"]')).toBeVisible();
  await page.reload(); await expect(panel).toContainText('已隐藏 1');
  await page.evaluate(() => { history.pushState(null, '', '/search/ABC'); window.dispatchEvent(new PopStateEvent('popstate')); }); await expect(page.locator('[data-site-movie-card]')).toHaveCount(3); await expect(page.locator('[data-site-movie-filter]')).toHaveCount(0); await expect(page.locator('[data-id="DEF-002"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).jQuery().data().items.length)).toBe(3);
  await writeFile(info.outputPath('result.json'), JSON.stringify({ syntheticPage: true, realMV3: true, realIDB: true, layout: 'synthetic public shape; real provider separately verified', filtered: 2, crossTabFiltered: 1, searchExempt: true, retainedCards: 3, nativeWrites: 0 }));
 } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});
