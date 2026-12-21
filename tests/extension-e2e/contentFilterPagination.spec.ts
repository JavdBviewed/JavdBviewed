/**
 * @file contentFilterPagination.spec.ts
 * @description 内容过滤「发行日期隐藏规则」真浏览器（Playwright + 隔离 profile + MV3 扩展产物）回归：
 *   1) 首次加载：旧日期卡片被隐藏，边界/较新/缺日期卡片保留，扫描日志给出卡片数与缺日期读数；
 *   2) 翻页（Turbo/SPA 式替换 .movie-list 容器，不刷新文档）：新容器卡片全量重扫；
 *   3) 容器替换后动态追加卡片：继续走增量扫描（只处理新节点）；
 *   4) 整页刷新：重新初始化后同样生效；
 *   5) 演员穿透保持关闭：全程记录 /v/ 请求，不把详情请求/错误当作过滤证据。
 *
 * 夹具站点只在本机通过 page.route 提供（https://javdb.com/ 域名在扩展站点名册内），
 * 不读取、不写入用户真实 Chrome profile；settings 只种入本次测试的隔离 profile。
 *
 * 运行（必须走真实窗口，不能无头）：
 *   JAVDB_E2E_ALLOW_STALE_DIST=1 xvfb-run -a pnpm exec playwright test \
 *     --config playwright.extension.config.ts tests/extension-e2e/contentFilterPagination.spec.ts
 *
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';
import { enableContentVerboseLogging } from './helpers/contentVerbose';

const SITE_ORIGIN = 'https://javdb.com';
const DATE_CUTOFF = '2025-03-08';
const DATE_RULE_NAME = '一年内的作品';

type CardSpec = { code: string; date?: string; note: string };

/** 与用户保存的规则等价：发行日期字段、早于 2025-03-08 → 隐藏。 */
function makeDateHideRule(): Record<string, unknown> {
  return {
    id: 'e2e-date-before',
    name: DATE_RULE_NAME,
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['release-date'],
    releaseDateRange: {
      enabled: true,
      comparison: 'before',
      exactDate: DATE_CUTOFF,
    },
  };
}

function makeFixtureSettings(): Record<string, unknown> {
  return {
    userExperience: {
      enableContentFilter: true,
      enableListEnhancement: true,
    },
    display: {
      hideViewed: false,
      hideBrowsed: false,
      hideWant: false,
      hideVR: false,
    },
    // 演员穿透显式关闭（默认即关；写死避免默认值变化把 /v/ 请求带进来）。
    listEnhancement: {
      enabled: true,
      enableActorPenetration: false,
      enableCategoryFilter: false,
      enableScrollPaging: false,
      showStatusBadge: false,
      enableStatusQuickAction: false,
      enableListFavoriteQuickAction: false,
      enableVideoPreview: false,
      resourceTags: false,
      enableClickEnhancement: false,
    },
    contentFilter: {
      enabled: true,
      showFilteredCount: false,
      keywordRules: [makeDateHideRule()],
    },
    telemetry: { enabled: false },
    cloudSync: { enabled: false, autoSync: false },
  };
}

const PAGES: Record<string, CardSpec[]> = {
  '1': [
    { code: 'P1-OLD1', date: '2024-01-15', note: '早于截止日' },
    { code: 'P1-OLD2', date: '2023-12-31', note: '早于截止日' },
    { code: 'P1-EDGE', date: '2025-03-08', note: '恰好等于截止日（不早于，应保留）' },
    { code: 'P1-NEW1', date: '2025-06-01', note: '晚于截止日' },
    { code: 'P1-NEW2', date: '2026-08-01', note: '晚于截止日' },
    { code: 'P1-NODATE', note: '卡片无发行日期（缺失）' },
  ],
  '2': [
    { code: 'P2-OLD1', date: '2024-03-01', note: '早于截止日' },
    { code: 'P2-OLD2', date: '2024-11-11', note: '早于截止日' },
    { code: 'P2-OLD3', date: '2025-01-01', note: '早于截止日' },
    { code: 'P2-KEEP1', date: '2025-04-01', note: '晚于截止日' },
    { code: 'P2-KEEP2', date: '2026-12-01', note: '晚于截止日' },
    { code: 'P2-NODATE', note: '卡片无发行日期（缺失）' },
  ],
};

