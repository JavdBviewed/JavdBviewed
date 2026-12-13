/**
 * @file captureContentScriptShots.spec.ts
 * @description 内容脚本界面实采：把扩展注入到 javdb 页面上的真实 UI（磁链区面板、详情页工具栏、
 *   列表页状态徽标、划词速查浮标、封面预览浮层）在**本地 fixture 页面**上跑出来并出图，
 *   供 JavdBviewed-UI 设计稿照抄真实渐变/阴影/圆角/间距。默认不跑（门禁零耗时），
 *   需要时 JAVDB_CAPTURE_CS=1 显式开启。
 * @module tests/extension-e2e
 *
 * 三条硬约束：
 * 1. 绝不访问真实 javdb 站点：整场只放行 `https://javdb.com/**`（由 page.route 喂本地 HTML）
 *    与 127.0.0.1 回环，其余 http(s) 一律 abort；
 * 2. 不碰产品代码：夹具与注入数据只走 route fulfill + chrome.storage/IndexedDB 种子，
 *    与既有 e2e（listEnhancement-switches / captureDesignShots）同一套手法；
 * 3. 脱敏：番号一律 TEST-001 / ABC-123 这类假值，标题/演员/服务器名全为「示例 xxx」。
 *
 * 出图口径：视口 1440×900、deviceScaleFactor=2、按需 fullPage:false；浮层与面板都带周边上下文
 * （先按元素包围盒外扩一圈再裁），不孤立裁一张浮层了事。
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const execFileP = promisify(execFile);

/** 设计稿基线视口：与设计稿画布同宽。 */
const VIEWPORT = { width: 1440, height: 900 } as const;
/** 出图倍率 2（Retina）：渐变/阴影/圆角边缘靠它才看得清。 */
const DEVICE_SCALE_FACTOR = 2;

const OUT_DIR = path.resolve(
  process.env.JAVDB_CAPTURE_CS_OUT
    ?? path.join(process.cwd(), '..', 'JavdBviewed-UI', 'pen', 'images', 'ext-capture'),
);

/** 夹具站点：整场唯一放行的外站 origin（正文由 page.route 喂本地 HTML，不出网）。 */
const FIXTURE_ORIGIN = 'https://javdb.com';

const DAY_MS = 24 * 60 * 60 * 1000;
const CAPTURE_ENABLED = process.env.JAVDB_CAPTURE_CS === '1';

/** 压平动画与滚动条抖动（只注入样式，不改产品代码）。 */
const FREEZE_CSS = `
  html { scroll-behavior: auto !important; }
  ::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
  *, *::before, *::after {
    animation-duration: 0s !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0s !important;
    transition-delay: 0s !important;
    caret-color: transparent !important;
  }
`;

/** 封面占位：纯 SVG 渐变，不引用任何外站图片（出网必被 abort，会留破图）。 */
function coverDataUri(label: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue},42%,32%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 40) % 360},38%,16%)"/>
    </linearGradient></defs>
    <rect width="400" height="600" fill="url(#g)"/>
    <text x="200" y="300" text-anchor="middle" fill="#ffffff" fill-opacity="0.85"
      font-family="sans-serif" font-size="34" font-weight="700">${label}</text>
    <text x="200" y="340" text-anchor="middle" fill="#ffffff" fill-opacity="0.55"
      font-family="sans-serif" font-size="18">示例封面</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 夹具页共用的外壳样式：尽量贴近 javdb 的 Bulma 观感（浅色、容器 1152、卡片阴影）。 */
const FIXTURE_CSS = `
  :root { color-scheme: light; }
  body { margin: 0; font-family: "Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
    background: #f5f5f5; color: #363636; font-size: 14px; }
  a { color: #3273dc; text-decoration: none; }
  .navbar { background: #fff; border-bottom: 1px solid #e6e6e6; }
  .navbar-brand { display: flex; align-items: center; gap: 16px; height: 56px; padding: 0 20px; }
  .navbar-item { display: inline-flex; align-items: center; color: #4a4a4a; }
  .container { max-width: 1152px; margin: 0 auto; padding: 0 16px; }
  .section { padding: 16px 0 48px; }
  .columns { display: flex; gap: 24px; align-items: flex-start; }
  .column.is-4 { width: 30%; flex: 0 0 30%; }
  .column.is-8 { width: 70%; flex: 1 1 70%; min-width: 0; }
  .column-video-cover img.video-cover { width: 100%; height: auto; border-radius: 6px; display: block; }
  h2.title.is-4 { font-size: 22px; font-weight: 700; margin: 4px 0 10px; line-height: 1.4; }
  h2.title.is-4 strong { color: #3273dc; margin-right: 8px; }
  .top-meta { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .panel-block { display: flex; gap: 10px; padding: 6px 0; border-bottom: 1px dashed #eee; }
  .panel-block strong { flex: 0 0 72px; color: #7a7a7a; font-weight: 500; }
  .panel-block .value { color: #363636; }
  .panel-block .value .tag { margin-right: 6px; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 3px; background: #f0f0f0;
    color: #4a4a4a; font-size: 12px; line-height: 18px; }
  .movie-panel-info { background: #fff; border-radius: 6px; padding: 16px 18px; box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
  #magnets, #reviews { background: #fff; border-radius: 6px; margin-top: 20px; padding: 16px 18px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
  #magnets h3, #reviews h3 { font-size: 16px; margin: 0 0 12px; }
  .review-item { padding: 10px 0; border-bottom: 1px dashed #eee; }
  .review-item .content p { margin: 4px 0; line-height: 1.7; color: #4a4a4a; }
  .review-title { font-weight: 600; color: #363636; }
  .movie-list { display: grid; grid-template-columns: repeat(4, 1fr); gap: 20px; padding: 8px 0 24px; }
  .movie-list .item .box { display: block; background: #fff; border-radius: 6px; overflow: hidden;
    box-shadow: 0 1px 3px rgba(0,0,0,0.08); padding: 0 0 8px; }
  .movie-list .cover { position: relative; display: block; aspect-ratio: 2 / 3; overflow: hidden; background: #ddd; }
  .movie-list .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .movie-list .video-title { padding: 8px 10px 2px; font-size: 13px; line-height: 1.5; color: #363636; }
  .movie-list .video-title strong { color: #3273dc; margin-right: 6px; }
  .movie-list .score { padding: 0 10px; color: #999; font-size: 12px; }
  .movie-list .meta { padding: 2px 10px; color: #b5b5b5; font-size: 12px; }
  .movie-list .tags.has-addons { display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 10px 0; }
`;

