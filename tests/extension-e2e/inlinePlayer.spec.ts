/**
 * @file inlinePlayer.spec.ts
 * @description 页内播放 MVP 真浏览器验证（Chromium 加载 MV3 拓展，离线桩）：
 *   1) veEnableInlinePlayer=false → 详情页不注入「在线播放」入口；
 *   2) 开 → 详情页封面右下出现入口，点开弹层 → 包装层挂载现有 MediaPlayer（video 存在），
 *      且请求走的是「按番号」的源站页面（不是这一行磁链）；
 *   3) 全源无直链 → 弹层进入失败态，出现「换下一个源 / 重试 / 复制直链」三个出口。
 *
 * 源站页面与 m3u8 全部由 context.route 桩喂入（不动真实网络）；
 * 番号 SSIS-001 的 MISSAV 页面桩里带 canonical 与 surrit playlist，可被解析选中。
 *
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import {
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const DETAIL_URL = 'https://javdb.com/v/SSIS-001';
const SETTINGS_KEY = 'settings';

function buildSettings(inlinePlayerEnabled: boolean): Record<string, unknown> {
  return {
    userExperience: {
      enableListEnhancement: false,
      enableContentFilter: false,
      enableMagnetSearch: false,
      enableAnchorOptimization: false,
      enableKeyboardShortcuts: false,
      enablePasswordHelper: false,
      enableSuperRanking: false,
      enableVisitRecording: false,
    },
    display: {
      hideViewed: false,
      hideBrowsed: false,
      hideWant: false,
      hideVR: false,
    },
    listEnhancement: {
      enabled: false,
      enableVideoPreview: false,
    },
    contentFilter: {
      enabled: false,
      keywordRules: [],
    },
    siteAppearance: { enabled: false },
    videoEnhancement: {
      enabled: true,
      schedulingMode: 'immediate',
      enableCoverImage: false,
      showLoadingIndicator: false,
      enableInlinePlayer: inlinePlayerEnabled,
      enableActorNameMarks: false,
      enableActorQuickActions: false,
      enableCategoryQuickActions: false,
      enableVideoFavoriteRating: false,
      enableRelatedLists: false,
      enableExternalEntryPanel: false,
      enableReviewEnhancement: false,
      enableFC2Breaker: false,
      enableActorRemarks: false,
    },
  };
}

const DETAIL_HTML = `<!doctype html><html lang="zh-Hant"><head>
<meta charset="utf-8">
<title>SSIS-001 テスト作品 | JavDB</title>
</head><body>
<nav class="navbar"><div class="navbar-brand"><a class="navbar-item" href="/">JavDB</a></div></nav>
<div class="container">
  <h2 class="title is-4"><strong>SSIS-001</strong> テスト作品</h2>
  <div class="column-video-cover"><div class="cover"><img class="video-cover" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div></div>
  <div class="video-meta-panel">
    <div class="columns is-desktop">
      <div class="column column-video-cover"><div class="cover"><img class="video-cover" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div></div>
      <div class="column">
        <nav class="panel movie-panel-info">
          <div class="panel-block first-block"><strong>番號:</strong><span class="value">SSIS-001</span></div>
          <div class="panel-block"><div class="buttons are-small review-buttons"><button type="button" class="button">想看</button><button type="button" class="button">看過</button></div></div>
          <div class="panel-block" id="download-block"><div class="buttons are-small review-buttons"><a class="button is-info is-outlined" href="#">下載</a><a class="button is-info is-outlined" href="#">訂正</a></div></div>
          <div class="panel-block" id="want-stats"><span class="is-size-7">0人想看, 0人看過</span></div>
        </nav>
      </div>
    </div>
  </div>
</div>
</body></html>`;

const MISSAV_HTML = `<!doctype html><html><head>
<link rel="canonical" href="https://missav.ws/ssis-001">
<title>SSIS-001 テスト作品</title>
</head><body>
<script>window.__playlist = "https://stub-cdn.test/ssis001/playlist.m3u8";</script>
</body></html>`;

const EMPTY_HTML = '<!doctype html><html><head><title>empty</title></head><body>no source</body></html>';

const PLAYLIST = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:1
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:1.0,
seg0.ts
#EXT-X-ENDLIST
`;

interface Harness {
  context: BrowserContext;
  page: Page;
  requests: string[];
}

async function launchHarness(testInfo: { outputPath: (name: string) => string }, enabled: boolean): Promise<Harness> {
  const options = resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(testInfo.outputPath('profile')),
    },
    process.cwd(),
  );
  const context = await launchExtensionContext(options, {
    headless: false,
    channel: 'chromium',
    extraArgs: ['--no-proxy-server'],
  });
  const requests: string[] = [];
  context.on('request', (request) => {
    const url = request.url();
    if (url.includes('missav') || url.includes('jptt') || url.includes('javrate') || url.includes('stub-cdn')) {
      requests.push(url);
    }
  });
  await readExtensionId(context);
  await suppressReleaseAnnouncementForTest(context);
  await seedExtensionStorage(context, { [SETTINGS_KEY]: buildSettings(enabled) });
  return { context, page: await context.newPage(), requests };
}

async function serveDetailPage(context: BrowserContext, page: Page): Promise<void> {
  await page.route(DETAIL_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: DETAIL_HTML }));
  await page.goto(DETAIL_URL, { waitUntil: 'domcontentloaded' });
}

function stubSources(context: BrowserContext, missavBody: string, cdn = true): void {
  // MISSAV 优先镜像 missav123.com，失败才落 missav.ws；两域都喂同一份页面桩
  void context.route('https://missav123.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: missavBody }));
  void context.route('https://missav.ws/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: missavBody }));
  void context.route('https://jptt.tv/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: EMPTY_HTML }));
  void context.route('https://www.javrate.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: EMPTY_HTML }));
  if (cdn) {
    void context.route('https://stub-cdn.test/**', (route) => {
      const url = route.request().url();
      if (url.endsWith('.m3u8')) {
        return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: PLAYLIST });
      }
      return route.fulfill({ status: 200, contentType: 'video/mp2t', body: '' });
    });
  }
}

test('开关关：详情页不注入在线播放入口', async ({}, testInfo) => {
  const harness = await launchHarness(testInfo, false);
  try {
    stubSources(harness.context, MISSAV_HTML);
    await serveDetailPage(harness.context, harness.page);
    await harness.page.waitForTimeout(2500);
    expect(await harness.page.locator('[data-jdb-inline-entry]').count()).toBe(0);
  } finally {
    await harness.context.close();
  }
});

test('开关开：入口出现，点开弹层挂载播放器，且按番号去源站解析', async ({}, testInfo) => {
  const harness = await launchHarness(testInfo, true);
  try {
    stubSources(harness.context, MISSAV_HTML);
    await serveDetailPage(harness.context, harness.page);

    const entry = harness.page.locator('.jdb-ip-entry--detail');
    await expect(entry).toBeVisible({ timeout: 20_000 });
    await expect(entry).toHaveAttribute('data-code', 'SSIS-001');

    await entry.click();
    await expect(harness.page.locator('.jdb-ip-overlay')).toBeVisible({ timeout: 10_000 });
    // 包装层成功解析后挂现有 MediaPlayer：Artplayer 会创建 video 元素
    await expect(harness.page.locator('.jdb-ip-overlay .ui-media-player__art video')).toHaveCount(1, { timeout: 20_000 });

    // 按番号解析：请求打的是镜像源站番号页，不是这行磁链
    expect(harness.requests.some((url) => url === 'https://missav123.com/cn/ssis-001/')).toBe(true);
    expect(harness.requests.some((url) => url.toLowerCase().includes('magnet'))).toBe(false);
    // 详情入口「3 个源可播」徽标为横向胶囊（不被源列表 22px 徽标规则压成竖向）
    const badgeBox = await harness.page.locator('.jdb-ip-detail-actions .jdb-ip-entry-badge').boundingBox();
    expect(badgeBox).toBeTruthy();
    expect(badgeBox!.width).toBeGreaterThan(badgeBox!.height);
    expect(badgeBox!.width).toBeGreaterThan(60);

    // 详情入口在右侧信息栏：紧随下載按鈕块之后、想看/看过统计之前
    const position = await harness.page.evaluate(() => {
      const row = document.querySelector('.jdb-ip-detail-actions');
      const block = document.getElementById('download-block');
      const stats = document.getElementById('want-stats');
      return {
        parentIsPanel: row?.parentElement?.classList.contains('movie-panel-info') === true,
        afterDownload: block?.nextElementSibling === row,
        beforeStats: row?.nextElementSibling === stats,
      };
    });
    expect(position).toEqual({ parentIsPanel: true, afterDownload: true, beforeStats: true });

    // 关闭播放窗口后，详情入口行与按钮仍应保留
    await harness.page.locator('.jdb-ip-close').click();
    await expect(harness.page.locator('.jdb-ip-overlay')).toHaveCount(0);
    await expect(harness.page.locator('.jdb-ip-detail-actions')).toBeVisible();
    await expect(harness.page.locator('.jdb-ip-detail-actions .jdb-ip-entry--detail')).toBeVisible();
    await expect(harness.page.locator('.jdb-ip-detail-actions .jdb-ip-pot-btn')).toBeVisible();

    // 关闭后站点/增强脚本把整行摘掉（重排 DOM）→ 观察器补回且不重复
    await harness.page.evaluate(() => {
      document.querySelector('.jdb-ip-detail-actions')?.remove();
    });
    await expect(harness.page.locator('.jdb-ip-detail-actions')).toHaveCount(1, { timeout: 5_000 });

    // 线上真实结构：下載/釘住/訂正所在的操作块嵌在 .review-buttons 容器内（不是 .movie-panel-info 的直接子节点）。
    // 把操作块嵌进 .review-buttons、尾部保留一个非统计的 panel-block，然后摘掉入口行 →
    // 必须补在 .review-buttons 之后、作为信息栏的直接子节点，而不是被简单 append 到信息栏最底部。
    await harness.page.evaluate(() => {
      const panel = document.querySelector('.movie-panel-info');
      const download = document.getElementById('download-block');
      const stats = document.getElementById('want-stats');
      if (!panel || !download || !stats || !download.parentElement || !stats.parentElement) return;
      document.querySelector('.jdb-ip-detail-actions')?.remove();
      const wrap = document.createElement('div');
      wrap.className = 'review-buttons';
      download.parentElement.insertBefore(wrap, download);
      wrap.appendChild(download);
      stats.textContent = '尾部占位（不参与入库统计）';
    });
    await expect(harness.page.locator('.jdb-ip-detail-actions')).toHaveCount(1, { timeout: 5_000 });
    const nestedPosition = await harness.page.evaluate(() => {
      const row = document.querySelector('.jdb-ip-detail-actions');
      const wrap = document.querySelector('.movie-panel-info > .review-buttons');
      return {
        directChildOfPanel: row?.parentElement?.classList.contains('movie-panel-info') === true,
        afterReviewWrap: Boolean(wrap) && wrap?.nextElementSibling === row,
        rowCount: document.querySelectorAll('.jdb-ip-detail-actions').length,
        buttons: Array.from(document.querySelectorAll('.jdb-ip-detail-actions button')).map((b) => b.textContent?.trim()),
      };
    });
    expect(nestedPosition).toEqual({
      directChildOfPanel: true,
      afterReviewWrap: true,
      rowCount: 1,
      buttons: ['播放', '用 PotPlayer 打开'],
    });
  } finally {
    await harness.context.close();
  }
});

test('全源无直链：失败态出现换源/重试/复制直链', async ({}, testInfo) => {
  const harness = await launchHarness(testInfo, true);
  try {
    stubSources(harness.context, EMPTY_HTML, false);
    await serveDetailPage(harness.context, harness.page);

    const entry = harness.page.locator('.jdb-ip-entry--detail');
    await expect(entry).toBeVisible({ timeout: 20_000 });
    await entry.click();

    const failed = harness.page.locator('.jdb-ip-state[data-jdb-inline-state="failed"]');
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(failed.locator('.jdb-ip-state-title')).toHaveText('未找到可播放源');
    await expect(failed.locator('.jdb-ip-state-title')).not.toContainText('防盗链');
    await expect(harness.page.locator('.jdb-ip-btn-next')).toHaveText('换下一个源');
    await expect(harness.page.locator('.jdb-ip-btn-retry')).toHaveText('重试');
    await expect(harness.page.locator('.jdb-ip-btn-copy')).toHaveText('复制直链');
    await expect(harness.page.locator('.jdb-ip-btn-pot')).toHaveText('用 PotPlayer 打开');

    // 换下一个源会重新发起解析（至少再打一次源站页面）
    const before = harness.requests.length;
    await harness.page.locator('.jdb-ip-btn-next').click();
    await expect.poll(() => harness.requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  } finally {
    await harness.context.close();
  }
});
