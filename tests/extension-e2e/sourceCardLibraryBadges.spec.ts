/**
 * @file sourceCardLibraryBadges.spec.ts
 * @description 源站列表卡片入库标识（issue #62）真浏览器 E2E：
 *   未添加 / 未入库 / 已入库三态、已入库渐变高亮、开关关闭清空、索引广播实时刷新、
 *   重复处理不产生重复徽章；保留截图到 JAVDB_ISSUE62_SHOT_DIR（默认 test-results/issue62-source-badge）。
 *   夹具列表页经 page.route 喂本地 HTML，不访问真实 javdb 站点。
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_FILE = path.resolve(__dirname, 'fixtures/javdbListEnhancementMock.html');
const MOCK_URL = 'https://javdb.com/';
const SETTINGS_KEY = 'settings';
const SHOT_DIR = process.env.JAVDB_ISSUE62_SHOT_DIR
  ? path.resolve(process.env.JAVDB_ISSUE62_SHOT_DIR)
  : path.resolve(process.cwd(), 'test-results', 'issue62-source-badge');

const EMBY_SERVER = {
  id: 'issue62-emby',
  type: 'emby',
  name: 'Emby 家用',
  url: 'http://127.0.0.1:8096',
  apiKey: 'issue62-dummy-key',
  enabled: true,
};

const JELLYFIN_SERVER = {
  id: 'issue62-jellyfin',
  type: 'jellyfin',
  name: 'Jellyfin 家用',
  url: 'http://127.0.0.1:8097',
  apiKey: 'issue62-dummy-key',
  enabled: true,
};

function buildSettings(): Record<string, unknown> {
  return {
    userExperience: {
      enableListEnhancement: true,
      enableContentFilter: false,
    },
    display: {
      hideViewed: false,
      hideBrowsed: false,
      hideWant: false,
      hideVR: false,
      hideInMediaLibrary: false,
    },
    listEnhancement: {
      hideBlacklistedActorsInList: false,
      hideNonFavoritedActorsInList: false,
      hideUnrecognizedActorsInList: false,
      showStatusBadge: true,
      enableStatusQuickAction: false,
      enableListFavoriteQuickAction: false,
    },
    contentFilter: {
      enabled: false,
      showFilteredCount: false,
      keywordRules: [],
    },
    emby: {
      enabled: true,
      recognitionEnabled: false,
      libraryEnabled: true,
      mediaServers: [EMBY_SERVER],
      libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
      realtimeCheck: { enabled: false, concurrency: 1, batchSize: 20, cacheTtlMinutes: 10 },
      syncIntervalMinutes: 10080,
    },
    libraryMatchStatus: { enabled: false, sources: { emby: true, drive115: true } },
  };
}

function makeEntry(serverType: 'emby' | 'jellyfin', code: string): Record<string, unknown> {
  return {
    serverType,
    serverName: serverType === 'emby' ? EMBY_SERVER.name : JELLYFIN_SERVER.name,
    serverUrl: serverType === 'emby' ? EMBY_SERVER.url : JELLYFIN_SERVER.url,
    serverId: `${serverType}-issue62`,
    itemId: `${serverType}-${code}`,
    itemName: `${code}.mkv`,
    path: `/media/${code}.mkv`,
    updatedAt: Date.now(),
  };
}

function launchContext(profile: string): Promise<BrowserContext> {
  const opts = resolveExtensionHarnessOptions({
    ...process.env,
    JAVDB_EXTENSION_USE_CHROME_DATA: '0',
    JAVDB_EXTENSION_PROFILE: path.resolve(profile),
  }, process.cwd());
  return launchExtensionContext(opts, {
    headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
    channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    contextOptions: {
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    },
  });
}

async function serveMockListPage(page: Page): Promise<void> {
  const html = await fs.readFile(MOCK_FILE, 'utf8');
  await page.route(MOCK_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(MOCK_URL, { waitUntil: 'domcontentloaded' });
}

/**
 * 入库胶囊换行夹具：卡片宽度接近真实列表页（.container 1152 / 4 列栅格 → 约 279px），
 * 并带上真实站抓取核对的 .tags / .tags.has-addons 规则——真实站里 `.tags` 是 flex-wrap 容器，
 * 且 `.tags.has-addons .tag:not(:first-child)` / `:not(:last-child)` 会去掉相邻胶囊的圆角与间距。
 * 原生标签「含磁鏈」「今日新種」先行占位，用来复现「Emby 留一行、Jellyfin 被挤到下一行」的问题。
 */