/** 详情页夹具：javdb 详情页的最小可信骨架（扩展靠这些选择器识别页面并挂 UI）。 */
function detailFixtureHtml(): string {
  const magnetRows = [
    { name: 'ABC-123 示例标题 1080p 中字', size: '1.85 GB', date: '2026-08-01', tags: ['高清', '字幕'] },
    { name: 'ABC-123 示例标题 720p', size: '1.12 GB', date: '2026-07-30', tags: ['720P'] },
    { name: 'ABC-123 示例标题 4K 无码流出', size: '6.42 GB', date: '2026-07-28', tags: ['4K'] },
    { name: 'ABC-123 示例标题 完整版', size: '2.36 GB', date: '2026-07-21', tags: [] },
  ];
  const rowsHtml = magnetRows.map((row, index) => `
      <div class="item columns is-desktop ${index % 2 === 1 ? 'odd' : ''}" data-rank="${index + 1}">
        <div class="magnet-name">
          <a href="magnet:?xt=urn:btih:${String(index + 1).repeat(40)}">
            <span class="name">${row.name}</span>
            <span class="meta">${row.size}, ${2 + index}個文件</span>
            <div class="tags">${row.tags.map(tag => `<span class="tag">${tag}</span>`).join('')}</div>
          </a>
        </div>
        <div class="date"><span class="time">${row.date}</span></div>
      </div>`).join('');

  return `<!doctype html>
<html lang="zh-Hant" data-theme="light">
<head><meta charset="utf-8"><title>ABC-123 示例标题 | 夹具详情页</title><style>${FIXTURE_CSS}</style></head>
<body>
  <nav class="navbar">
    <div class="navbar-brand">
      <a class="navbar-item" href="https://javdb.com/">
        <svg viewBox="0 0 326 111" width="86" height="29" aria-label="JavDB">
          <rect width="326" height="111" rx="10" fill="#363636"></rect>
          <text x="20" y="76" font-family="sans-serif" font-size="64" font-weight="700" fill="#ffffff">JavDB</text>
        </svg>
      </a>
      <div class="navbar-item">示例站点（本地夹具）</div>
    </div>
  </nav>
  <section class="section">
    <div class="container">
      <div class="columns">
        <div class="column is-4 column-video-cover">
          <img class="video-cover" src="${coverDataUri('ABC-123', 210)}" alt="">
        </div>
        <div class="column is-8 movie-panel-info">
          <h2 class="title is-4"><strong>ABC-123</strong><span class="current-title">示例标题 · 设计稿占位</span></h2>
          <div class="top-meta">
            <a class="button is-small" href="#">加入片单</a>
            <a class="button is-small" href="#">示例入口</a>
          </div>
          <div class="panel-block first-block"><strong>番號:</strong><span class="value">ABC-123</span><span class="value">2026-08-01</span></div>
          <div class="panel-block"><strong>日期:</strong><span class="value">2026-08-01</span></div>
          <div class="panel-block"><strong>時長:</strong><span class="value">120 分鐘</span></div>
          <div class="panel-block"><strong>片商:</strong><span class="value"><a href="/makers/demo">示例片商</a></span></div>
          <div class="panel-block"><strong>發行商:</strong><span class="value"><a href="/publishers/demo">示例发行商</a></span></div>
          <div class="panel-block"><strong>系列:</strong><span class="value"><a href="/series/demo">示例系列</a></span></div>
          <div class="panel-block genre"><strong>類別:</strong><span class="value"><a class="tag" href="/tags/a">剧情</a><a class="tag" href="/tags/b">示例标签</a></span></div>
          <div class="panel-block"><strong>演員:</strong><span class="value"><a href="/actors/demoA">示例演员A</a></span></div>
          <div class="panel-block"><strong>評分:</strong><span class="value">4.5分, 由 128 人評價</span></div>
        </div>
      </div>
      <div id="tabs-container">
        <div id="magnets" data-movie-tab-target="magnets">
          <h3>磁力链接</h3>
          <div id="magnets-content">${rowsHtml}
          </div>
        </div>
        <div id="reviews" data-movie-tab-target="reviews">
          <h3>短評</h3>
          <article class="message video-panel">
            <div class="message-body">
              <dl class="review-items">
                <dt class="review-item">
                  <div class="review-title">示例短评一</div>
                  <div class="content"><p>镜头语言很讲究，第二段的光影处理尤其耐看，值得单独截一张。</p></div>
                </dt>
                <dt class="review-item">
                  <div class="review-title">示例短评二</div>
                  <div class="content"><p>剧本一般，但服化道用心，整体仍然可以一看。</p></div>
                </dt>
              </dl>
            </div>
          </article>
        </div>
      </div>
    </div>
  </section>
</body>
</html>`;
}

/** 列表页夹具：与既有 javdbListEnhancementMock 同构，卡片由扩展补 x-btn / 状态标签 / 徽标。 */
function listFixtureHtml(): string {
  const cards = [
    { code: 'TEST-001', title: '示例标题 甲 已观看', score: '4.5分, 由 10 人評價', date: '2026-08-01', hue: 210 },
    { code: 'AAA-111', title: '示例标题 乙 我想看', score: '4.2分, 由 20 人評價', date: '2026-08-02', hue: 275 },
    { code: 'BBB-222', title: '示例标题 丙 已浏览', score: '4.0分, 由 36 人評價', date: '2026-08-03', hue: 25 },
    { code: 'CCC-333', title: '示例标题 丁 未标记', score: '3.9分, 由 8 人評價', date: '2026-08-04', hue: 145 },
    { code: 'DDD-444', title: '示例标题 戊 Emby 已入库', score: '4.7分, 由 52 人評價', date: '2026-08-05', hue: 320 },
    { code: 'EEE-555', title: '示例标题 己', score: '3.5分, 由 12 人評價', date: '2026-08-06', hue: 190 },
    { code: 'FFF-666', title: '示例标题 庚', score: '4.1分, 由 17 人評價', date: '2026-08-07', hue: 95 },
    { code: 'GGG-777', title: '示例标题 辛', score: '4.4分, 由 29 人評價', date: '2026-08-08', hue: 240 },
  ];
  const cardsHtml = cards.map(card => `
          <div class="item">
            <a href="/v/${card.code.replace('-', '')}" class="box" title="${card.code} ${card.title}">
              <div class="cover"><img src="${coverDataUri(card.code, card.hue)}" alt=""></div>
              <div class="video-title"><strong>${card.code}</strong> ${card.title}</div>
              <div class="score"><span class="value">${card.score}</span></div>
              <div class="meta">${card.date}</div>
              <div class="tags has-addons"></div>
            </a>
          </div>`).join('');

  return `<!doctype html>
<html lang="zh-Hant" data-theme="light">
<head><meta charset="utf-8"><title>示例列表 | 夹具列表页</title><style>${FIXTURE_CSS}</style></head>
<body>
  <nav class="navbar">
    <div class="navbar-brand">
      <a class="navbar-item" href="https://javdb.com/">
        <svg viewBox="0 0 326 111" width="86" height="29" aria-label="JavDB">
          <rect width="326" height="111" rx="10" fill="#363636"></rect>
          <text x="20" y="76" font-family="sans-serif" font-size="64" font-weight="700" fill="#ffffff">JavDB</text>
        </svg>
      </a>
      <div class="navbar-item">示例列表（本地夹具）</div>
    </div>
  </nav>
  <section class="section">
    <div class="container">
      <div class="movie-list" id="movie-list">${cardsHtml}
      </div>
    </div>
  </section>
</body>
</html>`;
}

