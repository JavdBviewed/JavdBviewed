/**
 * @file contentFilterScrollPaging.spec.ts
 * @description 内容过滤 × 自动滚动翻页真浏览器回归（推荐区在前 + 分页主列表）：
 *              页面先有推荐区 .movie-list（#weekly-list），再是分页主列表（#main-list）与 .pagination；
 *              开启 enableScrollPaging 后滚到底触发 fetch 下一页 → appendFetchedMovieItems 把新卡追加到
 *              分页主列表。旧日期卡片必须被日期规则隐藏、新日期卡片保留；若内容过滤观察器仍绑到推荐区，
 *              追加卡永远进不了增量队列，本用例超时失败。
 *
 * 运行：
 *   JAVDB_E2E_ALLOW_DIRTY_DIST=1 xvfb-run -a pnpm exec playwright test \
 *     --config playwright.extension.config.ts tests/extension-e2e/contentFilterScrollPaging.spec.ts
 *
 * @module tests/extension-e2e
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';
import {
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const SITE_ORIGIN = 'https://javdb.com';
const DATE_CUTOFF = '2025-03-08';

type CardSpec = { code: string; date: string };

function makeDateHideRule(): Record<string, unknown> {
  return {
    id: 'e2e-scroll-date-before',
    name: '一年内的作品',
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['release-date'],
    releaseDateRange: { enabled: true, comparison: 'before', exactDate: DATE_CUTOFF },
  };
}

function makeFixtureSettings(): Record<string, unknown> {
  return {
    userExperience: { enableContentFilter: true, enableListEnhancement: true },
    display: { hideViewed: false, hideBrowsed: false, hideWant: false, hideVR: false },
    listEnhancement: {
      enabled: true,
      enableActorPenetration: false,
      enableCategoryFilter: false,
      enableScrollPaging: true,
      showStatusBadge: false,
      enableStatusQuickAction: false,
      enableListFavoriteQuickAction: false,
      enableVideoPreview: false,
      resourceTags: false,
      enableClickEnhancement: false,
    },
    contentFilter: { enabled: true, showFilteredCount: true, keywordRules: [makeDateHideRule()] },
    telemetry: { enabled: false },
    cloudSync: { enabled: false, autoSync: false },
  };
}

const PAGE1_CARDS: CardSpec[] = [
  { code: 'P1-OLD1', date: '2024-01-15' },
  { code: 'P1-NEW1', date: '2026-06-01' },
  { code: 'P1-NEW2', date: '2026-08-01' },
];
const PAGE2_CARDS: CardSpec[] = [
  { code: 'P2-OLD1', date: '2024-02-02' },
  { code: 'P2-OLD2', date: '2024-11-11' },
  { code: 'P2-NEW1', date: '2026-12-01' },
];
const REC_CARD: CardSpec = { code: 'REC-NEW', date: '2026-03-03' };

function renderCard(card: CardSpec): string {
  const title = `${card.code} 示例作品`;
  return `<div class="item" data-code="${card.code}">
    <a href="/v/${card.code}" title="${title}" class="box">
      <div class="cover"></div>
      <div class="video-title"><strong>${card.code}</strong> 示例作品</div>
      <div class="meta">${card.date}</div>
    </a>
  </div>`;
}

function renderShell(body: string, pageNo: string): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head><meta charset="utf-8"><style>.item{min-height:240px;display:block}.movie-list{display:block}</style></head>
<body>
  <nav class="navbar"><div class="navbar-brand"><a class="navbar-item" href="https://javdb.com"><span>JavDB</span></a></div></nav>
  <main class="container">
    <h1 id="page-heading">列表第 ${pageNo} 页</h1>
    ${body}
  </main>
</body>
</html>`;
}

function renderPage1(): string {
  const body = `
    <section id="weekly">
      <div class="movie-list" id="weekly-list">${renderCard(REC_CARD)}</div>
    </section>
    <div class="movie-list" id="main-list">
      ${PAGE1_CARDS.map(renderCard).join('\n')}
    </div>
    <nav class="pagination">
      <ul class="pagination-list">
        <li><a class="pagination-link is-current" href="/?page=1">1</a></li>
        <li><a class="pagination-link" href="/?page=2">2</a></li>
      </ul>
    </nav>
  `;
  return renderShell(body, '1');
}

function renderPage2(): string {
  const body = `
    <div class="movie-list" id="fetched-list">
      ${PAGE2_CARDS.map(renderCard).join('\n')}
    </div>
  `;
  return renderShell(body, '2');
}

async function waitForProcessed(page: Page, code: string): Promise<void> {
  await expect(page.locator(`.item[data-code="${code}"]`)).toHaveAttribute('data-filter-processed', 'true', { timeout: 25_000 });
}

test.describe('内容过滤 × 自动滚动翻页（推荐区在前）', () => {
  test('滚动翻页追加到分页主列表的旧日期卡片也必须被隐藏', async ({}, testInfo: TestInfo) => {
    test.setTimeout(180_000);
    const profile = testInfo.outputPath('profile');
    const options = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(profile),
    }, process.cwd());
    const context = await launchExtensionContext(options, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS === '1',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      contextOptions: { viewport: { width: 1280, height: 800 } },
    });

    try {
      await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, { settings: makeFixtureSettings() });

      const page = await context.newPage();
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          await route.continue();
          return;
        }
        if (url.origin !== SITE_ORIGIN) {
          await route.abort();
          return;
        }
        if (url.pathname.startsWith('/v/')) {
          await route.fulfill({ status: 404, contentType: 'text/plain', body: 'detail route not used' });
          return;
        }
        const pageNo = url.searchParams.get('page') || '1';
        const body = pageNo === '2' ? renderPage2() : renderPage1();
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
      });

      await page.goto(`${SITE_ORIGIN}/?page=1`, { waitUntil: 'domcontentloaded' });
      // 首次全量扫描：首屏旧卡被隐藏，新卡保留（证明过滤规则已生效）
      await expect(page.locator('#main-list .item[data-code="P1-OLD1"]')).toHaveClass(/content-filter-hidden/, { timeout: 40_000 });
      await waitForProcessed(page, 'P1-NEW1');
      await expect(page.locator('#main-list .item[data-code="P1-NEW1"]')).not.toHaveClass(/content-filter-hidden/);

      // 滚到底触发自动翻页：fetch ?page=2 → 追加到分页主列表（应是 #main-list，不是推荐区）
      await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        window.dispatchEvent(new Event('scroll'));
      });
      // 追加后旧日期卡会被内容过滤立即隐藏：只断言已挂到主列表，不要求可见
      await expect(page.locator('#main-list .item[data-code="P2-OLD1"]')).toBeAttached({ timeout: 25_000 });
      expect(await page.locator('#weekly-list .item[data-code="P2-OLD1"]').count()).toBe(0);

      // 追加到主列表的旧日期卡必须同样被内容过滤隐藏并打已检标；新日期卡保留
      await expect(page.locator('#main-list .item[data-code="P2-OLD1"]')).toHaveClass(/content-filter-hidden/, { timeout: 25_000 });
      await expect(page.locator('#main-list .item[data-code="P2-OLD2"]')).toHaveClass(/content-filter-hidden/, { timeout: 25_000 });
      await waitForProcessed(page, 'P2-OLD1');
      await waitForProcessed(page, 'P2-OLD2');
      await waitForProcessed(page, 'P2-NEW1');
      await expect(page.locator('#main-list .item[data-code="P2-NEW1"]')).not.toHaveClass(/content-filter-hidden/);
      // 增量扫描隐藏新卡后，右下角过滤统计 toast 也要弹出（首屏隐藏1，追加后累计隐藏3）
      await expect(page.locator('#javdb-ext-toast-container')).toContainText('过滤: 隐藏3', { timeout: 25_000 });

      // 追加后过一段异步重算窗口再确认旧卡没有被列表隐藏重算显示回来
      await page.waitForTimeout(1500);
      expect(await page.locator('#main-list .item[data-code="P2-OLD1"]').evaluate((el) => getComputedStyle(el).display)).toBe('none');
      expect(await page.locator('#main-list .item[data-code="P2-OLD2"]').evaluate((el) => getComputedStyle(el).display)).toBe('none');
      expect(await page.locator('#main-list .item[data-code="P2-NEW1"]').evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
      await page.screenshot({ path: '/tmp/content-filter-scroll-paging.png', fullPage: true });
    } finally {
      await context.close();
    }
  });
});
