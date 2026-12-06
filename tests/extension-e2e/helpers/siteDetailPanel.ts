/**
 * @file siteDetailPanel.ts
 * @description 真浏览器用例的「原站详情页面板」宿主：合成原站页面 + 页内拓展状态面板
 * @module tests/extension-e2e/helpers
 *
 * 立约原因（12-07 删除「来源资料」页第二阶段）：人工关联/解除关联、组状态、拓展收藏、
 * 本地清单这几段动作原先有两处入口 —— 「来源资料」页详情里的操作区，和原站详情页里的面板。
 * 前者随页删除后，用例改按后者点同一批按钮、验同一批消息，判据一字不改。
 *
 * 站点页面是合成的（本地 route 直接回 HTML），不访问真站；面板由内容脚本按已注册的
 * javbus 适配器注入，所以页面结构照 `siteMovieFavorites.spec.ts` 那份合成详情取。
 *
 * 顺手关掉「访问录入番号库」：javbus 适配器声明 `autoRecordViewedOnDetail: true`
 * 且该开关出厂为开，进详情页会给这条来源补写"已浏览"，把用例原本要观察的状态盖掉。
 */
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { extensionPageUrl, readExtensionId, seedExtensionStorage } from '../../../scripts/extensionHarness';

export const JAVBUS_ORIGIN = 'https://www.javbus.com';

const listHtml = '<html><body><div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-frame"></div><div class="photo-info"><span>ABC-001 Synthetic title</span><date>ABC-001</date><date>2026-01-01</date></div></a></div></div></body></html>';
const detailHtml = (externalId: string, title: string) => `<html><body><div class="container"><h3>${externalId} ${title}</h3><div class="movie"><div class="info"><p><span class="header">ID:</span><span>${externalId}</span></p></div></div></div></body></html>`;

/** 只服务本站的 / 与给定 id 的详情页，其它外链一律掐断。 */
export async function routeSyntheticJavbus(context: BrowserContext, ids: readonly string[]): Promise<void> {
  // 只挂本站这一条：用例里"其它外链一律掐断"的规则由调用方自己先装好，后注册的赢，不互相覆盖。
  await context.route(`${JAVBUS_ORIGIN}/**`, route => {
    const url = new URL(route.request().url());
    const id = decodeURIComponent(url.pathname.replace(/^\//, ''));
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: listHtml });
    if (!ids.includes(id)) return route.abort();
    return route.fulfill({ contentType: 'text/html', body: detailHtml(id, 'Synthetic title') });
  });
}

/** 关掉「访问录入番号库」：javbus 声明进详情即录入，会把用例要观察的状态盖掉。 */
export async function prepareSitePanelHost(context: BrowserContext, extra: Record<string, unknown> = {}): Promise<void> {
  await seedExtensionStorage(context, { settings: { userExperience: { enableVisitRecordingDetail: false, ...extra } } });
}

/** 打开合成原站详情页，等到页内拓展状态面板出现。 */
export async function openSiteDetail(context: BrowserContext, externalId: string, title = 'Synthetic title'): Promise<Page> {
  const page = await context.newPage();
  void title;
  await page.goto(`${JAVBUS_ORIGIN}/${externalId}`, { waitUntil: 'domcontentloaded' });
  const panel = page.locator('[data-site-movie-status]');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  return page;
}

/** 原站详情页面板里的动作区（状态按钮、收藏、解除关联、清单选择都在其中）。 */
export function sitePanel(page: Page) { return page.locator('[data-site-movie-status]'); }
export function siteListPicker(page: Page) { return page.locator('[data-site-movie-lists]'); }
export function siteStatusButton(page: Page, status: string) { return page.locator(`[data-site-movie-status] [data-status="${status}"]`); }
export async function extensionDashboardPage(context: BrowserContext, hash: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}${hash}`);
  return page;
}