const BADGE_WRAP_FIXTURE_CSS = `
  body { margin: 0; font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif; font-size: 14px; color: #363636; background: #f5f5f5; }
  .navbar { background: #fff; border-bottom: 1px solid #e6e6e6; }
  .navbar-brand { display: flex; align-items: center; height: 56px; padding: 0 20px; }
  .navbar-item { display: inline-flex; align-items: center; color: #4a4a4a; text-decoration: none; }
  .container { max-width: 1152px; margin: 0 auto; padding: 0 16px; }
  .movie-list { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; padding: 12px 0 24px; }
  .movie-list .item { min-width: 0; }
  .movie-list .item .box { display: block; padding: 0 0 8px; background: #fff; border-radius: 6px; color: inherit; text-decoration: none; }
  .movie-list .item .cover { display: block; height: 320px; background: #e5e7eb; }
  .movie-list .item .video-title { padding: 6px 10px 0; font-size: 13px; line-height: 1.5; }
  .movie-list .item .meta { padding: 2px 10px; color: #b5b5b5; font-size: 12px; }
  /* 真实站 CSS（已抓取核对）：原生标签行与入库胶囊共用同一个 .tags.has-addons 容器 */
  .tags { display: flex; flex-wrap: wrap; align-items: center; }
  .tags .tag { margin-bottom: .5rem; }
  .tags .tag:not(:last-child) { margin-right: .5rem; }
  .tags.has-addons .tag { margin-right: 0; }
  .tags.has-addons .tag:not(:first-child) { margin-left: 0; border-top-left-radius: 0; border-bottom-left-radius: 0; }
  .tags.has-addons .tag:not(:last-child) { border-top-right-radius: 0; border-bottom-right-radius: 0; }
  .movie-list .item .tags { padding-left: .4rem; padding-right: .4rem; }
  .tag { display: inline-flex; align-items: center; height: 24px; padding: 0 8px; box-sizing: border-box; border-radius: 4px; background: #f0f0f0; color: #4a4a4a; font-size: 12px; line-height: 1; white-space: nowrap; }
  .tag.is-success.is-light { background: #effaf5; color: #257953; }
  .tag.is-info.is-light { background: #f0f7ff; color: #1f6feb; }
  /* 极窄卡片：只有 120px 宽，用来验证整组内部再换行且不横向溢出卡片 */
  .movie-list.narrow-list { display: block; width: 120px; padding-top: 24px; }
  .movie-list.narrow-list .item { width: 120px; }
`;

function buildWrapCardHtml(code: string, title: string): string {
  return `
      <div class="item">
        <a href="/v/${code.replace('-', '')}" class="box" title="${code} ${title}">
          <div class="cover"></div>
          <div class="video-title"><strong>${code}</strong> ${title}</div>
          <div class="meta">2026-08-01</div>
          <div class="tags has-addons">
            <span class="tag is-success">含磁鏈</span>
            <span class="tag is-info">今日新種</span>
          </div>
        </a>
      </div>`;
}

function buildBadgeWrapFixtureHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-Hant" data-theme="light">
<head>
  <meta charset="utf-8" />
  <title>JavDB E2E badge wrap fixture</title>
  <style>${BADGE_WRAP_FIXTURE_CSS}</style>