/** 设计稿口径的完整 settings（每个块自包含，顶层浅合并）。 */
function buildSettings(): Record<string, unknown> {
  return {
    theme: 'light',
    cloudSync: { enabled: false },
    newWorks: { enabled: false },
    userExperience: {
      enableContentFilter: false,
      enableKeyboardShortcuts: false,
      enableMagnetSearch: true,
      enableMagnetCommentQuickSearch: true,
      enableAnchorOptimization: false,
      enableListEnhancement: true,
      enableActorEnhancement: false,
      enableSuperRanking: false,
      showEnhancedTooltips: false,
      enablePasswordHelper: false,
      enableVisitRecording: false,
      enableVisitRecordingDetail: false,
    },
    magnetSearch: {
      autoSearch: false,
      sortMode: 'default',
      // 全部外站源关掉：结果只来自夹具页面里的原生磁力行，出网请求一律被 abort
      sources: { sukebei: false, btdig: false, btsow: false, torrentz2: false, javbus: false },
    },
    videoEnhancement: {
      enabled: true,
      schedulingMode: 'immediate',
      enableCoverImage: false,
      showLoadingIndicator: false,
      enableReviewBreaker: false,
      enableFC2Breaker: false,
      enableWantSync: false,
      autoMarkWatchedAfter115: false,
      enableActorRemarks: false,
      enableActorNameMarks: false,
      enableActorQuickActions: false,
      enableVideoFavoriteRating: true,
      enableRelatedLists: false,
      enableLocalListInSourceModal: false,
      enableExternalEntryPanel: false,
      enableExternalSearch: false,
      enableOnlineAvailability: false,
      showOnlineAvailabilityFailures: false,
      onlineAvailabilitySites: {},
      enableSubtitleSearch: false,
      enableTranslation: false,
      enableComments: false,
    },
    listEnhancement: {
      enabled: true,
      enableClickEnhancement: false,
      enableClickEnhancementList: false,
      enableClickEnhancementDetail: false,
      enableVideoPreview: true,
      enableScrollPaging: false,
      enableListOptimization: true,
      previewDelay: 120,
      previewVolume: 0,
      enableRightClickBackground: false,
      enableActorWatermark: false,
      hideBlacklistedActorsInList: false,
      hideNonFavoritedActorsInList: false,
      hideUnrecognizedActorsInList: false,
      listDisplayControl: { enabled: true, columnCount: 4, containerWidth: 100, enableContainerExpansion: false },
      showStatusBadge: true,
      enableStatusQuickAction: true,
      enableListFavoriteQuickAction: true,
      resourceTags: false,
      sorting: { enabled: false, appendStrategy: 'prompt', autoResortPosition: 'preserve' },
    },
    display: { hideViewed: false, hideBrowsed: false, hideVR: false, hideWant: false },
    actorEnhancement: { enabled: false, autoApplyTags: false, defaultTags: [], defaultSortType: 0 },
    emby: {
      enabled: true,
      recognitionEnabled: false,
      libraryEnabled: true,
      matchUrls: [],
      videoCodePatterns: ['[A-Z]{2,6}-\\d{2,6}', 'FC2-PPV-\\d+'],
      linkBehavior: 'javdb-search',
      enableAutoDetection: false,
      highlightStyle: { backgroundColor: '#e3f2fd', color: '#1976d2', borderRadius: '4px', padding: '2px 4px' },
      showQuickSearchCode: false,
      showQuickSearchActor: false,
      mediaServers: [{
        id: 'demo-server',
        type: 'emby',
        name: '示例媒体服务器',
        url: 'https://media.example.test',
        apiKey: 'design-only',
        userId: 'design-user',
        enabled: true,
      }],
      syncIntervalMinutes: 0,
      libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
      realtimeCheck: { enabled: false, concurrency: 1, batchSize: 20, cacheTtlMinutes: 10 },
    },
    libraryMatchStatus: { enabled: true, sources: { drive115: false, emby: true } },
    dataEnhancement: { enableMultiSource: false, enableVideoPreview: false, enableTranslation: false },
    searchEngines: [],
    searchEnginesRemovedBundledIds: [
      'javdb', 'javbus', 'sehuatang', 'btsow', 'javlib', 'jable', 'missav',
      '123av', 'google', 'dmm', 'sukebei', 'subtitlecat', 'xunlei-subtitle', 'fc2ppvdb', 'fc2db',
    ],
  };
}

/** 列表页状态种子：已观看 / 我想看 / 已浏览各一张，另有一张 Emby 已入库。 */
function seedRecords(): Array<Record<string, unknown>> {
  const now = Date.now();
  const rows = [
    { code: 'TEST-001', status: 'viewed', favorite: true, days: 2 },
    { code: 'AAA-111', status: 'want', favorite: false, days: 3 },
    { code: 'BBB-222', status: 'browsed', favorite: false, days: 5 },
    { code: 'ABC-123', status: 'viewed', favorite: true, days: 1, rating: 4.5 },
  ];
  return rows.map((row, index) => ({
    id: row.code,
    videoCode: row.code,
    title: `${row.code} 示例标题 ${index + 1}`,
    status: row.status,
    tags: ['示例标签'],
    isFavorite: row.favorite,
    ...(row.favorite ? { favoriteIndexed: 1 } : {}),
    ...(row.rating ? { userRating: row.rating } : {}),
    actors: ['示例演员A'],
    duration: 120,
    rating: 4.5,
    createdAt: now - row.days * DAY_MS,
    updatedAt: now - Math.max(1, row.days - 1) * DAY_MS,
  }));
}

