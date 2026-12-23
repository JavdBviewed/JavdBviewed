/**
 * @file sourceCardLibraryBadges.spec.ts
 * @description 源站列表卡片入库标识（issue #62）真浏览器 E2E：
 *   未添加 / 未入库 / 已入库三态、已入库渐变高亮、开关关闭清空、索引广播实时刷新、
 *   重复处理不产生重复徽章；保留截图到 JAVDB_ISSUE62_SHOT_DIR（默认 test-results/issue62-source-badge）。
 *   夹具列表页经 page.route 喂本地 HTML，不访问真实 javdb 站点。
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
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
});