const DYNAMIC_OLD: CardSpec = { code: 'DYN-OLD', date: '2024-06-01', note: '动态追加·早于截止日' };
const DYNAMIC_NEW: CardSpec = { code: 'DYN-NEW', date: '2026-01-01', note: '动态追加·晚于截止日' };

function shouldHideByRule(card: CardSpec): boolean {
  return Boolean(card.date && card.date < DATE_CUTOFF);
}

function renderCard(card: CardSpec): string {
  const dateMarkup = card.date
    ? `<div class="meta">${card.date}</div>`
    : '<div class="meta">未知日期</div>';
  const title = `${card.code} ${card.note} 示例作品`;
  return `<div class="item" data-code="${card.code}">
    <a href="/v/${card.code}" title="${title}">
      <div class="cover"></div>
      <div class="video-title"><strong>${card.code}</strong> ${card.note} 示例作品</div>
      <div class="score"><span class="value">4.5分, 由10人評價</span></div>
      ${dateMarkup}
      <div class="tags has-addons"></div>
    </a>
  </div>`;
}

function renderPage(pageNo: string): string {
  const cards = PAGES[pageNo] ?? [];
  const next = pageNo === '1' ? '2' : '1';
  return `<!doctype html>
<html lang="zh-Hant">
<head><meta charset="utf-8"><title>JavDB 内容过滤 E2E 第 ${pageNo} 页</title></head>
<body>
  <nav class="navbar"><div class="navbar-brand"><a class="navbar-item" href="https://javdb.com"><span>JavDB</span></a></div></nav>
  <main class="container">
    <h1 id="page-heading">列表第 ${pageNo} 页</h1>
    <div class="movie-list" data-page="${pageNo}">
      ${cards.map(renderCard).join('\n')}
    </div>
    <a id="next-page" href="/?page=${next}">下一页</a>
  </main>
</body>
</html>`;
}

type ConsoleRecord = { ts: number; type: string; text: string };
type RequestRecord = { url: string; method: string; resourceType: string };

async function snapshotCards(page: Page): Promise<Array<{
  code: string;
  date: string;
  hidden: boolean;
  processed: boolean;
  display: string;
}>> {
  return page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.movie-list .item')).map((el) => ({
    code: el.getAttribute('data-code') || '',
    date: el.querySelector('.meta')?.textContent?.trim() || '',
    hidden: el.classList.contains('content-filter-hidden') && el.style.display === 'none',
    processed: el.hasAttribute('data-filter-processed'),
    display: el.style.display,
  })));
}

function logsSince(logs: ConsoleRecord[], mark: number): string[] {
  return logs.slice(mark).map((entry) => entry.text);
}

async function waitForScanLog(
  logs: ConsoleRecord[],
  mark: number,
  predicate: (text: string) => boolean,
  timeoutMs = 30_000,
): Promise<string> {
  let matched = '';
  await expect.poll(() => {
    matched = logsSince(logs, mark).find(predicate) ?? '';
    return matched;
  }, { timeout: timeoutMs }).not.toBe('');
  return matched;
}

async function appendCard(page: Page, card: CardSpec): Promise<void> {
  await page.evaluate((html) => {
    const list = document.querySelector('.movie-list');
    if (!list) throw new Error('movie-list not found');
    const holder = document.createElement('div');
    holder.innerHTML = html;
    list.appendChild(holder.firstElementChild as Element);
  }, renderCard(card));
}