/** Emby 入库索引：让卡片上出现「Emby已入库」徽标。 */
function seedEmbyLibraryState(): Record<string, unknown> {
  const now = Date.now();
  const entries: Record<string, unknown[]> = {};
  ['DDD-444', 'TEST-001'].forEach((code, index) => {
    entries[code] = [{
      serverType: 'emby',
      serverName: '示例媒体服务器',
      serverUrl: 'https://media.example.test',
      serverId: 'demo-server',
      itemId: `demo-item-${index + 1}`,
      itemName: `${code} 示例影片`,
      path: `/media/${code}/${code}.mkv`,
      updatedAt: now,
      userData: {
        played: index === 0,
        positionTicks: index === 0 ? 0 : 1_200_000_000,
        runtimeTicks: 7_200_000_000,
        percent: index === 0 ? 100 : 35,
        lastPlayedAt: now - index * DAY_MS,
      },
    }];
  });
  return { entries, updatedAt: now };
}

/** 直写本机库（与 captureDesignShots 同一手法：扩展页同源打开 IndexedDB 写 visitedRecords）。 */
async function seedIndexedDb(context: BrowserContext, extensionId: string, records: Array<Record<string, unknown>>): Promise<void> {
  const page = await context.newPage();
  await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async (rows) => {
    const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
      const request = indexedDB.open('javdb_v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打开本机库失败'));
    });
    const db = await openDb();
    if (!db.objectStoreNames.contains('viewedRecords')) {
      const version = db.version;
      db.close();
      return { ok: false as const, reason: `本机库 v${version} 缺表 viewedRecords` };
    }
    try {
      const tx = db.transaction(['viewedRecords'], 'readwrite');
      for (const row of rows) tx.objectStore('viewedRecords').put(row);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('写入事务中止'));
        tx.onerror = () => reject(tx.error ?? new Error('写入事务出错'));
      });
    } finally {
      db.close();
    }
    return { ok: true as const };
  }, records);
  await page.close();
  if (!result.ok) throw new Error(`[captureContentScriptShots] 本机库灌数据失败：${result.reason}`);
}

type ShotOptions = {
  file: string;
  /** 目标元素（可多个，取并集）；给了它就按包围盒外扩 padding 裁剪，让浮层带着周边上下文一起入镜 */
  selector?: string;
  /** 外扩像素（四周同值） */
  padding?: number;
  /** 起拍前的等待（浮层动画 / 视频首帧） */
  settleMs?: number;
};

type Box = { x: number; y: number; width: number; height: number };

/** 元素计数：图没法用文字自证，随图一起记下页面上到底有几个东西。 */
async function evidenceCounts(page: Page, selectors: Record<string, string>): Promise<string> {
  const counts = await page.evaluate((map) => {
    const out: Record<string, number> = {};
    for (const [key, selector] of Object.entries(map)) {
      out[key] = document.querySelectorAll(selector).length;
    }
    return out;
  }, selectors);
  return Object.entries(counts).map(([key, value]) => `${key}=${value}`).join(' ');
}

async function describePng(filePath: string): Promise<string> {
  const [buffer, stat] = await Promise.all([fs.readFile(filePath), fs.stat(filePath)]);
  return `${filePath}\t${buffer.readUInt32BE(16)}x${buffer.readUInt32BE(20)}\t${stat.size} bytes`;
}

/** 多个元素的视口包围盒并集（元素都在视口内时才有意义）。 */
async function unionBox(page: Page, selector: string): Promise<Box | null> {
  const boxes = await page.evaluate((sel) => Array.from(document.querySelectorAll<HTMLElement>(sel))
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0)
    .map((rect) => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })), selector);
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

async function capture(page: Page, options: ShotOptions): Promise<string> {
  const filePath = path.join(OUT_DIR, options.file);
  await page.evaluate(async () => {
    await (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  });
  if (options.settleMs) await page.waitForTimeout(options.settleMs);

  let clip: Box | undefined;
  if (options.selector) {
    const first = page.locator(options.selector).first();
    await first.scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    const box = await unionBox(page, options.selector);
    if (!box) throw new Error(`[captureContentScriptShots] ${options.file}: 目标元素无包围盒 ${options.selector}`);
    const pad = options.padding ?? 16;
    const viewport = page.viewportSize() ?? VIEWPORT;
    const x = Math.max(0, Math.floor(box.x - pad));
    const y = Math.max(0, Math.floor(box.y - pad));
    clip = {
      x,
      y,
      width: Math.min(viewport.width - x, Math.ceil(box.width + pad * 2)),
      height: Math.min(viewport.height - y, Math.ceil(box.height + pad * 2)),
    };
  }

  await page.screenshot({
    path: filePath,
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    scale: 'device',
    ...(clip ? { clip } : {}),
  });
  return describePng(filePath);
}

/** 生成一段 3 秒本地 mp4：预览浮层要真有一帧画面，否则截出来是黑框。 */
async function ensureLocalPreviewVideo(targetPath: string): Promise<void> {
  try {
    await fs.access(targetPath);
    return;
  } catch {
    // 继续生成
  }
  await execFileP('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=12:duration=10',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    targetPath,
  ]);
}

/** 在评论区正文里划一段词（真实 Range 选区，浏览器自己会发 selectionchange）。 */
async function selectTextInComment(page: Page): Promise<string> {
  const selected = await page.evaluate(() => {
    const paragraph = document.querySelector('#reviews .review-item .content p');
    const textNode = paragraph?.firstChild;
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return '';
    const raw = (textNode.textContent ?? '').trim();
    const start = raw.indexOf('光影');
    const range = document.createRange();
    if (start >= 0) {
      range.setStart(textNode, start);
      range.setEnd(textNode, Math.min(raw.length, start + 6));
    } else {
      range.setStart(textNode, 0);
      range.setEnd(textNode, Math.min(6, raw.length));
    }
    const selection = window.getSelection();
    if (!selection) return '';
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return selection.toString();
  });
  return selected;
}