</head>
<body>
  <nav class="navbar">
    <div class="navbar-brand">
      <a class="navbar-item" href="https://javdb.com"><span class="jdb-logo">JavDB</span></a>
    </div>
  </nav>
  <div class="container">
    <div class="movie-list wrap-list">${buildWrapCardHtml('WRAP-001', '原生标签与两枚入库胶囊')}
    </div>
    <div class="movie-list narrow-list">${buildWrapCardHtml('WRAP-002', '极窄卡片')}
    </div>
  </div>
</body>
</html>`;
}

async function serveBadgeWrapFixturePage(page: Page): Promise<void> {
  const html = buildBadgeWrapFixtureHtml();
  await page.route(MOCK_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  await page.goto(MOCK_URL, { waitUntil: 'domcontentloaded' });
}

/** 读取一组元素的视口坐标盒（同一页面内可直接比较 y / x）。 */
async function readBoxes(locator: Locator): Promise<Array<{ x: number; y: number; width: number; height: number; right: number; bottom: number }>> {
  return locator.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
  }));
}

function cardAt(page: Page, index: number) {
  return page.locator('.movie-list .item').nth(index);
}

async function cardTagTexts(page: Page, index: number): Promise<string[]> {
  return cardAt(page, index).locator('.emby-library-status-tag').allTextContents();
}

/**
 * 直接改 service worker 里的 chrome.storage，并按真实链路广播：
 * settings-updated 走设置变更链路，EMBY_LIBRARY_STATE_UPDATED 走索引同步链路。
 */
async function updateStorageAndBroadcast(
  context: BrowserContext,
  page: Page,
  options: {
    addJellyfinServer?: boolean;
    addEntry?: { code: string; serverType: 'emby' | 'jellyfin' };
    setLibraryStatus?: { enabled: boolean; showOnList: boolean };
  },
): Promise<void> {
  const worker =
    context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'))
    ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
  const tabId = await worker.evaluate(async (url: string) => {
    const tabs = await chrome.tabs.query({ url });
    return tabs[0]?.id ?? null;
  }, page.url());

  await worker.evaluate(async (params: {
    tabId: number | null;
    jellyfinServer: typeof JELLYFIN_SERVER;
    addEntry?: { code: string; serverType: 'emby' | 'jellyfin'; entry: Record<string, unknown> };
    setLibraryStatus?: { enabled: boolean; showOnList: boolean };
  }) => {
    const stored = await chrome.storage.local.get(['settings', 'emby_library_state']);
    const settings = { ...(stored.settings || {}) } as Record<string, any>;
    settings.emby = { ...(settings.emby || {}) };
    if (params.setLibraryStatus) {
      settings.emby.libraryStatus = {
        ...(settings.emby.libraryStatus || {}),
        enabled: params.setLibraryStatus.enabled,
        showOnList: params.setLibraryStatus.showOnList,
      };
    }
    if (params.jellyfinServer && !Array.isArray(settings.emby.mediaServers)) settings.emby.mediaServers = [];
    if (params.jellyfinServer && !(settings.emby.mediaServers as any[]).some((server) => server.id === params.jellyfinServer.id)) {
      (settings.emby.mediaServers as any[]).push(params.jellyfinServer);
    }
    const state = { ...(stored.emby_library_state || { entries: {}, updatedAt: 0 }) } as Record<string, any>;
    state.entries = { ...(state.entries || {}) };
    if (params.addEntry) {
      const current = Array.isArray(state.entries[params.addEntry.code]) ? state.entries[params.addEntry.code] : [];
      state.entries[params.addEntry.code] = [...current, params.addEntry.entry];
      state.updatedAt = Date.now();
    }
    await chrome.storage.local.set({ settings, emby_library_state: state });
    if (params.tabId != null) {
      try { await chrome.tabs.sendMessage(params.tabId, { type: 'settings-updated' }); } catch { /* ignore */ }
      try { await chrome.tabs.sendMessage(params.tabId, { type: 'EMBY_LIBRARY_STATE_UPDATED' }); } catch { /* ignore */ }
    }
  }, {
    tabId,
    jellyfinServer: options.addJellyfinServer ? JELLYFIN_SERVER : undefined,
    addEntry: options.addEntry
      ? { ...options.addEntry, entry: makeEntry(options.addEntry.serverType, options.addEntry.code) }
      : undefined,
    setLibraryStatus: options.setLibraryStatus,
  });
}

test.describe('源站列表卡片入库标识（issue #62）', () => {
  test('三态胶囊、开关关闭、索引实时刷新与重复处理', async ({}, testInfo) => {
    await fs.mkdir(SHOT_DIR, { recursive: true });
    const context = await launchContext(testInfo.outputPath('issue62-source-badge-profile'));
    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const now = Date.now();
      await seedExtensionStorage(context, {
        [SETTINGS_KEY]: buildSettings(),
        emby_library_state: {
          entries: { 'TEST-001': [makeEntry('emby', 'TEST-001')] },
          updatedAt: now,
        },
      });

      const page = await context.newPage();
      await serveMockListPage(page);
      await expect(page.locator('.movie-list .item')).toHaveCount(2, { timeout: 30_000 });
      await expect(page.locator('.movie-list .item .emby-library-status-tag').first())
        .toBeVisible({ timeout: 30_000 });

      // 夹具顺序：0 = TEST-001（Emby 已入库），1 = AAA-111（Emby 未入库）；Jellyfin 未配置 → 未添加
      await expect.poll(() => cardTagTexts(page, 0)).toEqual(['Emby已入库', 'Jellyfin未添加']);
      await expect.poll(() => cardTagTexts(page, 1)).toEqual(['Emby未入库', 'Jellyfin未添加']);

      // 三态 class + 已入库高亮样式（渐变胶囊、白字）
      const hitPill = cardAt(page, 0).locator('.emby-library-status-tag').first();
      const missPill = cardAt(page, 1).locator('.emby-library-status-tag').first();
      const notAddedPill = cardAt(page, 1).locator('.emby-library-status-tag').nth(1);
      await expect(hitPill).toHaveClass(/emby-library-state-in_library/);
      await expect(missPill).toHaveClass(/emby-library-state-not_in_library/);
      await expect(notAddedPill).toHaveClass(/emby-library-state-not_added/);
      const hitStyle = await hitPill.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bgImage: cs.backgroundImage, color: cs.color, borderRadius: cs.borderRadius };
      });
      expect(hitStyle.bgImage).toContain('linear-gradient');
      expect(hitStyle.color).toBe('rgb(255, 255, 255)');
      expect(hitStyle.borderRadius).toBe('999px');
      const missStyle = await missPill.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { bgImage: cs.backgroundImage, color: cs.color };
      });
      expect(missStyle.bgImage).toBe('none');
      expect(missStyle.color).not.toBe('rgb(255, 255, 255)');
      await expect(hitPill).toHaveAttribute(
        'href',
        'http://127.0.0.1:8096/web/index.html#!/item?id=emby-TEST-001&serverId=emby-issue62',
      );
      await page.locator('.movie-list').screenshot({
        path: path.join(SHOT_DIR, '01-emby-only-three-states.png'),
      });

      // 添加 Jellyfin 服务器 + 给 AAA-111 写入 Jellyfin 索引 → 同页广播刷新
      await updateStorageAndBroadcast(context, page, {
        addJellyfinServer: true,
        addEntry: { code: 'AAA-111', serverType: 'jellyfin' },
      });
      await expect.poll(() => cardTagTexts(page, 0)).toEqual(['Emby已入库', 'Jellyfin未入库']);
      await expect.poll(() => cardTagTexts(page, 1)).toEqual(['Emby未入库', 'Jellyfin已入库']);
      await expect(cardAt(page, 1).locator('.emby-library-status-tag').nth(1))
        .toHaveClass(/emby-library-state-in_library/);
      await page.locator('.movie-list').screenshot({
        path: path.join(SHOT_DIR, '02-both-servers-all-states.png'),
      });

      // 只更新索引（不改设置）：AAA-111 的 Emby 条目补齐 → Emby 未入库变已入库
      await updateStorageAndBroadcast(context, page, {
        addEntry: { code: 'AAA-111', serverType: 'emby' },
      });
      await expect.poll(() => cardTagTexts(page, 1)).toEqual(['Emby已入库', 'Jellyfin已入库']);
      await expect.poll(() => cardTagTexts(page, 0)).toEqual(['Emby已入库', 'Jellyfin未入库']);
      await page.locator('.movie-list').screenshot({
        path: path.join(SHOT_DIR, '03-index-refresh.png'),
      });

      // 重复处理：再次广播设置/索引刷新后，每卡仍只有每类服务器一枚
      await updateStorageAndBroadcast(context, page, {});
      await updateStorageAndBroadcast(context, page, {});
      await page.waitForTimeout(500);
      await expect(cardAt(page, 0).locator('.emby-library-status-tag')).toHaveCount(2);
      await expect(cardAt(page, 1).locator('.emby-library-status-tag')).toHaveCount(2);
      await expect(page.locator('.movie-list .emby-library-status-tag')).toHaveCount(4);
      await expect.poll(() => cardTagTexts(page, 0)).toEqual(['Emby已入库', 'Jellyfin未入库']);

      // 列表页开关关闭 → 同页清空；总开关关闭 → 仍不显示；重新打开 → 恢复
      await updateStorageAndBroadcast(context, page, {
        setLibraryStatus: { enabled: true, showOnList: false },
      });
      await expect(page.locator('.movie-list .emby-library-status-tag')).toHaveCount(0, { timeout: 15_000 });
      await updateStorageAndBroadcast(context, page, {
        setLibraryStatus: { enabled: false, showOnList: true },
      });
      await expect(page.locator('.movie-list .emby-library-status-tag')).toHaveCount(0, { timeout: 15_000 });
      await updateStorageAndBroadcast(context, page, {
        setLibraryStatus: { enabled: true, showOnList: true },
      });
      await expect(page.locator('.movie-list .emby-library-status-tag')).toHaveCount(4, { timeout: 15_000 });
      await expect.poll(() => cardTagTexts(page, 0)).toEqual(['Emby已入库', 'Jellyfin未入库']);
      expect(extensionId).toBeTruthy();
    } finally {
      await context.close();
    }
  });

  test('原生标签后两枚入库胶囊成组换行到同一行；极窄卡片组内再换行且不横向溢出', async ({}, testInfo) => {
    await fs.mkdir(SHOT_DIR, { recursive: true });
    const context = await launchContext(testInfo.outputPath('issue62-badge-wrap-profile'));
    try {
      await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const settings = buildSettings();
      (settings.emby as Record<string, unknown>).mediaServers = [EMBY_SERVER, JELLYFIN_SERVER];
      await seedExtensionStorage(context, {
        [SETTINGS_KEY]: settings,
        emby_library_state: {
          entries: {
            'WRAP-001': [makeEntry('emby', 'WRAP-001')],
            'WRAP-002': [makeEntry('emby', 'WRAP-002')],
          },
          updatedAt: Date.now(),
        },
      });

      const page = await context.newPage();
      await serveBadgeWrapFixturePage(page);

      // ---------- 正常列表卡片（约 279px 宽，前面有原生「含磁鏈 / 今日新種」） ----------
      const card = page.locator('.movie-list.wrap-list .item').first();
      const group = card.locator('.tags.has-addons > .emby-library-status-group');
      const pills = group.locator(':scope > .emby-library-status-tag');
      await expect(pills).toHaveCount(2, { timeout: 30_000 });
      await expect(pills.nth(0)).toHaveText('Emby已入库');
      await expect(pills.nth(1)).toHaveText('Jellyfin未入库');

      // 原生标签还在原位置（组外），入库胶囊成组位于原生标签之后
      const nativeTags = card.locator('.tags.has-addons > .tag:not(.emby-library-status-tag)');
      await expect(nativeTags).toHaveCount(2);
      expect(await nativeTags.allTextContents()).toEqual(['含磁鏈', '今日新種']);
      await expect(group).toHaveCount(1);
      await expect(card.locator('.emby-library-status-group .tag:not(.emby-library-status-tag)')).toHaveCount(0);
      const childOrder = await card.locator('.tags.has-addons').evaluate((el) =>
        Array.from(el.children).map((child) =>
          child.classList.contains('emby-library-status-group') ? 'group' : (child.textContent || '').trim()));
      expect(childOrder).toEqual(['含磁鏈', '今日新種', 'group']);

      const cardBox = await card.boundingBox();
      const groupBox = await group.boundingBox();
      const pillBoxes = await readBoxes(pills);
      const nativeBoxes = await readBoxes(nativeTags);
      if (!cardBox || !groupBox) throw new Error('card / group boundingBox is missing');
      // 卡片宽度接近真实列表页（4 列栅格，约 279px）
      expect(cardBox.width).toBeGreaterThan(240);
      expect(cardBox.width).toBeLessThan(320);
      expect(pillBoxes).toHaveLength(2);
      // 两枚入库胶囊同一行：boundingBox 的 y 坐标一致
      expect(Math.abs(pillBoxes[0].y - pillBoxes[1].y)).toBeLessThanOrEqual(1);
      // 整组位于原生标签之后的新行（不再和原生标签挤在同一行，也没有单枚掉回上一行）
      const nativeBottom = Math.max(...nativeBoxes.map((box) => box.bottom));
      expect(groupBox.y).toBeGreaterThanOrEqual(nativeBottom - 0.5);
      expect(pillBoxes[0].y).toBeGreaterThanOrEqual(nativeBottom - 0.5);
      expect(pillBoxes[1].y).toBeGreaterThanOrEqual(nativeBottom - 0.5);
      // 两枚胶囊在组内从左到右并排，均不横向溢出组 / 卡片
      expect(pillBoxes[1].x).toBeGreaterThan(pillBoxes[0].x);
      expect(groupBox.x).toBeGreaterThanOrEqual(cardBox.x - 0.5);
      expect(groupBox.x + groupBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
      for (const box of pillBoxes) {
        expect(box.x).toBeGreaterThanOrEqual(groupBox.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(groupBox.x + groupBox.width + 0.5);
      }
      await page.locator('.movie-list.wrap-list').screenshot({
        path: path.join(SHOT_DIR, '04-badge-wrap-native-tags.png'),
      });

      // ---------- 极窄卡片（120px）：整组内部再换行，不横向溢出卡片 ----------
      const narrowCard = page.locator('.movie-list.narrow-list .item').first();
      const narrowGroup = narrowCard.locator('.emby-library-status-group');
      const narrowPills = narrowGroup.locator(':scope > .emby-library-status-tag');
      await expect(narrowPills).toHaveCount(2, { timeout: 30_000 });
      const narrowCardBox = await narrowCard.boundingBox();
      const narrowGroupBox = await narrowGroup.boundingBox();
      const narrowPillBoxes = await readBoxes(narrowPills);
      if (!narrowCardBox || !narrowGroupBox) throw new Error('narrow card / group boundingBox is missing');
      expect(narrowCardBox.width).toBeLessThanOrEqual(121);
      // 组内再换行：两枚胶囊上下分布
      expect(Math.abs(narrowPillBoxes[0].y - narrowPillBoxes[1].y)).toBeGreaterThan(4);
      expect(narrowGroupBox.x).toBeGreaterThanOrEqual(narrowCardBox.x - 0.5);
      expect(narrowGroupBox.x + narrowGroupBox.width).toBeLessThanOrEqual(narrowCardBox.x + narrowCardBox.width + 0.5);
      for (const box of narrowPillBoxes) {
        expect(box.x).toBeGreaterThanOrEqual(narrowCardBox.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(narrowCardBox.x + narrowCardBox.width + 0.5);
      }
      await page.locator('.movie-list.narrow-list').screenshot({
        path: path.join(SHOT_DIR, '05-badge-wrap-narrow-card.png'),
      });
    } finally {
      await context.close();
    }
  });
});