test.describe('内容过滤发行日期规则 · 翻页/容器替换/增量追加（真实浏览器）', () => {
  test('date-hide rule applies on first load, list replacement, incremental append and reload', async ({}, testInfo) => {
    test.setTimeout(180_000);
    // 截图与 evidence.json 固定落在 /tmp，便于人工复核；可用环境变量改目录。
    const outDir = process.env.JAVDB_CF_E2E_ARTIFACTS
      ?? '/tmp/content-filter-pagination-e2e';
    await mkdir(outDir, { recursive: true });
    const profile = testInfo.outputPath('profile');
    const options = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(profile),
    }, process.cwd());

    const context = await launchExtensionContext(options, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS === '1',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      contextOptions: { viewport: { width: 1280, height: 900 } },
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const seededSettings = makeFixtureSettings();
      await seedExtensionStorage(context, { settings: seededSettings });

      // 隔离 profile 下确认演员穿透开关确实为关闭状态。
      const worker = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
      const seededActorPenetration = await worker?.evaluate(async () => {
        const stored = await chrome.storage.local.get('settings');
        return (stored.settings as any)?.listEnhancement?.enableActorPenetration ?? null;
      });
      expect(seededActorPenetration).toBe(false);

      const page = await context.newPage();
      const consoleLogs: ConsoleRecord[] = [];
      const javdbRequests: RequestRecord[] = [];
      const vDetailRequests: RequestRecord[] = [];

      page.on('console', (message) => {
        const text = message.text();
        if (process.env.JAVDB_CF_E2E_DEBUG === '1') {
          console.log(`[page-console][${message.type()}] ${text.slice(0, 400)}`);
        }
        if (text.includes('[JavDB Ext]') || text.includes('[ContentFilter]')) {
          consoleLogs.push({ ts: Date.now(), type: message.type(), text });
        }
      });
      page.on('request', (request) => {
        if (!request.url().startsWith(SITE_ORIGIN)) return;
        const record: RequestRecord = {
          url: request.url(),
          method: request.method(),
          resourceType: request.resourceType(),
        };
        javdbRequests.push(record);
        if (new URL(request.url()).pathname.startsWith('/v/')) {
          vDetailRequests.push(record);
        }
      });

      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        // chrome-extension:// 等非 HTTP(S) 请求必须放行，否则内容脚本懒加载 chunk 会被拦掉。
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          await route.continue();
          return;
        }
        if (url.origin !== SITE_ORIGIN) {
          await route.abort();
          return;
        }
        if (url.pathname.startsWith('/v/')) {
          // 演员穿透/详情请求绝不当作内容过滤证据；直接拒绝并留档。
          await route.fulfill({ status: 404, contentType: 'text/plain', body: 'e2e: detail route not used by content filter' });
          return;
        }
        const pageNo = url.searchParams.get('page') || '1';
        const body = renderPage(pageNo === '2' ? '2' : '1');
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
      });

      // 必须在首次导航前在内容脚本 isolated world 内打开逐条日志开关。
      const verboseHandle = await enableContentVerboseLogging(page, context);
      const stages: Array<Record<string, unknown>> = [];

      // ---------- 1) 首次加载 ----------
      const firstMark = consoleLogs.length;
      await page.goto(`${SITE_ORIGIN}/?page=1`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.movie-list .item.content-filter-hidden')).toHaveCount(2, { timeout: 40_000 });
      await expect(page.locator('.movie-list .item[data-filter-processed="true"]')).toHaveCount(6, { timeout: 15_000 });
      const firstScanFound = await waitForScanLog(consoleLogs, firstMark, (text) =>
        text.includes('[ContentFilter] found 6 items total'), 20_000);
      const firstDump = await waitForScanLog(consoleLogs, firstMark, (text) =>
        text.includes('[ContentFilter] applyFilters DONE — hidden:2'), 20_000);
      const firstMissing = await waitForScanLog(consoleLogs, firstMark, (text) =>
        text.includes('[ContentFilter] date rules: active=1 missing=1/6'), 20_000);
      const firstCards = await snapshotCards(page);
      const firstLogs = logsSince(consoleLogs, firstMark).filter((text) =>
        text.includes('[ContentFilter]'));
      expect(firstCards.filter((card) => card.hidden).map((card) => card.code)).toEqual(['P1-OLD1', 'P1-OLD2']);
      for (const card of firstCards) {
        expect(card.processed, `${card.code} 应被标记已扫描`).toBe(true);
        expect(card.hidden, `${card.code} 隐藏状态应符合早于截止日规则`).toBe(shouldHideByRule(PAGES['1'].find((s) => s.code === card.code)!));
      }
      const firstMissingCodes = firstCards.filter((card) => card.date === '未知日期').map((card) => card.code);
      expect(firstMissingCodes).toEqual(['P1-NODATE']);
      const firstKept = firstCards.filter((card) => !card.hidden).map((card) => card.code);
      expect(firstKept).toEqual(['P1-EDGE', 'P1-NEW1', 'P1-NEW2', 'P1-NODATE']);
      await page.screenshot({ path: path.join(outDir, '01-first-load.png'), fullPage: true });
      stages.push({
        stage: 'first-load',
        page: 1,
        url: page.url(),
        cardCount: firstCards.length,
        hiddenCount: 2,
        keptCount: firstKept.length,
        missingDateCount: 1,
        missingDateCodes: firstMissingCodes,
        keptCodes: firstKept,
        cards: firstCards,
        scanLogs: { firstScanFound, firstDump, firstMissing, all: firstLogs },
      });

      // ---------- 2) 动态追加（容器替换前，验证增量链路） ----------
      const appendMark = consoleLogs.length;
      await appendCard(page, DYNAMIC_OLD);
      await appendCard(page, DYNAMIC_NEW);
      await expect(page.locator(`.movie-list .item[data-code="${DYNAMIC_OLD.code}"]`)).toHaveClass(/content-filter-hidden/, { timeout: 15_000 });
      await expect(page.locator(`.movie-list .item[data-code="${DYNAMIC_NEW.code}"]`)).toHaveAttribute('data-filter-processed', 'true', { timeout: 15_000 });
      const appendScanFound = await waitForScanLog(consoleLogs, appendMark, (text) =>
        text.includes('[ContentFilter] scan round START full=false') && text.includes('queued=2'), 15_000);
      const appendDump = await waitForScanLog(consoleLogs, appendMark, (text) =>
        text.includes('[ContentFilter] applyFilters DONE — hidden:1'), 15_000);
      const appendMissing = await waitForScanLog(consoleLogs, appendMark, (text) =>
        text.includes('[ContentFilter] date rules: active=1 missing=0/2'), 15_000);
      const appendCards = await snapshotCards(page);
      const appendOld = appendCards.find((card) => card.code === DYNAMIC_OLD.code)!;
      const appendNew = appendCards.find((card) => card.code === DYNAMIC_NEW.code)!;
      expect(appendOld.hidden).toBe(true);
      expect(appendNew.hidden).toBe(false);
      expect(appendNew.processed).toBe(true);
      stages.push({
        stage: 'dynamic-append-before-replace',
        page: 1,
        url: page.url(),
        cardCount: appendCards.length,
        appended: [appendOld, appendNew],
        scanLogs: {
          appendScanFound,
          appendDump,
          appendMissing,
          all: logsSince(consoleLogs, appendMark).filter((text) => text.includes('[ContentFilter]')),
        },
      });

      // ---------- 3) 翻页：SPA 式拉取第 2 页并整体替换 .movie-list 容器（不刷新文档） ----------
      const replaceMark = consoleLogs.length;
      const beforeReplaceCards = await snapshotCards(page);
      expect(beforeReplaceCards).toHaveLength(8);
      await page.evaluate(async () => {
        const response = await fetch('/?page=2', { headers: { 'X-E2E-SPA-Pagination': '1' } });
        if (!response.ok) throw new Error(`fixture page 2 fetch failed: ${response.status}`);
        const html = await response.text();
        const parsed = new DOMParser().parseFromString(html, 'text/html');
        const nextList = parsed.querySelector('.movie-list');
        const currentList = document.querySelector('.movie-list');
        if (!nextList || !currentList) throw new Error('movie-list missing during pagination swap');
        currentList.replaceWith(document.importNode(nextList, true));
        const nextHeading = parsed.querySelector('#page-heading')?.textContent ?? '';
        const heading = document.querySelector('#page-heading');
        if (heading) heading.textContent = nextHeading;
        const nextHref = parsed.querySelector('#next-page')?.getAttribute('href') ?? '';
        const nextLink = document.querySelector('#next-page');
        if (nextLink) nextLink.setAttribute('href', nextHref);
        history.pushState({ page: 2 }, '', '/?page=2');
      });
      await expect(page.locator('.movie-list[data-page="2"]')).toBeVisible();
      await expect(page.locator('.movie-list .item.content-filter-hidden')).toHaveCount(3, { timeout: 20_000 });
      await expect(page.locator('.movie-list .item[data-filter-processed="true"]')).toHaveCount(6, { timeout: 15_000 });
      const replaceScanStart = await waitForScanLog(consoleLogs, replaceMark, (text) =>
        text.includes('[ContentFilter] scan round START full=true reset=true'), 20_000);
      const replaceFound = await waitForScanLog(consoleLogs, replaceMark, (text) =>
        text.includes('[ContentFilter] found 6 items total'), 20_000);
      const replaceDump = await waitForScanLog(consoleLogs, replaceMark, (text) =>
        text.includes('[ContentFilter] applyFilters DONE — hidden:3'), 20_000);
      const replaceMissing = await waitForScanLog(consoleLogs, replaceMark, (text) =>
        text.includes('[ContentFilter] date rules: active=1 missing=1/6'), 20_000);
      const replaceCards = await snapshotCards(page);
      expect(replaceCards.filter((card) => card.hidden).map((card) => card.code)).toEqual(['P2-OLD1', 'P2-OLD2', 'P2-OLD3']);
      expect(replaceCards.filter((card) => !card.hidden).map((card) => card.code)).toEqual(['P2-KEEP1', 'P2-KEEP2', 'P2-NODATE']);
      for (const card of replaceCards) {
        expect(card.processed, `${card.code} 应被重扫`).toBe(true);
        expect(card.hidden, `${card.code} 隐藏状态应符合早于截止日规则`)
          .toBe(shouldHideByRule(PAGES['2'].find((s) => s.code === card.code)!));
      }
      await page.screenshot({ path: path.join(outDir, '02-pagination-container-replaced.png'), fullPage: true });
      stages.push({
        stage: 'pagination-container-replaced',
        page: 2,
        url: page.url(),
        cardCount: replaceCards.length,
        hiddenCount: 3,
        keptCount: 3,
        missingDateCount: 1,
        missingDateCodes: replaceCards.filter((card) => card.date === '未知日期').map((card) => card.code),
        keptCodes: replaceCards.filter((card) => !card.hidden).map((card) => card.code),
        cards: replaceCards,
        scanLogs: {
          replaceScanStart,
          replaceFound,
          replaceDump,
          replaceMissing,
          all: logsSince(consoleLogs, replaceMark).filter((text) => text.includes('[ContentFilter]')),
        },
      });

      // ---------- 4) 容器替换后的动态追加：新列表观察器必须仍能增量过滤 ----------
      const afterReplaceAppendMark = consoleLogs.length;
      await appendCard(page, DYNAMIC_OLD);
      await appendCard(page, DYNAMIC_NEW);
      await expect(page.locator(`.movie-list .item[data-code="${DYNAMIC_OLD.code}"]`)).toHaveClass(/content-filter-hidden/, { timeout: 15_000 });
      await expect(page.locator(`.movie-list .item[data-code="${DYNAMIC_NEW.code}"]`)).toHaveAttribute('data-filter-processed', 'true', { timeout: 15_000 });
      const afterReplaceScanFound = await waitForScanLog(consoleLogs, afterReplaceAppendMark, (text) =>
        text.includes('[ContentFilter] scan round START full=false') && text.includes('queued=2'), 15_000);
      const afterReplaceDump = await waitForScanLog(consoleLogs, afterReplaceAppendMark, (text) =>
        text.includes('[ContentFilter] applyFilters DONE — hidden:1'), 15_000);
      const afterReplaceCards = await snapshotCards(page);
      await page.screenshot({ path: path.join(outDir, '04-dynamic-append-after-replace.png'), fullPage: true });
      stages.push({
        stage: 'dynamic-append-after-replace',
        page: 2,
        url: page.url(),
        cardCount: afterReplaceCards.length,
        appended: afterReplaceCards.filter((card) => card.code === DYNAMIC_OLD.code || card.code === DYNAMIC_NEW.code),
        scanLogs: {
          afterReplaceScanFound,
          afterReplaceDump,
          all: logsSince(consoleLogs, afterReplaceAppendMark).filter((text) => text.includes('[ContentFilter] ')),
        },
      });

      // ---------- 5) 整页刷新：重新加载第 2 页，验证首扫再次生效 ----------
      const reloadMark = consoleLogs.length;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('.movie-list[data-page="2"]')).toBeVisible();
      await expect(page.locator('.movie-list .item.content-filter-hidden')).toHaveCount(3, { timeout: 40_000 });
      await expect(page.locator('.movie-list .item[data-filter-processed="true"]')).toHaveCount(6, { timeout: 15_000 });
      const reloadFound = await waitForScanLog(consoleLogs, reloadMark, (text) =>
        text.includes('[ContentFilter] found 6 items total'), 20_000);
      const reloadDump = await waitForScanLog(consoleLogs, reloadMark, (text) =>
        text.includes('[ContentFilter] applyFilters DONE — hidden:3'), 20_000);
      const reloadMissing = await waitForScanLog(consoleLogs, reloadMark, (text) =>
        text.includes('[ContentFilter] date rules: active=1 missing=1/6'), 20_000);
      const reloadCards = await snapshotCards(page);
      expect(reloadCards.filter((card) => card.hidden).map((card) => card.code)).toEqual(['P2-OLD1', 'P2-OLD2', 'P2-OLD3']);
      await page.screenshot({ path: path.join(outDir, '03-after-reload.png'), fullPage: true });
      stages.push({
        stage: 'reload-page-2',
        page: 2,
        url: page.url(),
        cardCount: reloadCards.length,
        hiddenCount: 3,
        keptCount: 3,
        missingDateCount: 1,
        cards: reloadCards,
        scanLogs: {
          reloadFound,
          reloadDump,
          reloadMissing,
          all: logsSince(consoleLogs, reloadMark).filter((text) => text.includes('[ContentFilter]')),
        },
      });

      // ---------- 演员穿透与 /v/ 请求证据隔离 ----------
      const finalStoredSettings = await worker?.evaluate(async () => {
        const stored = await chrome.storage.local.get('settings');
        return (stored.settings as any)?.listEnhancement?.enableActorPenetration ?? null;
      });
      expect(finalStoredSettings).toBe(false);
      expect(vDetailRequests).toEqual([]);
      const actorPenetrationLogs = consoleLogs.filter((entry) =>
        /actorPenetration|穿透|actor penetration/i.test(entry.text));
      expect(actorPenetrationLogs).toEqual([]);

      const evidence = {
        generatedAt: new Date().toISOString(),
        site: SITE_ORIGIN,
        screenshots: [
          path.join(outDir, '01-first-load.png'),
          path.join(outDir, '02-pagination-container-replaced.png'),
          path.join(outDir, '03-after-reload.png'),
          path.join(outDir, '04-dynamic-append-after-replace.png'),
        ],
        isolatedProfile: path.resolve(profile),
        rule: makeDateHideRule(),
        actorPenetrationSetting: { seeded: seededActorPenetration, final: finalStoredSettings },
        vDetailRequests,
        actorPenetrationLogs: actorPenetrationLogs.map((entry) => entry.text),
        contentFilterEvidenceSource: 'contentFilter console scan summaries + DOM data-filter-processed/content-filter-hidden markers',
        vDetailRequestsExcludedFromFilterEvidence: true,
        javdbRequests,
        stages,
        verboseWorlds: verboseHandle.flippedWorlds,
      };
      const evidencePath = path.join(outDir, 'evidence.json');
      await writeFile(evidencePath, JSON.stringify(evidence, null, 2), 'utf8');
      testInfo.annotations.push({ type: 'evidence', description: evidencePath });
      expect(javdbRequests.some((request) => request.url.includes('page=2'))).toBe(true);
    } finally {
      await context.close();
    }
  });
});