test.describe.configure({ mode: 'serial', timeout: 240_000 });

test('内容脚本界面实采（磁链面板 / 工具栏 / 列表徽标 / 划词速查 / 封面预览）', async ({}, testInfo) => {
  test.skip(!CAPTURE_ENABLED, '默认不跑：需要 JAVDB_CAPTURE_CS=1 显式开启（门禁零耗时）');
  await fs.mkdir(OUT_DIR, { recursive: true });

  const harnessOptions = resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(testInfo.outputPath('profile')),
    },
    process.cwd(),
  );
  const detailHtml = detailFixtureHtml();
  const listHtml = listFixtureHtml();
  const previewFile = path.resolve(testInfo.outputPath('preview.mp4'));
  await ensureLocalPreviewVideo(previewFile);
  const previewBuffer = await fs.readFile(previewFile);

  const context = await launchExtensionContext(harnessOptions, {
    headless: true,
    channel: 'chromium',
    extraArgs: ['--no-proxy-server', '--autoplay-policy=no-user-gesture-required'],
    contextOptions: { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
  });
  const shots: string[] = [];
  const skipped: string[] = [];
  const blockedHosts = new Set<string>();

  try {
    // 整场网络闸门：只放行夹具 origin 与回环，其余一律 abort（绝不出网）。
    await context.route(/^https?:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
      if (url.hostname === 'javdb.com') {
        const body = url.pathname.startsWith('/v/') ? detailHtml : listHtml;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
      }
      // 内置预览示例地址：喂本地生成的 mp4，让预览浮层有画面
      if (/BigBuckBunny\.mp4$/.test(url.pathname)) {
        return route.fulfill({ status: 200, contentType: 'video/mp4', body: previewBuffer });
      }
      blockedHosts.add(url.hostname);
      return route.abort();
    });

    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, {
      settings: buildSettings(),
      emby_library_state: seedEmbyLibraryState(),
    });
    await seedIndexedDb(context, extensionId, seedRecords());

    const page = await context.newPage();
    await page.setViewportSize(VIEWPORT);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // ---------- 详情页：顶部工具栏 / 磁链区面板 / 划词速查 ----------
    await page.goto(`${FIXTURE_ORIGIN}/v/AbC123`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-javdb-extension-injected', '1', { timeout: 30_000 });
    await expect(page.locator('.video-favorite-rating-container')).toHaveCount(1, { timeout: 30_000 });

    shots.push(`${await capture(page, {
      file: 'cs-detail-toolbar.png',
      selector: 'h2.title.is-4, .video-favorite-rating-container, .top-meta',
      padding: 18,
    })}\t${await evidenceCounts(page, {
      toolbar: '.video-favorite-rating-container',
      favoriteBtn: '.vfr-favorite-btn',
      stars: '.vfr-star-svg',
      magnetBar: '.jdb-magnet-meta-bar',
    })}`);

    // 磁链区：扩展在 idle 阶段（delay 4s）接管原生磁力行；再点「加载磁力资源」取统一样式结果
    await expect(page.locator('#magnets-content .jdb-magnet-row')).toHaveCount(4, { timeout: 60_000 });
    const manualButton = page.locator('#manual-magnet-search-btn');
    if (await manualButton.count()) {
      await manualButton.click();
      await expect(page.locator('#magnets-content .buttons .button').first()).toBeVisible({ timeout: 30_000 });
    }
    shots.push(`${await capture(page, {
      file: 'cs-magnet-panel.png',
      selector: '#magnets',
      padding: 20,
    })}\t${await evidenceCounts(page, {
      rows: '#magnets-content .jdb-magnet-row',
      copyButtons: '#magnets-content .buttons .button',
      sourceTags: '#magnets-content .jdb-magnet-source-tag',
      qualityTags: '#magnets-content .jdb-magnet-quality-tag',
    })}`);

    if (process.env.JAVDB_CAPTURE_CS_PROBE === '1') {
      const dump = await page.evaluate(() => ({
        nodes: Array.from(document.querySelectorAll<HTMLElement>('body *'))
          .filter((el) => /jdb|vfr|x-btn|status-action|custom-status|emby-library|mcqs/.test(el.className || ''))
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).replace(/\s+/g, '.')}`)
          .slice(0, 120),
      }));
      console.log('[capture-cs probe detail]', JSON.stringify(dump));
    }

    // 划词速查：评论区选 6 个字 → 选区末端出现 🔎 浮标
    // 选区必须落在视口内，否则浮标按「选区末端不在视口」被刻意隐藏（产品语义，不是缺陷）
    await page.locator('#reviews .review-item').first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const selected = await selectTextInComment(page);
    const quickFloat = page.locator('#jdb-magnet-comment-quick-search-float');
    if (selected.trim().length > 0) {
      try {
        await expect(quickFloat).toBeVisible({ timeout: 15_000 });
        shots.push(`${await capture(page, {
          file: 'cs-quick-search.png',
          selector: '#reviews .review-item, #jdb-magnet-comment-quick-search-float',
          padding: 40,
          settleMs: 250,
        })}\t${await evidenceCounts(page, {
          float: '#jdb-magnet-comment-quick-search-float',
          reviews: '#reviews .review-item',
        })}\tselection=${selected.replace(/\s+/g, '')}`);
      } catch (error) {
        skipped.push(`cs-quick-search.png\t划词浮标未出现：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    } else {
      skipped.push('cs-quick-search.png\t评论区夹具无可选文本节点');
    }

    // ---------- 列表页：卡片状态徽标 / 封面预览浮层 ----------
    await page.goto(`${FIXTURE_ORIGIN}/search`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveAttribute('data-javdb-extension-injected', '1', { timeout: 30_000 });
    await expect(page.locator('.movie-list .item .x-btn')).toHaveCount(8, { timeout: 40_000 });
    await expect(page.locator('.movie-list .item .custom-status-tag').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.movie-list .item .emby-library-status-tag').first()).toBeVisible({ timeout: 30_000 });

    shots.push(`${await capture(page, {
      file: 'cs-list-badges.png',
      selector: '.movie-list .item:nth-child(-n+4)',
      padding: 14,
    })}\t${await evidenceCounts(page, {
      cards: '.movie-list .item',
      xBtn: '.movie-list .item .x-btn',
      statusTags: '.movie-list .item .custom-status-tag',
      libraryTags: '.movie-list .item .emby-library-status-tag',
      statusActions: '.movie-list .item .jdb-list-status-action',
      favActions: '.movie-list .item .jdb-list-favorite-action',
    })}`);

    // 预览：hover 第一张卡封面 → 覆盖层出 video（内置示例地址本地喂 mp4）
    const firstCover = page.locator('.movie-list .item:nth-child(1) .cover').first();
    await firstCover.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    const coverBox = await firstCover.boundingBox();
    if (coverBox) {
      await page.mouse.move(coverBox.x + coverBox.width / 2, coverBox.y + coverBox.height / 2, { steps: 8 });
      const previewVideo = page.locator('.movie-list .item:nth-child(1) .x-preview video').first();
      try {
        await expect(previewVideo).toBeAttached({ timeout: 20_000 });
        await page.waitForFunction(() => {
          const video = document.querySelector<HTMLVideoElement>('.movie-list .item:nth-child(1) .x-preview video');
          return Boolean(video && video.readyState >= 2 && Number(getComputedStyle(video).opacity) > 0.5);
        }, undefined, { timeout: 20_000 });
        shots.push(`${await capture(page, {
          file: 'cs-preview.png',
          selector: '.movie-list .item:nth-child(-n+4)',
          padding: 14,
          settleMs: 400,
        })}\t${await evidenceCounts(page, {
          previewVideos: '.movie-list .x-preview video',
        })}`);
      } catch (error) {
        skipped.push(`cs-preview.png\t预览 video 未出画：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    } else {
      skipped.push('cs-preview.png\t首张卡封面无包围盒');
    }
  } finally {
    await context.close();
  }

  const report = [
    ...shots,
    ...skipped.map(item => `SKIP\t${item}`),
    `外部请求被阻断的主机（绝不出网）：${blockedHosts.size === 0 ? '无' : [...blockedHosts].join(', ')}`,
  ].join('\n');
  await fs.writeFile(path.join(OUT_DIR, 'capture-report.txt'), `${report}\n`, 'utf8');
  console.log(`[captureContentScriptShots]\n${report}`);
  expect(shots.length).toBeGreaterThan(0);
});

// ---------------------------------------------------------------------------
// javdb「整页实采」：给设计定稿做「嵌在真实详情页里」的底图
//
// 与上面那条用例的分工：上面出局部图（贴在面板上的参照），这里出整页图
// （导航条 / 标题区 / 信息表 / 工具栏 / 磁链区 / 评论区 全在）。
// 口径：视口 1920×1080、deviceScaleFactor=2、fullPage=true；同时把关键区块的
// 实际 getBoundingClientRect 打印出来（CSS px），供设计稿按真实像素定行高/间距。
// 默认不跑：JAVDB_CAPTURE_JAVDB=1 显式开启（门禁零耗时）。
//
// 四张图：
//   detail-full.png        刚注入完的详情页整页（原生磁力行已统一风格，未点「加载磁力资源」）
//   detail-magnet-open.png 点过「加载磁力资源」后的整页（统一结果行 + 复制/下载/推送115/推送OpenList）
//   detail-review-hover.png 评论区划词、速查浮标出现时的整页
//   list-full.png          列表页整页（8 张卡）
//   search-full.png        搜索结果页整页——本夹具与列表页共用一份 HTML（挂在 /search），
//                          所以与 list-full.png 像素一致，报告里会写明
// 演员页没有夹具（既有演员页用例走真机站点），按纪律不临时编假页，跳过并说明。
// ---------------------------------------------------------------------------

/** 整页底图输出目录：与局部图分开放，免得两批图混在一起。 */
const FULLPAGE_OUT_DIR = path.resolve(
  process.env.JAVDB_CAPTURE_JAVDB_OUT
    ?? path.join(process.cwd(), '..', 'JavdBviewed-UI', 'pen', 'images', 'ext-capture', 'javdb'),
);

/** 整页底图视口：与设计画布同口径 1920×1080。 */
const FULLPAGE_VIEWPORT = { width: 1920, height: 1080 } as const;

const FULLPAGE_ENABLED = process.env.JAVDB_CAPTURE_JAVDB === '1';

/** 详情页关键区块（回报里按这个顺序抄给设计稿）。 */
const DETAIL_REGIONS = [
  { label: '导航条', selector: 'nav.navbar .navbar-brand' },
  { label: '页面容器', selector: '.section > .container' },
  { label: '封面', selector: '.column-video-cover img.video-cover' },
  { label: '标题区', selector: 'h2.title.is-4' },
  { label: '工具栏', selector: '.video-favorite-rating-container' },
  { label: '信息表', selector: '.movie-panel-info' },
  { label: '信息表条目', selector: '.movie-panel-info .panel-block' },
  { label: '磁链区', selector: '#magnets' },
  { label: '磁链首行', selector: '#magnets-content .jdb-magnet-row' },
  { label: '磁链按钮行', selector: '#magnets-content .jdb-magnet-row .buttons' },
  { label: '评论区', selector: '#reviews' },
  { label: '评论条目', selector: '#reviews .review-item' },
] as const;

/** 列表页关键区块。 */
const LIST_REGIONS = [
  { label: '导航条', selector: 'nav.navbar .navbar-brand' },
  { label: '列表栅格', selector: '.movie-list' },
  { label: '首行卡片', selector: '.movie-list .item:nth-child(-n+4)' },
  { label: '末行卡片', selector: '.movie-list .item:nth-child(n+5)' },
] as const;

/**
 * 关键区块实测：视口坐标 + 文档坐标（含滚动偏移）+ 首元素文案。
 * 明确打印 CSS px（不受 deviceScaleFactor 影响），设计稿直接可用。
 */
async function collectRegionRects(
  page: Page,
  regions: ReadonlyArray<{ label: string; selector: string }>,
): Promise<string[]> {
  const rows = await page.evaluate((list) => {
    const round = (value: number): number => Math.round(value * 10) / 10;
    const { scrollX, scrollY } = window;
    return list.map(({ label, selector }) => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const boxes = nodes
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0);
      if (boxes.length === 0) {
        return { label, selector, count: nodes.length, viewport: null, document: null, text: '' };
      }
      const left = Math.min(...boxes.map((rect) => rect.left));
      const top = Math.min(...boxes.map((rect) => rect.top));
      const right = Math.max(...boxes.map((rect) => rect.right));
      const bottom = Math.max(...boxes.map((rect) => rect.bottom));
      const size = { width: round(right - left), height: round(bottom - top) };
      return {
        label,
        selector,
        count: nodes.length,
        viewport: { x: round(left), y: round(top), ...size },
        document: { x: round(left + scrollX), y: round(top + scrollY), ...size },
        text: (nodes[0]?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48),
      };
    });
  }, regions);

  return rows.map((row) => {
    const box = (value: { x: number; y: number; width: number; height: number } | null): string =>
      value ? `${value.x},${value.y} ${value.width}x${value.height}` : '无包围盒';
    return `RECT\t${row.label}\t${row.selector}\tcount=${row.count}`
      + `\tviewport=${box(row.viewport)}\tdoc=${box(row.document)}`
      + (row.text ? `\ttext=${row.text}` : '');
  });
}

/** 整页出图：压动画、藏滚动条（调用方先注入 FREEZE_CSS）、等字体，再 fullPage 截图。 */
async function captureFullPage(
  page: Page,
  file: string,
  options: { scrollToTop?: boolean } = {},
): Promise<string> {
  const filePath = path.join(FULLPAGE_OUT_DIR, file);
  // 默认回顶：rect 报告与裁切都按「未滚动」口径，省得两套坐标互相打脸。
  // 浮标那类 fixed 元素已在调用方钉成 absolute，回顶不会带走它；但也不需要回顶，故可关。
  if (options.scrollToTop !== false) await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(async () => {
    await (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  });
  await page.waitForTimeout(250);
  await page.screenshot({
    path: filePath,
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
    scale: 'device',
  });
  return describePng(filePath);
}

test.describe('javdb 整页实采（设计稿底图）', () => {
  test('详情页 / 磁链展开 / 评论区浮标 / 列表页整页 + 关键区块尺寸', async ({}, testInfo) => {
    test.skip(!FULLPAGE_ENABLED, '默认不跑：需要 JAVDB_CAPTURE_JAVDB=1 显式开启（门禁零耗时）');
    await fs.mkdir(FULLPAGE_OUT_DIR, { recursive: true });

    const detailHtml = detailFixtureHtml();
    const listHtml = listFixtureHtml();
    const report: string[] = [];
    const skipped: string[] = [];
    const blockedHosts = new Set<string>();

    /** 起一套「夹具站 + 扩展」环境；settings 由调用方给（OpenList 那套要单独种）。 */
    const launch = async (profileSuffix: string, settings: Record<string, unknown>) => {
      const harnessOptions = resolveExtensionHarnessOptions(
        {
          ...process.env,
          JAVDB_EXTENSION_USE_CHROME_DATA: '0',
          JAVDB_EXTENSION_PROFILE: path.resolve(testInfo.outputPath(profileSuffix)),
        },
        process.cwd(),
      );
      const context = await launchExtensionContext(harnessOptions, {
        headless: true,
        channel: 'chromium',
        extraArgs: ['--no-proxy-server'],
        contextOptions: { viewport: FULLPAGE_VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
      });
      // 同一道网络闸门：整场只放行夹具 origin 与回环，其余一律 abort（绝不出网）
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
        if (url.hostname === 'javdb.com') {
          const body = url.pathname.startsWith('/v/') ? detailHtml : listHtml;
          return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
        }
        blockedHosts.add(url.hostname);
        return route.abort();
      });

      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, {
        settings,
        emby_library_state: seedEmbyLibraryState(),
      });
      await seedIndexedDb(context, extensionId, seedRecords());

      const page = await context.newPage();
      await page.setViewportSize(FULLPAGE_VIEWPORT);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      return { context, page };
    };

    const openDetail = async (page: Page) => {
      await page.goto(`${FIXTURE_ORIGIN}/v/AbC123`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('data-javdb-extension-injected', '1', { timeout: 30_000 });
      // 注入完成信号：工具栏进来 + 磁链区已被接管为统一风格行（.jdb-* 类出现）
      await expect(page.locator('.video-favorite-rating-container')).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator('#magnets-content .jdb-magnet-row')).toHaveCount(4, { timeout: 60_000 });
      await expect(page.locator('#reviews .review-item')).toHaveCount(2, { timeout: 30_000 });
      // 压动画 + 藏滚动条：整页截图前必须做，否则右侧会留一条滚动条
      await page.addStyleTag({ content: FREEZE_CSS });
    };

    // ---------- 第一套环境：默认设置（OpenList 未配置）----------
    const base = await launch('profile-javdb-default', buildSettings());
    try {
      const { page } = base;
      await openDetail(page);

      const fullPath = await captureFullPage(page, 'detail-full.png');
      const metrics = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
      }));
      report.push(`${fullPath}\tpage=${metrics.viewportWidth}x${metrics.scrollHeight}`
        + `\tviewport=${FULLPAGE_VIEWPORT.width}x${FULLPAGE_VIEWPORT.height}`);
      report.push(...await collectRegionRects(page, DETAIL_REGIONS));
      report.push(...await collectRegionRects(page, [
        { label: '加载磁力资源按钮', selector: '#manual-magnet-search-btn' },
        { label: '推送OpenList按钮（未配置，预期0）', selector: '.openlist-push-btn' },
      ]));

      // ---------- 评论区划词浮标 ----------
      // 浮标是 position:fixed，且产品自己在 scroll / resize 时会重算甚至收回它——
      // 直接 fullPage 截图会拍到「浮标已被收回」的空评论区。做法：量好文档坐标后克隆
      // 一份同 id 的静态副本钉在 absolute 坐标上，原浮标隐掉；出完图再删副本。
      // 只动夹具页的 DOM，不碰产品代码。
      await page.locator('#reviews .review-item').first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      const selected = await selectTextInComment(page);
      const liveFloat = page.locator('#jdb-magnet-comment-quick-search-float');
      if (selected.trim().length > 0) {
        try {
          await expect(liveFloat).toBeVisible({ timeout: 15_000 });
          const anchor = await page.evaluate(() => {
            const live = document.getElementById('jdb-magnet-comment-quick-search-float');
            if (!live) return null;
            const rect = live.getBoundingClientRect();
            const docX = Math.round(rect.left + window.scrollX);
            const docY = Math.round(rect.top + window.scrollY);
            const clone = live.cloneNode(true) as HTMLElement;
            clone.setAttribute('data-capture-clone', '1');
            clone.style.position = 'absolute';
            clone.style.top = `${docY}px`;
            clone.style.left = `${docX}px`;
            clone.style.margin = '0';
            clone.hidden = false;
            document.body.appendChild(clone);
            // 原浮标既不显示也不参与布局：整页图里只留副本一份，位置固定死在选区末端
            live.hidden = true;
            live.style.display = 'none';
            return {
              x: docX,
              y: docY,
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              scrollY: window.scrollY,
            };
          });
          if (!anchor) throw new Error('浮标节点量不到包围盒');
          report.push(`${await captureFullPage(page, 'detail-review-hover.png')}`
            + `\tselection=${selected.replace(/\s+/g, '')}`
            + `\tfloatDocRect=${anchor.x},${anchor.y} ${anchor.width}x${anchor.height}`
            + `\tselectScrollY=${anchor.scrollY}`);
          report.push(...await collectRegionRects(page, [
            { label: '速查浮标（静态副本）', selector: '[data-capture-clone="1"]' },
            { label: '评论区', selector: '#reviews' },
          ]));
          await page.evaluate(() => {
            document.querySelectorAll('[data-capture-clone="1"]').forEach((node) => node.remove());
          });
        } catch (error) {
          skipped.push(`detail-review-hover.png\t划词浮标未出现：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
        }
      } else {
        skipped.push('detail-review-hover.png\t评论区夹具无可选文本节点');
      }

      // ---------- 列表页 / 搜索结果页整页 ----------
      await page.goto(`${FIXTURE_ORIGIN}/search`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('html')).toHaveAttribute('data-javdb-extension-injected', '1', { timeout: 30_000 });
      await expect(page.locator('.movie-list .item')).toHaveCount(8, { timeout: 30_000 });
      // 卡片增强落地信号：悬停按钮 + 状态徽标都在，说明不是「只有裸卡片」的空页
      await expect(page.locator('.movie-list .item .x-btn')).toHaveCount(8, { timeout: 40_000 });
      await expect(page.locator('.movie-list .item .custom-status-tag').first()).toBeVisible({ timeout: 30_000 });
      await page.addStyleTag({ content: FREEZE_CSS });

      const listPath = await captureFullPage(page, 'list-full.png');
      const listMetrics = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        scrollHeight: document.documentElement.scrollHeight,
      }));
      report.push(`${listPath}\tpage=${listMetrics.viewportWidth}x${listMetrics.scrollHeight}`
        + `\tviewport=${FULLPAGE_VIEWPORT.width}x${FULLPAGE_VIEWPORT.height}`);
      report.push(...await collectRegionRects(page, LIST_REGIONS));
      report.push(...await collectRegionRects(page, [
        { label: '首张卡片', selector: '.movie-list .item:nth-child(1)' },
        { label: '悬停按钮', selector: '.movie-list .item .x-btn' },
        { label: '状态徽标', selector: '.movie-list .item .custom-status-tag' },
        { label: 'Emby入库徽标', selector: '.movie-list .item .emby-library-status-tag' },
      ]));

      // 搜索结果页 = 同一份列表夹具（路由只区分 /v/ 与其余），如实再出一张
      const searchPath = await captureFullPage(page, 'search-full.png');
      report.push(`${searchPath}\tpage=${listMetrics.viewportWidth}x${listMetrics.scrollHeight}`
        + '\t与 list-full.png 同一份夹具 HTML（路由把 /search 与非 /v/ 路径都映射到列表页），像素一致');
    } finally {
      await base.context.close();
    }

    // ---------- 第二套环境：配好 OpenList，磁链区展开后带「推送 OpenList」按钮 ----------
    const openlistSettings = {
      ...buildSettings(),
      openlist: { baseUrl: 'http://127.0.0.1:5244', token: 'design-local', path: '/movies', tool: 'aria2' },
    };
    const opened = await launch('profile-javdb-openlist', openlistSettings);
    try {
      const { page } = opened;
      await openDetail(page);
      // 展开磁链区：点「加载磁力资源」，取回统一结果行（复制 / 下载 / 推送115 / 推送OpenList）
      const manualButton = page.locator('#manual-magnet-search-btn');
      if (await manualButton.count()) await manualButton.click();
      await expect(page.locator('#magnets-content .jdb-magnet-row .buttons .button').first())
        .toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#magnets-content .jdb-magnet-row')).toHaveCount(4, { timeout: 30_000 });
      await expect(page.locator('#magnets-content .openlist-push-btn')).toHaveCount(4, { timeout: 30_000 });
      await page.addStyleTag({ content: FREEZE_CSS });

      const openPath = await captureFullPage(page, 'detail-magnet-open.png');
      const metrics = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        scrollHeight: document.documentElement.scrollHeight,
      }));
      report.push(`${openPath}\tpage=${metrics.viewportWidth}x${metrics.scrollHeight}`
        + `\tviewport=${FULLPAGE_VIEWPORT.width}x${FULLPAGE_VIEWPORT.height}`);
      report.push(...await collectRegionRects(page, DETAIL_REGIONS));
      report.push(...await collectRegionRects(page, [
        { label: '推送OpenList按钮', selector: '.openlist-push-btn' },
        { label: '磁链全部按钮', selector: '#magnets-content .jdb-magnet-row .buttons .button' },
      ]));
    } finally {
      await opened.context.close();
    }

    skipped.push('actor-full.png\t本 spec 只有详情页/列表页两套夹具，无演员页夹具；既有演员页用例走真机站点（enhancementItemAudit-actor），按纪律不临时编假页，跳过');

    report.push(...skipped.map((item) => `SKIP\t${item}`));
    report.push(`外部请求被阻断的主机（绝不出网）：${blockedHosts.size === 0 ? '无' : [...blockedHosts].join(', ')}`);
    const text = report.join('\n');
    await fs.writeFile(path.join(FULLPAGE_OUT_DIR, 'javdb-fullpage-report.txt'), `${text}\n`, 'utf8');
    console.log(`[captureJavdbFullPage]\n${text}`);
    // 详情页 / 磁链展开 / 列表页 / 搜索结果页必须都出图；浮标那张允许 SKIP（有原因）
    expect(report.filter((line) => /\.png\b/.test(line) && !line.startsWith('SKIP')).length).toBeGreaterThanOrEqual(4);
  });
});
