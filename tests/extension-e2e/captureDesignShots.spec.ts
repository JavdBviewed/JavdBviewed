/**
 * @file captureDesignShots.spec.ts
 * @description 设计稿实采：真跑 MV3 扩展、灌入脱敏假数据，按 1440 视口整页抓 8 张真实界面图，
 *   供 JavdBviewed-UI 设计稿复现真实渐变/阴影/圆角/间距。默认不跑（门禁零耗时），
 *   需要时 JAVDB_CAPTURE_SHOTS=1 显式开启。
 * @module tests/extension-e2e
 *
 * 为什么要有这份实采：设计稿此前只有「文案层面的结构」，没有真实页面的视觉（尤其渐变），
 * 靠人照着描述重画必然走形。这里让界面对着自己出图，风格只能来自产品本身。
 *
 * 三条硬约束：
 * 1. 不碰产品代码：注入数据只走 chrome.storage.local 与 IndexedDB 直写（与既有 e2e 同一套种子手法），
 *    不新增消息、不改渲染路径；
 * 2. 脱敏：番号一律 ABC-123 这类假值，标题/演员/媒体服务器名全为「示例 xxx」，
 *    外站请求整场掐死（只放行本地 mock），图里不可能混进真实账号或真实站点内容；
 * 3. 可复跑：一条命令出图 + 尺寸/字节数清单，输出目录可用环境变量改。
 *    第一批 8 张：首页 / 番号库 / 媒体库 / 下载任务 / 报告 / 设置·增强 / 设置·搜索引擎 / 设置·数据同步；
 *    第二批 8 张：设置中心 / 设置·AI / 设置·隐私 / 设置·高级 / 数据同步总览 / 备份与恢复 / 日志 / 115 任务空态。
 */
import { test, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

/** 设计稿基线视口：1440 宽（与设计稿画布同宽）；高度只决定首屏，整页靠 fullPage 拉满。 */
const VIEWPORT = { width: 1440, height: 900 } as const;
/** 出图倍率：2（Retina）。渐变/阴影/圆角的边缘细节靠它才看得清；缩略对比时可按 2 倍图折半看。 */
const DEVICE_SCALE_FACTOR = 2;

const OUT_DIR = path.resolve(
  process.env.JAVDB_CAPTURE_OUT
    ?? path.join(process.cwd(), '..', 'JavdBviewed-UI', 'pen', 'images', 'ext-capture'),
);

/** OpenList 任务页的本地 mock 主机：整场只放行它，别的外站一律 abort。 */
const MOCK_HOST = 'openlist.example.test';

/** 截图前压平动画与滚动条抖动（只注入样式，不改产品代码）。 */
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
  #toast-container, .toast-container, .toast { display: none !important; }
`;

const DAY_MS = 24 * 60 * 60 * 1000;

function isoDay(offsetDays: number): string {
  const d = new Date(Date.now() - offsetDays * DAY_MS);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 6 条脱敏番号记录：状态/标签/收藏齐全，列表与统计都要有可看的东西。 */
function seedRecords(): Array<Record<string, unknown>> {
  const now = Date.now();
  const rows = [
    { code: 'ABC-123', status: 'viewed', tags: ['示例标签A', '剧情'], favorite: true, days: 1 },
    { code: 'DEF-456', status: 'want', tags: ['示例标签B'], favorite: false, days: 2 },
    { code: 'GHI-789', status: 'browsed', tags: ['示例标签A', '示例标签C'], favorite: false, days: 4 },
    { code: 'JKL-012', status: 'viewed', tags: ['示例标签B', '剧情'], favorite: true, days: 6 },
    { code: 'MNO-345', status: 'want', tags: ['示例标签C'], favorite: false, days: 9 },
    { code: 'PQR-678', status: 'viewed', tags: ['剧情'], favorite: false, days: 13 },
  ];
  return rows.map((row, index) => ({
    id: `design-shot-${index + 1}`,
    videoCode: row.code,
    title: `${row.code} 示例标题 ${index + 1}`,
    status: row.status,
    tags: row.tags,
    isFavorite: row.favorite,
    favoriteIndexed: row.favorite ? 1 : undefined,
    actors: [`示例演员${String.fromCharCode(65 + index)}`],
    duration: 110 + index * 5,
    rating: 4.2,
    releaseDate: isoDay(row.days + 20),
    createdAt: now - row.days * DAY_MS,
    updatedAt: now - Math.max(1, row.days - 1) * DAY_MS,
  }));
}

function seedActors(): Array<Record<string, unknown>> {
  const now = Date.now();
  return Array.from({ length: 6 }, (_, index) => ({
    id: `design-actor-${index + 1}`,
    name: `示例演员${String.fromCharCode(65 + index)}`,
    gender: 'female',
    category: index % 2 === 0 ? '单体' : '专属',
    blacklisted: false,
    avatarUrl: '',
    createdAt: now - (index + 2) * DAY_MS,
    updatedAt: now - (index + 1) * DAY_MS,
  }));
}

function seedNewWorks(): Array<Record<string, unknown>> {
  const now = Date.now();
  return Array.from({ length: 5 }, (_, index) => ({
    id: `design-newwork-${index + 1}`,
    actorId: `design-actor-${(index % 6) + 1}`,
    actorName: `示例演员${String.fromCharCode(65 + index)}`,
    videoCode: `NEW-${String(index + 1).padStart(3, '0')}`,
    title: `NEW-${String(index + 1).padStart(3, '0')} 示例新作`,
    releaseDate: isoDay(index + 1),
    discoveredAt: now - index * DAY_MS,
    status: 'new',
    isRead: index > 2,
  }));
}

/**
 * 4 份本地清单：收藏中心「本地清单」那一栏才不是空态。
 * 故意不给 `moviesCount` —— 这一批种子没有往清单里放影片，凭空写个「N 部」就是伪造数据；
 * 产品自己算不出来就显示不出数，图上没有那条 meta，正是纯种子的真实样子。
 */
function seedLists(): Array<Record<string, unknown>> {
  const now = Date.now();
  return ['示例清单 A', '示例清单 B', '示例清单 C', '示例清单 D'].map((name, index) => ({
    id: `design-list-${index + 1}`,
    name,
    type: 'local',
    source: 'local',
    createdAt: now - (index + 3) * DAY_MS,
    updatedAt: now - (index + 1) * DAY_MS,
  }));
}

/** 30 天浏览日统计：首页趋势/标签 Top 都读这张表。 */
function seedInsightsViews(): Array<Record<string, unknown>> {
  const tagPool = ['示例标签A', '示例标签B', '示例标签C', '剧情', '单体'];
  return Array.from({ length: 30 }, (_, index) => {
    const tags: Record<string, number> = {};
    tagPool.forEach((tag, tagIndex) => {
      tags[tag] = 1 + ((index + tagIndex * 3) % 7);
    });
    return { date: isoDay(29 - index), tags, status: 'final' };
  });
}

/** 3 份历史月报：报告页左栏历史上要真有条目，不是空态。 */
function seedInsightsReports(): Array<Record<string, unknown>> {
  return ['2026-10', '2026-09', '2026-08'].map((month, index) => ({
    month,
    period: { start: `${month}-01`, end: `${month}-28` },
    stats: {},
    html: `<!doctype html><html><body><h1 id="report-title">示例月报 ${month}</h1><p>本月观影结构示例数据。</p></body></html>`,
    createdAt: Date.now() - (index + 1) * 20 * DAY_MS,
    status: 'final',
    origin: 'ai',
    version: 'design-shot',
  }));
}

/** 媒体库本地索引：6 条，全部不带封面地址 —— 让产品自己画那层按番号取色的渐变兜底。 */
function seedEmbyLibraryState(): Record<string, unknown> {
  const now = Date.now();
  const codes = ['ABC-123', 'DEF-456', 'GHI-789', 'JKL-012', 'MNO-345', 'PQR-678'];
  const entries: Record<string, unknown[]> = {};
  codes.forEach((code, index) => {
    entries[code] = [{
      serverType: 'emby',
      serverName: '示例媒体服务器',
      serverUrl: 'https://media.example.test',
      serverId: 'design-server',
      itemId: `design-item-${index + 1}`,
      itemName: `${code} 示例影片`,
      path: `/media/${code}/${code}.mkv`,
      updatedAt: now,
      userData: {
        played: index % 3 === 0,
        positionTicks: index % 3 === 0 ? 0 : 1_200_000_000,
        runtimeTicks: 7_200_000_000,
        percent: index % 3 === 0 ? 100 : 35,
        lastPlayedAt: now - index * DAY_MS,
      },
    }];
  });
  return { entries, updatedAt: now };
}

/** chrome.storage.local 种子：设置项 + 媒体库索引。不含任何真实账号/站点凭据。 */
function seedStoragePayload(): Record<string, unknown> {
  return {
    settings: {
      theme: 'light',
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: {
        enabled: true,
        libraryEnabled: true,
        recognitionEnabled: false,
        libraryStatus: { enabled: true },
        mediaServers: [{
          id: 'design-server',
          type: 'emby',
          name: '示例媒体服务器',
          url: 'https://media.example.test',
          apiKey: 'design-only',
          userId: 'design-user',
          enabled: true,
        }],
      },
      actorSync: {
        enabled: true,
        requestInterval: 3,
        maxRetries: 1,
        urls: { collectionActors: 'https://example.test/users/collection_actors' },
      },
      dataSync: {
        requestInterval: 3,
        batchSize: 20,
        maxRetries: 3,
        urls: {
          wantWatch: 'https://example.test/users/want_watch_videos',
          watchedVideos: 'https://example.test/users/watched_videos',
          collectionActors: 'https://example.test/users/collection_actors',
        },
      },
      display: { hideViewed: false, hideBrowsed: false, hideVR: false, hideWant: false },
      userExperience: {
        enableListEnhancement: true,
        enableContentFilter: true,
        enableVideoPreview: true,
        enableActorPenetration: true,
        enableSuperRanking: true,
        enableHighQualityCover: true,
      },
      openlist: { baseUrl: `https://${MOCK_HOST}`, token: 'design-only-token', path: '/design', tool: 'SimpleHttp' },
      // 搜索引擎表换成 6 条示例条目：既让这张表有真实行可看（启用态、分类、编辑/删除/还原按钮齐全），
      // 又不把任何真实站点名与 URL 带进设计资产。出厂表不是「没存就补」，而是每次都按 id 合并，
      // 所以要连同 `searchEnginesRemovedBundledIds` 一起写：把出厂 15 条记为「用户已删」，
      // 表里才只剩示例条目（这也正是产品自己表达的「删掉的内置项不再补回」）。
      searchEngines: [
        { id: 'design-se-1', name: '示例搜索 A', icon: '', urlTemplate: 'https://search-a.example.test/?q={{ID}}', enabled: true, category: 'search' },
        { id: 'design-se-2', name: '示例搜索 B', icon: '', urlTemplate: 'https://search-b.example.test/search/{{ID}}', enabled: true, category: 'search' },
        { id: 'design-se-3', name: '示例搜索 C', icon: '', urlTemplate: 'https://search-c.example.test/?kw={{ID}}', enabled: false, category: 'search' },
        { id: 'design-se-4', name: '示例资源站 D', icon: '', urlTemplate: 'https://res-d.example.test/s/{{ID}}', enabled: true, category: 'resource' },
        { id: 'design-se-5', name: '示例资源站 E', icon: '', urlTemplate: 'https://res-e.example.test/search?q={{ID}}', enabled: true, category: 'resource' },
        { id: 'design-se-6', name: '示例字幕站 F', icon: '', urlTemplate: 'https://sub-f.example.test/?s={{ID}}', enabled: false, category: 'subtitle' },
      ],
      searchEnginesRemovedBundledIds: [
        'javdb', 'javbus', 'sehuatang', 'btsow', 'javlib', 'jable', 'missav',
        '123av', 'google', 'dmm', 'sukebei', 'subtitlecat', 'xunlei-subtitle', 'fc2ppvdb', 'fc2db',
      ],
    },
    emby_library_state: seedEmbyLibraryState(),
  };
}

type IdbSeedPayload = {
  records: Array<Record<string, unknown>>;
  actors: Array<Record<string, unknown>>;
  newWorks: Array<Record<string, unknown>>;
  insightsViews: Array<Record<string, unknown>>;
  insightsReports: Array<Record<string, unknown>>;
  /**
   * 可选：本地清单（收藏中心「本地清单」读的就是这张表）。
   * 不给就不碰 lists 表——前面的批次一行没改，出图口径不变。
   */
  lists?: Array<Record<string, unknown>>;
};

/**
 * 直写本机库（与 mediaScanHistory / sourceLibrarySeed 同一手法：页面侧开同源 IndexedDB）。
 * 只补不改，表缺就报清楚，不静默半灌。
 */
async function seedIndexedDb(page: Page, payload: IdbSeedPayload): Promise<void> {
  const result = await page.evaluate(async (data) => {
    const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
      const request = indexedDB.open('javdb_v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打开本机库失败'));
    });
    let db: IDBDatabase;
    try {
      db = await openDb();
    } catch (error) {
      return { ok: false as const, reason: `打开本机库失败：${String(error)}` };
    }
    const need = ['viewedRecords', 'actors', 'newWorks', 'insightsViews', 'insightsReports'];
    const stores = data.lists && data.lists.length ? [...need, 'lists'] : need;
    const missing = stores.filter((name) => !db.objectStoreNames.contains(name));
    if (missing.length) {
      const version = db.version;
      db.close();
      return { ok: false as const, reason: `本机库 v${version} 缺表：${missing.join(', ')}` };
    }
    try {
      const tx = db.transaction(stores, 'readwrite');
      for (const row of data.records) tx.objectStore('viewedRecords').put(row);
      for (const row of data.actors) tx.objectStore('actors').put(row);
      for (const row of data.newWorks) tx.objectStore('newWorks').put(row);
      for (const row of data.insightsViews) tx.objectStore('insightsViews').put(row);
      for (const row of data.insightsReports) tx.objectStore('insightsReports').put(row);
      for (const row of data.lists ?? []) tx.objectStore('lists').put(row);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('写入事务中止'));
        tx.onerror = () => reject(tx.error ?? new Error('写入事务出错'));
      });
    } finally {
      db.close();
    }
    return { ok: true as const };
  }, payload);

  if (!result.ok) {
    throw new Error(`[captureDesignShots] 本机库灌数据失败：${result.reason}`);
  }
}

/** 截图落地 + 量尺寸：像素宽高直接读 PNG 头，字节数取 stat，避免靠眼睛估。 */
async function captureFullPage(
  page: Page,
  filePath: string,
  keySelectors: Record<string, string> = {},
  keyBoxes: Record<string, string> = {},
  /**
   * 允许当成「终态」的未完成字样。
   * 默认三个词都不许出现；只有调用点能逐个点名放宽——例如 115 任务页在没有会话时，
   * 它的终态本身就是一句「加载失败 + 原因 + 重试」，那不是半成品，是这一页真实的样子。
   */
  allowedPendingWords: readonly string[] = [],
): Promise<string> {
  await page.evaluate(async () => {
    await (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  });
  await page.addStyleTag({ content: FREEZE_CSS });
  await page.waitForTimeout(300);
  // 半成品帧比空态更误导设计稿：还在「加载中…」就当场拒拍，不带病出图。
  const pending = await page.evaluate(() => {
    const words = ['加载中', '正在加载', '加载失败'];
    const hits: Array<{ word: string; selector: string; text: string }> = [];
    for (const element of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const own = (element.innerText ?? '').trim();
      if (!own || own.length > 40) continue;
      const word = words.find((candidate) => own.includes(candidate));
      if (!word) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      hits.push({
        word,
        selector: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}.${element.className}`.slice(0, 80),
        text: own.slice(0, 40),
      });
    }
    return hits;
  });
  const allowed = new Set(allowedPendingWords);
  const blocking = pending.filter((hit) => !allowed.has(hit.word)).slice(0, 5);
  if (blocking.length) {
    throw new Error(
      `[captureDesignShots] ${filePath} 拍摄时页面仍有未完成态：${JSON.stringify(blocking)}`,
    );
  }
  // 图没法用文字自证，元素计数就是它的证据：出图时一并记下页面里到底有多少东西。
  const counts = await page.evaluate((selectors) => {
    const result: Record<string, number> = {};
    for (const [key, selector] of Object.entries(selectors)) {
      result[key] = document.querySelectorAll(selector).length;
    }
    result.__scrollHeight = document.documentElement.scrollHeight;
    result.__viewportHeight = window.innerHeight;
    return result;
  }, keySelectors);
  const boxes = await page.evaluate((selectors) => {
    const result: Record<string, string> = {};
    for (const [key, selector] of Object.entries(selectors)) {
      const el = document.querySelector(selector);
      if (!el) {
        result[key] = '0x0';
        continue;
      }
      const rect = el.getBoundingClientRect();
      result[key] = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    }
    return result;
  }, keyBoxes);
  await page.screenshot({
    path: filePath,
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
    scale: 'device',
  });
  const size = await describePng(filePath);
  const evidence = [
    ...Object.entries(counts).map(([key, value]) => `${key}=${value}`),
    ...Object.entries(boxes).map(([key, value]) => `${key}:${value}`),
  ].join(' ');
  return `${size}\t${evidence}`;
}

async function describePng(filePath: string): Promise<string> {
  const [buffer, stat] = await Promise.all([fs.readFile(filePath), fs.stat(filePath)]);
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return `${filePath}\t${width}x${height}\t${stat.size} bytes`;
}

/** 打开一张截图用页面：固定视口、只放行本地 mock，其余外站请求一律掐掉。 */
async function openCapturePage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize(VIEWPORT);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return page;
}

/**
 * 先把整页滚到底再回顶：首页图表按「容器进入视口（含 200px 预缘）才渲染」节流，
 * 不滚到底，首屏之外那几张图会一直挂着「加载中...」，整页截图就会拍进灰罩。
 */
async function wakeLazyViews(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    const bottom = document.documentElement.scrollHeight;
    for (let y = 0; y <= bottom; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 200));
  });
}

/**
 * 等首页所有图表壳把「加载中」摘掉。g2plot 那条链是「3.5s 冷启动保护窗 → 空闲队列注入 →
 * 进视口才渲染」三段叠加，只滚一次可能还不够，所以边等边再唤醒；超时把现场摊开报出来，
 * 而不是给一张盖着灰罩的图。
 */
async function waitHomeChartsSettled(page: Page, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.locator('#tab-home .chart-loading-overlay').count() === 0) return;
    await wakeLazyViews(page);
    await page.waitForTimeout(1_000);
  }
  const diagnostics = await page.evaluate(() => ({
    g2plotLoaded: Boolean((window as unknown as { G2Plot?: unknown }).G2Plot),
    g2plotScripts: Array.from(document.querySelectorAll<HTMLScriptElement>('script[src*="g2plot"]')).map((script) => script.src),
    stillLoading: Array.from(document.querySelectorAll('#tab-home .chart-loading-overlay'))
      .map((node) => (node.parentElement as HTMLElement | null)?.id || (node.parentElement as HTMLElement | null)?.className || '?'),
    visibility: document.visibilityState,
  }));
  throw new Error(`[captureDesignShots] 首页图表 ${timeoutMs}ms 内没画完：${JSON.stringify(diagnostics)}`);
}

/**
 * 第二批那几页的种子：在第一批那套之上只补四件事，别的一律沿用，
 * 这样两批图里的设置项、示例搜索引擎、示例媒体服务器都是同一份，设计稿对照时不会打架。
 */
function seedFollowUpStoragePayload(): Record<string, unknown> {
  const base = seedStoragePayload() as { settings: Record<string, unknown> };
  const isoDaysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString();
  const now = Date.now();
  return {
    ...base,
    settings: {
      ...base.settings,
      // 设置·AI：字段填满才看得出表单的排版；地址与密钥全是示例域名的假值。
      ai: {
        enabled: true,
        apiUrl: 'https://ai.example.test',
        apiKey: 'sk-design-only-0000000000000000',
        selectedModel: 'example-large',
        temperature: 0.7,
        maxTokens: 2048,
        streamEnabled: true,
        systemPrompt: '你是一个有用的AI助手，请用中文回答问题。',
        timeout: 600,
        autoRetryEmpty: false,
        autoRetryMax: 2,
        errorRetryEnabled: true,
        errorRetryMax: 3,
      },
      // 设置·隐私：截图模式开、私密模式开但不要求密码（要密码会当场锁屏，那不是这一页的画），
      // 模糊区域只勾「内容库那几块」——导航栏/账号菜单那几块会把 Dashboard 自己的顶栏与侧栏糊掉。
      privacy: {
        screenshotMode: {
          enabled: true,
          contentPages: { enabled: true, sites: { javdb: true, javbus: true }, blurTitles: true, blurImages: true },
          autoBlurTrigger: 'tab-leave',
          blurIntensity: 7,
          protectedElements: [],
          blurAreas: ['video-library', 'actor-library', 'playlist-page', 'lists-page'],
          showEyeIcon: true,
          eyeIconPosition: 'top-right',
          temporaryViewDuration: 10,
        },
        privateMode: {
          enabled: true,
          requirePassword: false,
          passwordHash: '',
          passwordSalt: '',
          sessionTimeout: 30,
          idleTimeout: 30,
          lastVerified: 0,
          lockOnTabLeave: true,
          lockOnExtensionClose: true,
          restrictedFeatures: ['data-export', 'data-import'],
        },
        passwordRecovery: {
          securityQuestions: [],
          recoveryEmail: '',
          backupCode: 'EXAMPLE-BACKUP-CODE',
          backupCodeUsed: false,
          lastRecoveryAttempt: 0,
          recoveryAttemptCount: 0,
        },
      },
      // 设置·高级：只有「匿名使用情况统计」这一格是数据驱动的。
      telemetry: { enabled: true },
      // 备份与恢复：配好一份示例 WebDAV，「上次同步」才有字，预警条才不会一直挂着「尚未备份」。
      webdav: {
        activeConfigId: 'design-webdav',
        url: 'https://dav.example.test/remote.php/dav/files/示例用户/',
        username: '示例用户',
        password: 'design-only',
        warningDays: 7,
        lastSync: isoDaysAgo(2),
        configs: [{
          id: 'design-webdav',
          name: '示例 WebDAV',
          url: 'https://dav.example.test/remote.php/dav/files/示例用户/',
          username: '示例用户',
          password: 'design-only',
          provider: 'custom',
          createdAt: now - 30 * DAY_MS,
          updatedAt: now - 2 * DAY_MS,
          lastSync: isoDaysAgo(2),
        }],
      },
    },
    // 数据同步页的「同步记录」与各站「最近同步」读的就是这两个键。
    sync_history_v1: [
      {
        id: `${now - 3 * 3_600_000}-records-all`,
        kind: 'records',
        siteId: 'javdb',
        label: 'JavDB 已观看',
        startedAt: now - 3 * 3_600_000,
        finishedAt: now - 3 * 3_600_000 + 94_000,
        outcome: 'ok',
        message: '拉回 6 条已观看记录，2 条已在库里',
        syncedCount: 6,
        skippedCount: 2,
        errorCount: 0,
        progressPercent: 100,
        lastPage: 3,
      },
      {
        id: `${now - DAY_MS}-site-stripchat`,
        kind: 'site',
        siteId: 'stripchat',
        label: 'StripChat',
        startedAt: now - DAY_MS,
        finishedAt: now - DAY_MS + 41_000,
        outcome: 'ok',
        message: '关注页取到 3 位演员',
        syncedCount: 3,
        skippedCount: 0,
        errorCount: 0,
        progressPercent: 100,
        lastPage: 1,
      },
      {
        id: `${now - 2 * DAY_MS}-cloud-all`,
        kind: 'cloud',
        siteId: null,
        label: '云端同步',
        startedAt: now - 2 * DAY_MS,
        finishedAt: now - 2 * DAY_MS + 12_000,
        outcome: 'ok',
        message: '本机与云端核对完成，无冲突',
        syncedCount: 0,
        skippedCount: 0,
        errorCount: 0,
        progressPercent: 100,
        lastPage: null,
      },
      {
        id: `${now - 3 * DAY_MS}-records-all`,
        kind: 'records',
        siteId: 'javdb',
        label: 'JavDB 想看',
        startedAt: now - 3 * DAY_MS,
        finishedAt: now - 3 * DAY_MS + 26_000,
        outcome: 'failed',
        message: '第 2 页取不到：示例站点返回 521',
        syncedCount: 4,
        skippedCount: 1,
        errorCount: 1,
        progressPercent: 40,
        lastPage: 2,
      },
    ],
    site_last_sync_v1: {
      javdb: now - 3 * 3_600_000,
      stripchat: now - DAY_MS,
      javbus: now - 2 * DAY_MS,
    },
  };
}

/**
 * 第三批（设置中心剩余 10 个子页）的种子：在第二批那套之上只补三处，别的一律沿用。
 *
 * 1. `settings.webdav`：主开关与自动同步打开、两个示例备份端。
 *    第二批已经写了一份单配置的 WebDAV（备份页要用），这里覆盖成「两配置 + 已启用」——
 *    WebDAV 设置页的配置管理/同步设置/备份范围三段只有在启用后才不置灰，设计稿才有东西可看。
 * 2. `cloud_sync_settings_v1`：连接地址与设备名填好，账号留空。
 *    本机没有真实 Cloud 会话（也不该伪造），所以 Cloud 页如实呈现「未登录 + 登录表单」终态。
 * 3. `settings.routes` / `settings.networkAcceleration`：线路与加速代理换成 example.test，
 *    与搜索引擎表同一口径——真实站点域名不进设计资产。
 */
function seedSettingsRestStoragePayload(): Record<string, unknown> {
  const base = seedFollowUpStoragePayload() as { settings: Record<string, unknown> };
  const now = Date.now();
  const isoDaysAgo = (days: number): string => new Date(now - days * DAY_MS).toISOString();
  return {
    ...base,
    settings: {
      ...base.settings,
      // 设置·WebDAV：开关开着、两份示例备份端，其中一份是当前默认备份端。
      webdav: {
        enabled: true,
        autoSync: true,
        syncInterval: 30,
        retentionDays: 10,
        warningDays: 7,
        backupRange: {
          coreData: true,
          actorData: true,
          newWorksData: false,
          systemConfig: true,
          logsData: false,
        },
        configs: [
          {
            id: 'design-webdav-a',
            name: '示例备份端 A',
            url: 'https://dav-a.example.test/dav/design-backup/',
            username: 'design@example.test',
            password: 'design-only',
            provider: 'custom',
            createdAt: now - 30 * DAY_MS,
            updatedAt: now - DAY_MS,
            lastSync: isoDaysAgo(2),
          },
          {
            id: 'design-webdav-b',
            name: '示例备份端 B',
            url: 'https://dav-b.example.test/remote.php/dav/files/示例用户/',
            username: '示例用户',
            password: 'design-only',
            provider: 'custom',
            createdAt: now - 12 * DAY_MS,
            updatedAt: now - 4 * DAY_MS,
            lastSync: null,
          },
        ],
        activeConfigId: 'design-webdav-a',
        url: 'https://dav-a.example.test/dav/design-backup/',
        username: 'design@example.test',
        password: 'design-only',
        lastSync: isoDaysAgo(2),
        clientId: 'design-client-0001',
        deviceLabel: '示例浏览器',
      },
      // 线路管理：三个站点类型都给 example.test 线路（主线路 + 两条备用，其一禁用未适配），
      // 这样「首选/已禁用/未适配」三种徽章在同一张图里都能看到。
      routes: {
        javdb: {
          primary: 'https://javdb.example.test',
          preferredUrl: 'https://javdb.example.test',
          alternatives: [
            { url: 'https://mirror-a.example.test', enabled: true, description: '备用线路1', addedAt: now - 8 * DAY_MS },
            { url: 'https://mirror-b.example.test', enabled: true, description: '备用线路2', addedAt: now - 5 * DAY_MS },
            { url: 'https://mirror-c.example.test', enabled: false, adapted: false, description: '备用线路3', addedAt: now - 2 * DAY_MS },
          ],
          updatedAt: now - 2 * DAY_MS,
        },
        javbus: {
          primary: 'https://javbus.example.test',
          alternatives: [
            { url: 'https://javbus-mirror.example.test', enabled: true, description: '备用线路1', addedAt: now - 6 * DAY_MS },
          ],
          updatedAt: now - 6 * DAY_MS,
        },
        missav: {
          primary: 'https://missav.example.test',
          alternatives: [],
          updatedAt: now - 9 * DAY_MS,
        },
      },
      // 线路管理·网络加速：选「自定义代理」，自定义地址那一格才有值可看。
      networkAcceleration: {
        github: {
          enabled: true,
          proxyService: 'custom',
          customProxyUrl: 'https://gh-proxy.example.test/',
        },
      },
    },
    // Cloud 连接配置（键名由 cloudSettingsStorage 定，存在 chrome.storage.local 顶层）。
    // 账号密码留空 = 未登录；不伪造会话。
    cloud_sync_settings_v1: {
      baseUrl: 'https://cloud.example.test',
      deviceLabel: '示例浏览器',
      accountIdentifier: '',
      accountPassword: '',
      deviceId: 'design-client-0001',
      updatedAt: now,
    },
    // 新作品设置的存储键是 new_works_config（不是 settings.newWorks），
    // 打开自动检查，参数填成人会填的样子，表单才不是一整屏默认灰值。
    new_works_config: {
      autoCheckEnabled: true,
      checkInterval: 12,
      requestInterval: 3,
      concurrency: 2,
      showActorPageScanButton: true,
      filters: {
        excludeViewed: true,
        excludeBrowsed: true,
        excludeWant: false,
        excludeAR: false,
        dateRange: 3,
        categoryFilters: [],
        categoryBlackFilters: [],
        applyContentFilter: true,
      },
      maxWorksPerCheck: 100,
      autoCleanup: true,
      cleanupDays: 30,
    },
  };
}

/**
 * 日志页的假日志：等级/类别/详细数据都铺开，筛选条与「详细数据」折叠才有东西可看。
 * 文案全部是示例内容，不含任何真实番号或站点。
 */
function seedLogs(): Array<Record<string, unknown>> {
  const now = Date.now();
  const rows: Array<{ level: string; message: string; category: string; source?: string; data?: unknown }> = [
    { level: 'INFO', message: '数据同步完成：示例站点已观看 6 条入库', category: 'SYNC', data: { synced: 6, skipped: 2, pages: 3 } },
    { level: 'INFO', message: '演员库批量写入完成：新增 6 位示例演员', category: 'ACTOR', data: { inserted: 6, updated: 0 } },
    { level: 'DEBUG', message: '首页图表容器已进入视口，开始绘制', category: 'GENERAL' },
    { level: 'WARN', message: '示例媒体服务器响应偏慢：1.8s 才返回库清单', category: 'GENERAL', data: { elapsedMs: 1800 } },
    { level: 'INFO', message: '115 网盘离线任务刷新：取到 2 条进行中', category: 'DRIVE115', source: 'DRIVE115', data: { undone: 2, done: 1 } },
    { level: 'ERROR', message: '示例搜索接口返回 521，已按失败记一次', category: 'GENERAL', data: { status: 521, url: 'https://search-a.example.test/?q=ABC-123' } },
    { level: 'INFO', message: 'WebDAV 备份上传完成：example-backup.zip', category: 'GENERAL', data: { bytes: 1_048_576, files: 12 } },
    { level: 'DEBUG', message: '本机库 v14 迁移检查通过，表齐全', category: 'DB' },
    { level: 'INFO', message: '磁力推送成功：ABC-123 已送入 115 离线下载', category: 'MAGNET', data: { videoCode: 'ABC-123', target: '示例目录' } },
    { level: 'WARN', message: 'AI 连接测试未开始：示例 API 地址未授权', category: 'AI' },
    { level: 'INFO', message: '设置已保存：示例搜索引擎表 6 条', category: 'SETTINGS', data: { engines: 6 } },
    { level: 'DEBUG', message: '内容脚本已在本页注入：站点头像占位已就绪', category: 'CONTENT' },
  ];
  return rows.map((row, index) => {
    const ms = now - index * 43 * 60_000;
    return {
      timestamp: new Date(ms).toISOString(),
      timestampMs: ms,
      timestampISO: new Date(ms).toISOString(),
      level: row.level,
      message: row.message,
      source: row.source ?? 'GENERAL',
      category: row.category,
      ...(row.data ? { data: row.data } : {}),
    };
  });
}

/**
 * 直写本机库的 logs 表（自增主键，不给 id）。
 * 与 seedIndexedDb 同一手法：缺表就报清楚，不静默半灌。
 */
async function seedIndexedDbLogs(page: Page, entries: Array<Record<string, unknown>>): Promise<void> {
  const result = await page.evaluate(async (rows) => {
    const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
      const request = indexedDB.open('javdb_v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打开本机库失败'));
    });
    let db: IDBDatabase;
    try {
      db = await openDb();
    } catch (error) {
      return { ok: false as const, reason: `打开本机库失败：${String(error)}` };
    }
    if (!db.objectStoreNames.contains('logs')) {
      const version = db.version;
      db.close();
      return { ok: false as const, reason: `本机库 v${version} 缺表：logs` };
    }
    try {
      const tx = db.transaction('logs', 'readwrite');
      for (const row of rows) tx.objectStore('logs').put(row);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('写入事务中止'));
        tx.onerror = () => reject(tx.error ?? new Error('写入事务出错'));
      });
    } finally {
      db.close();
    }
    return { ok: true as const };
  }, entries);

  if (!result.ok) {
    throw new Error(`[captureDesignShots] 日志表灌数据失败：${result.reason}`);
  }
}

test.describe('设计稿实采 · 扩展真实界面整页截图', () => {
  test.skip(
    process.env.JAVDB_CAPTURE_SHOTS !== '1',
    '设计稿实采用例：需要 JAVDB_CAPTURE_SHOTS=1 显式开启，默认不进门禁',
  );

  test('captures the eight dashboard screens with seeded data', async ({}, testInfo) => {
    test.setTimeout(300_000);
    await fs.mkdir(OUT_DIR, { recursive: true });

    // OpenList 任务页的本地 mock：返回两条下载中/已完成的假任务，名字全为重命名的示例值。
    const mockServer: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1`);
      res.setHeader('Content-Type', 'application/json');
      let data: unknown = null;
      if (url.pathname.endsWith('/public/settings')) data = { version: 'design-mock' };
      if (url.pathname.endsWith('/offline_download/undone')) {
        data = [
          { id: 'design-download-1', name: '示例任务一.mkv', state: 1, progress: 42, status: 'Downloading' },
          { id: 'design-download-2', name: '示例任务二.mkv', state: 1, progress: 8, status: 'Downloading' },
        ];
      }
      if (url.pathname.endsWith('/offline_download/done')) {
        data = [{ id: 'design-download-3', name: '示例任务三.mkv', state: 2, progress: 100, status: 'Done' }];
      }
      if (url.pathname.endsWith('/offline_download_transfer/done')) {
        data = [{ id: 'design-transfer-1', name: '示例任务四.mkv', state: 7, progress: 100 }];
      }
      res.end(JSON.stringify({ code: 200, data }));
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockAddress = mockServer.address();
    if (!mockAddress || typeof mockAddress === 'string') {
      throw new Error('[captureDesignShots] mock 服务未拿到端口');
    }
    const mockOrigin = `http://127.0.0.1:${mockAddress.port}`;

    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    try {
      // 只放行本地 mock 与回环地址；任何真实外站请求直接 abort，保证图里没有外部内容。
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === MOCK_HOST) {
          const proxied = new URL(url.pathname + url.search, mockOrigin);
          const response = await fetch(proxied, { method: route.request().method() });
          const body = await response.text();
          await route.fulfill({
            status: response.status,
            headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
            body,
          });
          return;
        }
        if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
          await route.continue();
          return;
        }
        await route.abort();
      });

      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedStoragePayload());

      const page = await openCapturePage(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        // 图表渲染带「页面可见」门禁，后台标签页会一直停在加载态。
        await page.bringToFront();
      };

      // 首屏先让扩展把库建出来（v14 迁移跑完），再直写种子，刷新后数据才进页面。
      await go('tab-home');
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await seedIndexedDb(page, {
        records: seedRecords(),
        actors: seedActors(),
        newWorks: seedNewWorks(),
        insightsViews: seedInsightsViews(),
        insightsReports: seedInsightsReports(),
      });

      // 1. 首页总览
      await go('tab-home');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#homeHeroTotal')).not.toHaveText(/^0$/, { timeout: 30_000 });
      await expect(page.locator('#homeRecordsTrend .chart-card-body canvas, #homeRecordsTrend .chart-card-body svg').first()).toBeVisible({ timeout: 30_000 });
      // 状态分布与标签 Top 走 g2plot，且首访有 3.5s 冷启动保护窗 + 「进视口才渲染」节流：
      // 等所有图表壳把 loading 摘掉，抢跑就是一屏灰罩（第一次跑就撞上了）。
      await waitHomeChartsSettled(page);
      // 趋势三张走 echarts(svg)，状态分布/标签 Top 走 g2plot(canvas)：两种壳都要有东西画出来。
      await expect(page.locator('#homeStatusDonut .chart-card-body > *').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#homeTagsTop .chart-card-body > *').first()).toBeVisible({ timeout: 30_000 });
      const homePath = path.join(OUT_DIR, 'home-overview.png');
      report.push(await captureFullPage(
        page,
        homePath,
        {
          chartSvgs: '#tab-home .chart-card svg',
          chartPaths: '#tab-home .chart-card svg path',
          stats: '#tab-home [data-stat]',
        },
        {
          recordsTrend: '#homeRecordsTrend .chart-card-body',
          statusDonut: '#homeStatusDonut .chart-card-body',
          tagsTop: '#homeTagsTop .chart-card-body',
        },
      ));

      // 2. 信息库 · 番号库
      await go('tab-records');
      await expect(page.locator('#searchResultCount')).toContainText(/共\s*\d+\s*条记录|找到\s*\d+\s*个结果/, { timeout: 30_000 });
      await expect(page.locator('#videoList .video-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#videoList .video-item').count()).toBeGreaterThanOrEqual(6);
      const recordsPath = path.join(OUT_DIR, 'library-records.png');
      report.push(await captureFullPage(page, recordsPath, {
        records: '#videoList .video-item',
        stats: '#recordsStatsContainer > *',
      }));

      // 3. 媒体库（封面走产品自身的按番号取色渐变兜底）
      await go('tab-media');
      await expect(page.locator('[data-media-page]')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('.ml-card').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('.ml-card').count()).toBeGreaterThanOrEqual(6);
      const mediaPath = path.join(OUT_DIR, 'library-media.png');
      report.push(await captureFullPage(page, mediaPath, {
        cards: '.ml-card',
        hero: '.ml-hero',
      }));

      // 4. 任务与备份 · 下载任务（OpenList 页签 + 本地 mock 任务）
      await go('tab-drive115-tasks/openlist');
      const openListPanel = page.getByRole('region', { name: 'OpenList 下载任务' });
      await expect(openListPanel).toContainText('示例任务一', { timeout: 30_000 });
      await expect(openListPanel).toContainText('42%');
      const tasksPath = path.join(OUT_DIR, 'tasks.png');
      report.push(await captureFullPage(page, tasksPath, {
        tasks: '#downloadTasksOpenListPanel [role="row"], #downloadTasksOpenListPanel li, #downloadTasksOpenListPanel article',
      }));

      // 5. 报告与日志 · 报告
      await go('tab-insights');
      await expect(page.locator('#insights-history-list .history-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#insights-history-list .history-item').count()).toBeGreaterThanOrEqual(3);
      const reportsPath = path.join(OUT_DIR, 'reports.png');
      // 右栏预览区若不是空的，设计稿照抄时就不能把它画成一块白板：先量出它到底有没有字。
      const previewTextLength = await page.evaluate(() => {
        const frame = document.querySelector<HTMLIFrameElement>('#insights-preview');
        return frame?.contentDocument?.body?.innerText?.trim().length ?? -1;
      });
      report.push(`${await captureFullPage(page, reportsPath, {
        history: '#insights-history-list .history-item',
      })}\tpreviewTextLen=${previewTextLength}`);

      // 6. 设置 · 增强（功能树 + 舞台卡；选中「内容过滤」让子设置常驻展开）
      await go('tab-settings/enhancement-settings');
      await expect(page.locator('[data-enh-tree-slug]').first()).toBeVisible({ timeout: 30_000 });
      const contentFilterRow = page.locator('[data-enh-tree-slug="content-filter"]');
      await contentFilterRow.click();
      await expect(contentFilterRow).toHaveClass(/is-selected/);
      await expect(page.locator('[data-enhancement-feature="内容过滤"]').locator('.enhancement-feature-card__details')).toBeVisible({ timeout: 30_000 });
      const enhancementPath = path.join(OUT_DIR, 'settings-enhancement.png');
      report.push(await captureFullPage(page, enhancementPath, {
        treeRows: '[data-enh-tree-slug]',
        stageCards: '[data-enhancement-feature]',
      }));

      // 7. 设置 · 搜索引擎（列表由出厂表填充，无账号信息）
      await go('tab-settings/search-engine-settings');
      await expect(page.locator('#search-engine-settings [data-engine-id]').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#search-engine-settings [data-engine-id]').count()).toBeGreaterThanOrEqual(5);
      const searchEnginePath = path.join(OUT_DIR, 'settings-search-engine.png');
      report.push(await captureFullPage(page, searchEnginePath, {
        engines: '#search-engine-settings [data-engine-id]',
      }));

      // 8. 数据同步 · 同步设置（已并入数据同步页，深链自动展开）
      await go('tab-tasks-sync/settings');
      await expect(page.locator('#sync-settings-body')).toBeVisible({ timeout: 30_000 });
      await page.locator('[data-sync-settings-group="addresses"]').click();
      await expect(page.locator('#dataSyncWantWatchUrl')).toHaveValue(/example\.test\/users\/want_watch_videos/, { timeout: 30_000 });
      await expect(page.locator('#actorSyncEnabled')).toBeChecked();
      const syncSettingsPath = path.join(OUT_DIR, 'settings-data-sync.png');
      report.push(await captureFullPage(page, syncSettingsPath, {
        fields: '#sync-settings-card input, #sync-settings-card select',
      }));

      console.log(`\n[captureDesignShots] 出图目录：${OUT_DIR}`);
      report.forEach((line) => console.log(`[captureDesignShots] ${line}`));
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  /**
   * 第二批：设计稿还缺的 8 页。种子、视口、倍率、网络封锁全部与第一批同一套，
   * 只多灌「设置·AI / 设置·隐私 / 设置·高级 / WebDAV / 同步记录 / 日志」这几格假数据。
   */
  test('captures settings subpages, sync, backup, logs and 115 tasks with seeded data', async ({}, testInfo) => {
    test.setTimeout(420_000);
    await fs.mkdir(OUT_DIR, { recursive: true });

    // 与第一批同一个本地 mock：设置里的 OpenList 地址指着它，页面预取时不会跑去真实外网。
    const mockServer: Server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1`);
      res.setHeader('Content-Type', 'application/json');
      let data: unknown = null;
      if (url.pathname.endsWith('/public/settings')) data = { version: 'design-mock' };
      if (url.pathname.endsWith('/offline_download/undone')) {
        data = [
          { id: 'design-download-1', name: '示例任务一.mkv', state: 1, progress: 42, status: 'Downloading' },
          { id: 'design-download-2', name: '示例任务二.mkv', state: 1, progress: 8, status: 'Downloading' },
        ];
      }
      if (url.pathname.endsWith('/offline_download/done')) {
        data = [{ id: 'design-download-3', name: '示例任务三.mkv', state: 2, progress: 100, status: 'Done' }];
      }
      res.end(JSON.stringify({ code: 200, data }));
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const mockAddress = mockServer.address();
    if (!mockAddress || typeof mockAddress === 'string') {
      throw new Error('[captureDesignShots] mock 服务未拿到端口');
    }
    const mockOrigin = `http://127.0.0.1:${mockAddress.port}`;

    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile-2'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    try {
      await context.route(/^https?:\/\//, async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === MOCK_HOST) {
          const proxied = new URL(url.pathname + url.search, mockOrigin);
          const response = await fetch(proxied, { method: route.request().method() });
          const body = await response.text();
          await route.fulfill({
            status: response.status,
            headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
            body,
          });
          return;
        }
        if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
          await route.continue();
          return;
        }
        await route.abort();
      });

      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedFollowUpStoragePayload());

      const page = await openCapturePage(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        await page.bringToFront();
      };

      // 先让扩展把库建出来（v14 迁移跑完），再直写种子，刷新后数据才进页面。
      await go('tab-home');
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await seedIndexedDb(page, {
        records: seedRecords(),
        actors: seedActors(),
        newWorks: seedNewWorks(),
        insightsViews: seedInsightsViews(),
        insightsReports: seedInsightsReports(),
      });
      await seedIndexedDbLogs(page, seedLogs());

      // 1. 设置中心（卡片式导航）：第一批已出「同步设置」那张，这里不重复抓同页。
      await go('tab-settings');
      // 设置首页由 React 入口页画（`.si-page` 那张网格），不是 partial 里那排静态卡。
      await expect(page.locator('.si-grid .si-card').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('.si-grid .si-card').count()).toBeGreaterThanOrEqual(14);
      const settingsIndexPath = path.join(OUT_DIR, 'settings-index.png');
      report.push(await captureFullPage(page, settingsIndexPath, {
        cards: '.si-grid .si-card',
        searchHost: '.si-search-host',
      }));

      // 2. 设置 · AI（表单值全部来自种子里的示例地址与假密钥）
      await go('tab-settings/ai-settings');
      await expect(page.locator('#ai-settings')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#aiApiUrl')).toHaveValue(/ai\.example\.test/, { timeout: 30_000 });
      const settingsAiPath = path.join(OUT_DIR, 'settings-ai.png');
      report.push(await captureFullPage(page, settingsAiPath, {
        sections: '#ai-settings [data-ui-pattern="setting-section"]',
        inputs: '#ai-settings input, #ai-settings select, #ai-settings textarea',
      }));

      // 3. 设置 · 隐私保护（截图模式开、私密模式开；模糊区域只落在内容库那几块，
      //    等一会儿让「初始化后应用模糊」这一步先跑完，拍的是终态而不是半途）
      await go('tab-settings/privacy-settings');
      await expect(page.locator('#privacy-settings')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#screenshotModeEnabled')).toBeChecked({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      const settingsPrivacyPath = path.join(OUT_DIR, 'settings-privacy.png');
      const privacyBlurred = await page.evaluate(() => ({
        inside: document.querySelectorAll('#privacy-settings .privacy-blur').length,
        global: document.querySelectorAll('.privacy-blur').length,
      }));
      report.push(`${await captureFullPage(page, settingsPrivacyPath, {
        sections: '#privacy-settings [data-ui-pattern="setting-section"]',
        toggles: '#privacy-settings input[type="checkbox"]',
      })}\tprivacyBlurredInside=${privacyBlurred.inside}\tprivacyBlurredGlobal=${privacyBlurred.global}\tblurIntensity=${await page.locator('#blurIntensity').inputValue()}`);
      if (privacyBlurred.inside > 0) {
        throw new Error(`[captureDesignShots] 隐私页自身被模糊了 ${privacyBlurred.inside} 处，这张图作废`);
      }

      // 4. 设置 · 高级配置（原始配置工作台 + 三张工具卡）
      await go('tab-settings/advanced-settings');
      await expect(page.locator('#advanced-settings')).toBeVisible({ timeout: 30_000 });
      // 这一页也是 React 全页：可点的三枚在工作台里，「全局操作」并进同页的下半段。
      await expect(page.locator('#viewJsonBtn')).toBeVisible();
      await expect(page.locator('#global-actions')).toBeVisible();
      const settingsAdvancedPath = path.join(OUT_DIR, 'settings-advanced.png');
      report.push(await captureFullPage(page, settingsAdvancedPath, {
        sections: '#advanced-settings [data-ui-pattern="setting-section"]',
        buttons: '#advanced-settings button, #global-actions button',
      }));

      // 5. 任务与备份 · 数据同步（站点总览：站点卡 + 今天 + 同步记录，都来自种子）
      await go('tab-sync');
      await expect(page.locator('#sync-site-overview .sync-site-nav-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#sync-site-overview .sync-site-nav-item').count()).toBeGreaterThanOrEqual(3);
      await expect.poll(async () => page.locator('#sync-history .sync-history-row').count()).toBeGreaterThanOrEqual(4, { timeout: 30_000 });
      const syncOverviewPath = path.join(OUT_DIR, 'sync-overview.png');
      report.push(await captureFullPage(page, syncOverviewPath, {
        siteCards: '#sync-site-overview .sync-site-nav-item',
        todayMetrics: '#sync-site-overview .sync-metric',
        historyRows: '#sync-history .sync-history-row',
      }));

      // 6. 任务与备份 · 备份与恢复（本地导出 + WebDAV 两段，上次同步有真实时刻）
      await go('tab-backup');
      await expect(page.locator('.backup-page')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#lastSyncTime')).not.toHaveText(/^从未$/, { timeout: 30_000 });
      const backupPath = path.join(OUT_DIR, 'backup.png');
      report.push(`${await captureFullPage(page, backupPath, {
        sections: '.backup-section',
        actionButtons: '.backup-action-btn',
      })}\tlastSync=${(await page.locator('#lastSyncTime').innerText()).trim()}`);

      // 7. 报告与日志 · 日志（12 条假日志：等级/类别/详细数据齐）
      await go('tab-logs');
      await expect(page.locator('#tab-logs .log-entry').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#tab-logs .log-entry').count()).toBeGreaterThanOrEqual(8);
      const logsPath = path.join(OUT_DIR, 'logs.png');
      // 种子里那条「数据同步完成」必须真出现在表里，否则这张图只是应用自己写的日志，不是灌过的数据。
      await expect(page.locator('#tab-logs .log-entry').filter({ hasText: '数据同步完成：示例站点已观看 6 条入库' }).first()).toBeVisible({ timeout: 15_000 });
      report.push(await captureFullPage(page, logsPath, {
        logEntries: '#tab-logs .log-entry',
        levelBadges: '#tab-logs .log-level-badge',
      }));

      // 8. 任务与备份 · 下载任务（115 页签）：本机没有 115 会话。
      //    这一页没有会话时画的不是「暂无下载任务」，而是「加载失败 + 原因 + 重试」
      //    （drive115Tasks.ts 的 showError 只走这一条路），所以文件名照实际状态写成 nosession，
      //    免得设计稿把它当成空态照抄。
      await go('tab-drive115-tasks/115');
      await expect(page.locator('#downloadTasks115Tab')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
      await expect(page.locator('#downloadTasks115Panel .error-state')).toBeVisible({ timeout: 45_000 });
      const drive115ErrorText = (await page.locator('#downloadTasks115Panel .error-state p').innerText()).trim();
      const drive115Path = path.join(OUT_DIR, 'drive115-nosession.png');
      report.push(`${await captureFullPage(page, drive115Path, {
        errorBlocks: '#downloadTasks115Panel .error-state',
        stats: '#drive115TasksStatsContainer > *',
      }, {}, ['加载失败'])}\tstate=nosession\treason=${drive115ErrorText}`);

      console.log(`\n[captureDesignShots] 第二批出图目录：${OUT_DIR}`);
      report.forEach((line) => console.log(`[captureDesignShots] ${line}`));
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});

/* ==========================================================================
   第三代：1920×1080（1080P 显示器口径）
   ==========================================================================
   为什么还要再采一遍：用户的实际显示器是 1920×1080，而上面两批是按 1440 宽采的。
   产品里 `.dashboard-container` 写着 `width: calc(100% - 32px); max-width: 1800px`，
   1440 视口下容器只有 1408 宽，那条 1800 的上限根本没被碰到；1920 视口下才真正落到
   1800 并左右各留 60 —— 于是「容器内可用宽度 / 卡片实际宽度 / 左栏占比」三种比例
   在两种口径下并不一致。上面那批 1440 的用例原样保留做对照，这里只新增。
   种子、脱敏、网络封锁与上面逐字同源：只换视口、倍率沿用 2、输出目录换到 ext-capture/1920。
   ========================================================================== */

/** 1080P 口径：视口 1920×1080，2 倍图与 1440 那批保持一致（可比像素密度）。 */
const VIEWPORT_1080P = { width: 1920, height: 1080 } as const;
/** 1920 出图目录：与 1440 那批并列，不覆盖旧图。 */
const OUT_DIR_1080P = path.resolve(
  process.env.JAVDB_CAPTURE_OUT_1920
    ?? path.join(process.cwd(), '..', 'JavdBviewed-UI', 'pen', 'images', 'ext-capture', '1920'),
);

/** 1920 口径的页面：视口按 1080P 设，否则 openCapturePage 会把视口按回 1440。 */
async function openCapturePage1080p(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.setViewportSize(VIEWPORT_1080P);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  return page;
}

/** OpenList 页签的本地 mock：与前面两批同一份假任务，名字全为示例值。 */
function startMockServer(): Promise<{ server: Server; origin: string }> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');
    let data: unknown = null;
    if (url.pathname.endsWith('/public/settings')) data = { version: 'design-mock' };
    if (url.pathname.endsWith('/offline_download/undone')) {
      data = [
        { id: 'design-download-1', name: '示例任务一.mkv', state: 1, progress: 42, status: 'Downloading' },
        { id: 'design-download-2', name: '示例任务二.mkv', state: 1, progress: 8, status: 'Downloading' },
      ];
    }
    if (url.pathname.endsWith('/offline_download/done')) {
      data = [{ id: 'design-download-3', name: '示例任务三.mkv', state: 2, progress: 100, status: 'Done' }];
    }
    if (url.pathname.endsWith('/offline_download_transfer/done')) {
      data = [{ id: 'design-transfer-1', name: '示例任务四.mkv', state: 7, progress: 100 }];
    }
    res.end(JSON.stringify({ code: 200, data }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('[captureDesignShots] mock 服务未拿到端口');
      }
      resolve({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

/** 只放行本地 mock 与回环地址；真实外站一律 abort，图里不会混进外部内容。 */
async function lockDownNetwork(context: BrowserContext, mockOrigin: string): Promise<void> {
  await context.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === MOCK_HOST) {
      const proxied = new URL(url.pathname + url.search, mockOrigin);
      const response = await fetch(proxied, { method: route.request().method() });
      const body = await response.text();
      await route.fulfill({
        status: response.status,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body,
      });
      return;
    }
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      await route.continue();
      return;
    }
    await route.abort();
  });
}

/**
 * 关键块实测：用 getBoundingClientRect 读，不靠眼睛估。
 * 输出 `宽x高 @(left,top)`，另附视口与文档滚动宽度，用来判断 1920 下有没有横向溢出。
 */
async function measureRects(
  page: Page,
  label: string,
  selectors: Record<string, string>,
): Promise<string> {
  const measured = await page.evaluate((map) => {
    const out: Record<string, string> = {
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      devicePixelRatio: String(window.devicePixelRatio),
      documentScrollWidth: String(document.documentElement.scrollWidth),
      documentScrollHeight: String(document.documentElement.scrollHeight),
    };
    for (const [key, selector] of Object.entries(map)) {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) {
        out[key] = 'null';
        continue;
      }
      const rect = element.getBoundingClientRect();
      out[key] = `${rect.width.toFixed(1)}x${rect.height.toFixed(1)} @(${Math.round(rect.left)},${Math.round(rect.top)})`;
    }
    return out;
  }, selectors);
  return `[rects] ${label} ${JSON.stringify(measured)}`;
}

/** 每页要量的关键块：主内容容器 / 顶栏 / 首屏卡；左栏只有「设置·增强」有（.enh-v4-tree）。 */
const RECT_PROBES: Record<string, Record<string, string>> = {
  home: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    trendRow: '.home-charts .trend-row',
    chartCard: '#homeRecordsTrend',
    kpiHero: '.home-kpi-hero',
    statCard: '#homeNewWorksStatsContainer > *',
  },
  records: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    firstRecord: '#videoList .video-item',
    statsBar: '#recordsStatsContainer',
  },
  media: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    hero: '.ml-hero',
    firstCard: '.ml-card',
  },
  enhancement: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    layout: '.enh-v4-layout',
    sidebar: '.enh-v4-tree',
    stageCard: '[data-enhancement-feature]',
  },
  settingsIndex: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    grid: '.si-grid',
    firstCard: '.si-grid .si-card',
  },
  reports: {
    container: '.dashboard-container',
    mainContent: '.main-content',
    topbar: '.topbar',
    grid: '.insights-grid',
    leftColumn: '#insights-history-list',
    preview: '#insights-preview',
  },
};

test.describe('设计稿实采 · 1920×1080（1080P 显示器口径）', () => {
  test.skip(
    process.env.JAVDB_CAPTURE_SHOTS !== '1',
    '设计稿实采用例：需要 JAVDB_CAPTURE_SHOTS=1 显式开启，默认不进门禁',
  );

  /** 第一批 8 页的 1920 版本：种子与 1440 那批第一条完全同源。 */
  test('1920 captures the first eight dashboard screens with seeded data', async ({}, testInfo: TestInfo) => {
    test.setTimeout(420_000);
    await fs.mkdir(OUT_DIR_1080P, { recursive: true });

    const { server: mockServer, origin: mockOrigin } = await startMockServer();
    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile-1920-a'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT_1080P, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    try {
      await lockDownNetwork(context, mockOrigin);
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedStoragePayload());

      const page = await openCapturePage1080p(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        await page.bringToFront();
      };

      await go('tab-home');
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await seedIndexedDb(page, {
        records: seedRecords(),
        actors: seedActors(),
        newWorks: seedNewWorks(),
        insightsViews: seedInsightsViews(),
        insightsReports: seedInsightsReports(),
      });

      // 1. 首页总览
      await go('tab-home');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#homeHeroTotal')).not.toHaveText(/^0$/, { timeout: 30_000 });
      await expect(page.locator('#homeRecordsTrend .chart-card-body canvas, #homeRecordsTrend .chart-card-body svg').first()).toBeVisible({ timeout: 30_000 });
      await waitHomeChartsSettled(page);
      await expect(page.locator('#homeStatusDonut .chart-card-body > *').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#homeTagsTop .chart-card-body > *').first()).toBeVisible({ timeout: 30_000 });
      report.push(await captureFullPage(
        page,
        path.join(OUT_DIR_1080P, 'home-overview.png'),
        {
          chartSvgs: '#tab-home .chart-card svg',
          chartPaths: '#tab-home .chart-card svg path',
          stats: '#tab-home [data-stat]',
        },
        {
          recordsTrend: '#homeRecordsTrend .chart-card-body',
          statusDonut: '#homeStatusDonut .chart-card-body',
          tagsTop: '#homeTagsTop .chart-card-body',
        },
      ));
      report.push(await measureRects(page, 'home-overview', RECT_PROBES.home));

      // 2. 信息库 · 番号库
      await go('tab-records');
      await expect(page.locator('#searchResultCount')).toContainText(/共\s*\d+\s*条记录|找到\s*\d+\s*个结果/, { timeout: 30_000 });
      await expect(page.locator('#videoList .video-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#videoList .video-item').count()).toBeGreaterThanOrEqual(6);
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'library-records.png'), {
        records: '#videoList .video-item',
        stats: '#recordsStatsContainer > *',
      }));
      report.push(await measureRects(page, 'library-records', RECT_PROBES.records));

      // 3. 媒体库
      await go('tab-media');
      await expect(page.locator('[data-media-page]')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('.ml-card').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('.ml-card').count()).toBeGreaterThanOrEqual(6);
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'library-media.png'), {
        cards: '.ml-card',
        hero: '.ml-hero',
      }));
      report.push(await measureRects(page, 'library-media', RECT_PROBES.media));

      // 4. 任务与备份 · 下载任务（OpenList 页签）
      await go('tab-drive115-tasks/openlist');
      const openListPanel = page.getByRole('region', { name: 'OpenList 下载任务' });
      await expect(openListPanel).toContainText('示例任务一', { timeout: 30_000 });
      await expect(openListPanel).toContainText('42%');
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'tasks.png'), {
        tasks: '#downloadTasksOpenListPanel [role="row"], #downloadTasksOpenListPanel li, #downloadTasksOpenListPanel article',
      }));
      report.push(await measureRects(page, 'tasks', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        panel: '#downloadTasksOpenListPanel',
        sectionContent: '#drive115-settings .settings-section-nav-content',
      }));

      // 5. 报告与日志 · 报告
      await go('tab-insights');
      await expect(page.locator('#insights-history-list .history-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#insights-history-list .history-item').count()).toBeGreaterThanOrEqual(3);
      const previewTextLength = await page.evaluate(() => {
        const frame = document.querySelector<HTMLIFrameElement>('#insights-preview');
        return frame?.contentDocument?.body?.innerText?.trim().length ?? -1;
      });
      report.push(`${await captureFullPage(page, path.join(OUT_DIR_1080P, 'reports.png'), {
        history: '#insights-history-list .history-item',
      })}\tpreviewTextLen=${previewTextLength}`);
      report.push(await measureRects(page, 'reports', RECT_PROBES.reports));

      // 6. 设置 · 增强（左功能树 + 舞台卡）
      await go('tab-settings/enhancement-settings');
      await expect(page.locator('[data-enh-tree-slug]').first()).toBeVisible({ timeout: 30_000 });
      const contentFilterRow = page.locator('[data-enh-tree-slug="content-filter"]');
      await contentFilterRow.click();
      await expect(contentFilterRow).toHaveClass(/is-selected/);
      await expect(page.locator('[data-enhancement-feature="内容过滤"]').locator('.enhancement-feature-card__details')).toBeVisible({ timeout: 30_000 });
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-enhancement.png'), {
        treeRows: '[data-enh-tree-slug]',
        stageCards: '[data-enhancement-feature]',
      }));
      report.push(await measureRects(page, 'settings-enhancement', RECT_PROBES.enhancement));

      // 7. 设置 · 搜索引擎
      await go('tab-settings/search-engine-settings');
      await expect(page.locator('#search-engine-settings [data-engine-id]').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#search-engine-settings [data-engine-id]').count()).toBeGreaterThanOrEqual(5);
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-search-engine.png'), {
        engines: '#search-engine-settings [data-engine-id]',
      }));
      report.push(await measureRects(page, 'settings-search-engine', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstRow: '#search-engine-settings [data-engine-id]',
      }));

      // 8. 数据同步 · 同步设置（已并入数据同步页，深链自动展开）
      await go('tab-tasks-sync/settings');
      await expect(page.locator('#sync-settings-body')).toBeVisible({ timeout: 30_000 });
      await page.locator('[data-sync-settings-group="addresses"]').click();
      await expect(page.locator('#dataSyncWantWatchUrl')).toHaveValue(/example\.test\/users\/want_watch_videos/, { timeout: 30_000 });
      await expect(page.locator('#actorSyncEnabled')).toBeChecked();
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-data-sync.png'), {
        fields: '#sync-settings-card input, #sync-settings-card select',
      }));
      report.push(await measureRects(page, 'settings-data-sync', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstField: '#dataSyncWantWatchUrl',
      }));

      console.log(`\n[captureDesignShots-1920] 出图目录：${OUT_DIR_1080P}`);
      report.forEach((line) => console.log(`[captureDesignShots-1920] ${line}`));
      console.log(`[captureDesignShots-1920] 本批帧数=${report.filter((line) => line.includes('.png')).length}/8`);
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  /** 第二批 8 页的 1920 版本：种子与 1440 那批第二条完全同源。 */
  test('1920 captures settings subpages, sync, backup, logs and 115 tasks with seeded data', async ({}, testInfo: TestInfo) => {
    test.setTimeout(540_000);
    await fs.mkdir(OUT_DIR_1080P, { recursive: true });

    const { server: mockServer, origin: mockOrigin } = await startMockServer();
    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile-1920-b'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT_1080P, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    try {
      await lockDownNetwork(context, mockOrigin);
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedFollowUpStoragePayload());

      const page = await openCapturePage1080p(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        await page.bringToFront();
      };

      await go('tab-home');
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await seedIndexedDb(page, {
        records: seedRecords(),
        actors: seedActors(),
        newWorks: seedNewWorks(),
        insightsViews: seedInsightsViews(),
        insightsReports: seedInsightsReports(),
      });
      await seedIndexedDbLogs(page, seedLogs());

      // 1. 设置中心（卡片式导航）
      await go('tab-settings');
      await expect(page.locator('.si-grid .si-card').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('.si-grid .si-card').count()).toBeGreaterThanOrEqual(14);
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-index.png'), {
        cards: '.si-grid .si-card',
        searchHost: '.si-search-host',
      }));
      report.push(await measureRects(page, 'settings-index', RECT_PROBES.settingsIndex));

      // 2. 设置 · AI
      await go('tab-settings/ai-settings');
      await expect(page.locator('#ai-settings')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#aiApiUrl')).toHaveValue(/ai\.example\.test/, { timeout: 30_000 });
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-ai.png'), {
        sections: '#ai-settings [data-ui-pattern="setting-section"]',
        inputs: '#ai-settings input, #ai-settings select, #ai-settings textarea',
      }));
      report.push(await measureRects(page, 'settings-ai', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstSection: '#ai-settings [data-ui-pattern="setting-section"]',
      }));

      // 3. 设置 · 隐私保护
      await go('tab-settings/privacy-settings');
      await expect(page.locator('#privacy-settings')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#screenshotModeEnabled')).toBeChecked({ timeout: 30_000 });
      await page.waitForTimeout(1_500);
      const privacyBlurred = await page.evaluate(() => ({
        inside: document.querySelectorAll('#privacy-settings .privacy-blur').length,
        global: document.querySelectorAll('.privacy-blur').length,
      }));
      report.push(`${await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-privacy.png'), {
        sections: '#privacy-settings [data-ui-pattern="setting-section"]',
        toggles: '#privacy-settings input[type="checkbox"]',
      })}\tprivacyBlurredInside=${privacyBlurred.inside}\tprivacyBlurredGlobal=${privacyBlurred.global}`);
      report.push(await measureRects(page, 'settings-privacy', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstSection: '#privacy-settings [data-ui-pattern="setting-section"]',
      }));
      if (privacyBlurred.inside > 0) {
        throw new Error(`[captureDesignShots-1920] 隐私页自身被模糊了 ${privacyBlurred.inside} 处，这张图作废`);
      }

      // 4. 设置 · 高级配置
      await go('tab-settings/advanced-settings');
      await expect(page.locator('#advanced-settings')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#viewJsonBtn')).toBeVisible();
      await expect(page.locator('#global-actions')).toBeVisible();
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'settings-advanced.png'), {
        sections: '#advanced-settings [data-ui-pattern="setting-section"]',
        buttons: '#advanced-settings button, #global-actions button',
      }));
      report.push(await measureRects(page, 'settings-advanced', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        workbench: '#advanced-settings [data-ui-pattern="setting-section"]',
      }));

      // 5. 任务与备份 · 数据同步
      await go('tab-sync');
      await expect(page.locator('#sync-site-overview .sync-site-nav-item').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#sync-site-overview .sync-site-nav-item').count()).toBeGreaterThanOrEqual(3);
      await expect.poll(async () => page.locator('#sync-history .sync-history-row').count()).toBeGreaterThanOrEqual(4, { timeout: 30_000 });
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'sync-overview.png'), {
        siteCards: '#sync-site-overview .sync-site-nav-item',
        todayMetrics: '#sync-site-overview .sync-metric',
        historyRows: '#sync-history .sync-history-row',
      }));
      report.push(await measureRects(page, 'sync-overview', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstSiteCard: '#sync-site-overview .sync-site-nav-item',
      }));

      // 6. 任务与备份 · 备份与恢复
      await go('tab-backup');
      await expect(page.locator('.backup-page')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('#lastSyncTime')).not.toHaveText(/^从未$/, { timeout: 30_000 });
      report.push(`${await captureFullPage(page, path.join(OUT_DIR_1080P, 'backup.png'), {
        sections: '.backup-section',
        actionButtons: '.backup-action-btn',
      })}\tlastSync=${(await page.locator('#lastSyncTime').innerText()).trim()}`);
      report.push(await measureRects(page, 'backup', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstSection: '.backup-section',
      }));

      // 7. 报告与日志 · 日志
      await go('tab-logs');
      await expect(page.locator('#tab-logs .log-entry').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#tab-logs .log-entry').count()).toBeGreaterThanOrEqual(8);
      await expect(page.locator('#tab-logs .log-entry').filter({ hasText: '数据同步完成：示例站点已观看 6 条入库' }).first()).toBeVisible({ timeout: 15_000 });
      report.push(await captureFullPage(page, path.join(OUT_DIR_1080P, 'logs.png'), {
        logEntries: '#tab-logs .log-entry',
        levelBadges: '#tab-logs .log-level-badge',
      }));
      report.push(await measureRects(page, 'logs', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstEntry: '#tab-logs .log-entry',
      }));

      // 8. 任务与备份 · 下载任务（115 页签）：本机没有 115 会话，终态就是「加载失败 + 原因 + 重试」。
      await go('tab-drive115-tasks/115');
      await expect(page.locator('#downloadTasks115Tab')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
      await expect(page.locator('#downloadTasks115Panel .error-state')).toBeVisible({ timeout: 45_000 });
      const drive115ErrorText = (await page.locator('#downloadTasks115Panel .error-state p').innerText()).trim();
      report.push(`${await captureFullPage(page, path.join(OUT_DIR_1080P, 'drive115-nosession.png'), {
        errorBlocks: '#downloadTasks115Panel .error-state',
        stats: '#drive115TasksStatsContainer > *',
      }, {}, ['加载失败'])}\tstate=nosession\treason=${drive115ErrorText}`);
      report.push(await measureRects(page, 'drive115-nosession', {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        authPanel: '#drive115-settings .drive115-auth-panel',
        authList: '#drive115-settings .drive115-auth-list',
      }));

      console.log(`\n[captureDesignShots-1920] 第二批出图目录：${OUT_DIR_1080P}`);
      report.forEach((line) => console.log(`[captureDesignShots-1920] ${line}`));
      console.log(`[captureDesignShots-1920] 本批帧数=${report.filter((line) => line.includes('.png')).length}/8`);
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  /**
   * 第三批：设置中心里还没实采的 10 个子页（WebDAV / Cloud / 网盘·115 / 网盘·OpenList /
   * 资料库 / 新作品 / 报告 / 日志 / 线路管理 / 版本与关于）。
   *
   * 种子沿用第二批那套（AI、隐私、示例 WebDAV、同步记录都在），只再补三处，让每张图落在
   * 「有数据的终态」而不是半空表单：
   * - `settings.webdav`：主开关与自动同步打开、两个示例备份端（地址全是 example.test）；
   * - `cloud_sync_settings_v1`：连接地址与设备名填好，账号留空 = 本机没有真实会话，
   *   Cloud 页如实呈现「未登录」，不伪造登录态；
   * - `settings.routes` / `networkAcceleration`：线路换成 example.test，
   *   免得设计稿里出现真实站点域名（与搜索引擎表同一口径）。
   *
   * 10 张图逐张隔离：哪张打不开、没进入终态、或有未完成字样，就记下原因接着拍下一张，
   * 全部走完再统一报，不让一个坏页把整批拖断。
   */
  test('1920 captures the remaining ten settings subpages with seeded data', async ({}, testInfo: TestInfo) => {
    test.setTimeout(600_000);
    await fs.mkdir(OUT_DIR_1080P, { recursive: true });

    const { server: mockServer, origin: mockOrigin } = await startMockServer();
    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile-1920-c'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT_1080P, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    const failures: string[] = [];
    try {
      await lockDownNetwork(context, mockOrigin);
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedSettingsRestStoragePayload());

      const page = await openCapturePage1080p(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        await page.bringToFront();
      };

      type SettingsProbe = {
        /** 出图文件名（与设计稿目录里的引用名一致） */
        file: string;
        /** 走的路由 hash */
        hash: string;
        /** 等到这一页真正进入终态（不是骨架/灰罩）才允许拍 */
        ready: () => Promise<void>;
        /** 出图时一并记录的元素计数 */
        selectors: Record<string, string>;
        /** 出图时一并记录的实测尺寸 */
        boxes: Record<string, string>;
      };

      const frameBoxes: Record<string, string> = {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        firstSection: '[data-ui-pattern="setting-section"]',
      };

      const probes: SettingsProbe[] = [
        {
          file: 'settings-webdav.png',
          hash: 'tab-settings/webdav-settings',
          ready: async () => {
            await expect(page.locator('#webdav-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#webdavEnabled')).toBeChecked({ timeout: 15_000 });
            await expect(page.locator('#webdavConfigList')).toContainText('示例备份端 A', { timeout: 15_000 });
          },
          selectors: {
            sections: '#webdav-settings [data-ui-pattern="setting-section"]',
            configs: '#webdavConfigList > div',
            fields: '#webdav-settings input, #webdav-settings select',
          },
          boxes: { ...frameBoxes, configList: '#webdavConfigList' },
        },
        {
          file: 'settings-cloud.png',
          hash: 'tab-settings/cloud-settings',
          ready: async () => {
            // 加载壳会先写「正在加载 Cloud 设置…」，等真身出来再拍，否则拍进骨架。
            await expect(page.locator('#cloud-settings')).toBeVisible({ timeout: 30_000 });
            // 地址/设备名那两个输入在「连接服务」弹窗里（默认不打开），页面上能看到地址的只有总览条，
            // 所以用总览条验证「种子确实读到了」，而不是去开弹窗拍一张假态。
            await expect(page.locator('#cloud-section-overview')).toContainText(/cloud\.example\.test/, { timeout: 15_000 });
            await expect(page.locator('#cloud-section-overview')).toContainText('未登录', { timeout: 15_000 });
          },
          selectors: {
            sections: '#cloud-settings [data-ui-pattern="setting-section"]',
            fields: '#cloud-settings input, #cloud-settings select',
          },
          boxes: { ...frameBoxes, firstSection: '#cloud-settings [data-ui-pattern="setting-section"]' },
        },
        {
          file: 'settings-drive115.png',
          hash: 'tab-settings/drive-settings/115',
          ready: async () => {
            await expect(page.locator('[data-drive-tab-link="115"]')).toHaveAttribute('aria-current', 'page', { timeout: 30_000 });
            // #drive115Enabled 是 legacy 橙色滑块的隐藏 input（0×0，靠 ::before 画），
            // 对 Playwright 永远不可见；这里等它挂上、等滑块本体与「获取方式」下拉可见。
            await expect(page.locator('#drive115Enabled')).toBeAttached({ timeout: 30_000 });
            await expect(page.locator('[data-drive-tab="115"] .drive115-toggle-slider').first()).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('#drive115V2AuthMode')).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            sections: '[data-drive-tab="115"] [data-ui-pattern="setting-section"]',
            groups: '[data-drive-tab="115"] .drive115-group, [data-drive-tab="115"] [id^="drive115-section-"]',
            fields: '[data-drive-tab="115"] input, [data-drive-tab="115"] select',
          },
          boxes: {
            ...frameBoxes,
            tabs: '.drive-settings-tabs',
            firstGroup: '[data-drive-tab="115"] [id^="drive115-section-"]',
          },
        },
        {
          file: 'settings-drive-openlist.png',
          hash: 'tab-settings/drive-settings/openlist',
          ready: async () => {
            await expect(page.locator('[data-drive-tab-link="openlist"]')).toHaveAttribute('aria-current', 'page', { timeout: 30_000 });
            await expect(page.locator('#openlistBaseUrl')).toHaveValue(/openlist\.example\.test/, { timeout: 15_000 });
            await expect(page.locator('#openlistTool')).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            sections: '[data-drive-tab="openlist"] [data-ui-pattern="setting-section"]',
            fields: '[data-drive-tab="openlist"] input, [data-drive-tab="openlist"] select',
            buttons: '[data-drive-tab="openlist"] button',
          },
          boxes: {
            ...frameBoxes,
            tabs: '.drive-settings-tabs',
            firstSection: '[data-drive-tab="openlist"] [data-ui-pattern="setting-section"]',
          },
        },
        {
          file: 'settings-media-library.png',
          hash: 'tab-settings/media-library-settings',
          ready: async () => {
            await expect(page.locator('#media-library-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#emby-media-server-list')).toContainText('示例媒体服务器', { timeout: 15_000 });
          },
          selectors: {
            sections: '#media-library-settings [data-ui-pattern="setting-section"]',
            servers: '#emby-media-server-list > div',
            fields: '#media-library-settings input, #media-library-settings select',
          },
          boxes: { ...frameBoxes, serverList: '#emby-media-server-list' },
        },
        {
          file: 'settings-new-works.png',
          hash: 'tab-settings/new-works-settings',
          ready: async () => {
            await expect(page.locator('#new-works-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#nwAutoCheckEnabled')).toBeChecked({ timeout: 15_000 });
            await expect(page.locator('#new-works-scan')).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            sections: '#new-works-settings [data-ui-pattern="setting-section"]',
            fields: '#new-works-settings input, #new-works-settings select',
          },
          boxes: { ...frameBoxes, scanSection: '#new-works-scan' },
        },
        {
          file: 'settings-insights.png',
          hash: 'tab-settings/insights-settings',
          ready: async () => {
            await expect(page.locator('#insights-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#insightsSource')).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('#insightsTopN')).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            sections: '#insights-settings [data-ui-pattern="setting-section"]',
            fields: '#insights-settings input, #insights-settings select',
          },
          boxes: { ...frameBoxes, firstSection: '#insights-settings [data-ui-pattern="setting-section"]' },
        },
        {
          file: 'settings-log.png',
          hash: 'tab-settings/log-settings',
          ready: async () => {
            await expect(page.locator('#log-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#consoleLevel')).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('#maxLogEntries')).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            sections: '#log-settings [data-ui-pattern="setting-section"]',
            fields: '#log-settings input, #log-settings select',
          },
          boxes: { ...frameBoxes, firstSection: '#log-settings [data-ui-pattern="setting-section"]' },
        },
        {
          file: 'settings-network-test.png',
          hash: 'tab-settings/network-test-settings',
          ready: async () => {
            await expect(page.locator('#network-test-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#javdb-routes-list')).toBeVisible({ timeout: 15_000 });
            await expect.poll(
              async () => page.locator('#javdb-routes-list > *').count(),
              { timeout: 15_000 },
            ).toBeGreaterThanOrEqual(2);
          },
          selectors: {
            sections: '#network-test-settings [data-ui-pattern="setting-section"]',
            routes: '#javdb-routes-list > *',
            fields: '#network-test-settings input, #network-test-settings select',
          },
          boxes: { ...frameBoxes, routesList: '#javdb-routes-list' },
        },
        {
          file: 'settings-update.png',
          hash: 'tab-settings/update-settings',
          ready: async () => {
            await expect(page.locator('#update-settings')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#currentVersion')).not.toHaveText(/^\s*$/, { timeout: 15_000 });
            await expect(page.locator('#checkUpdateNow')).toBeVisible({ timeout: 15_000 });
            // 进页会延迟 1s 自动查 GitHub；外站被掐，几秒内会收敛成「检查失败」这个真实终态。
            // 等它收敛再拍，免得拍到中途的「检查中…」。
            await expect.poll(
              async () => (await page.locator('#latestVersion').innerText()).trim(),
              { timeout: 20_000 },
            ).not.toBe('检查中…');
          },
          selectors: {
            sections: '#update-settings [data-ui-pattern="setting-section"]',
            fields: '#update-settings input, #update-settings select',
          },
          boxes: { ...frameBoxes, versionSection: '#update-settings [data-ui-pattern="setting-section"]' },
        },
      ];

      for (const probe of probes) {
        try {
          await go(probe.hash);
          await probe.ready();
          // 设置项都是「读存储 → 填表单 → 再渲染」两跳，留一点余量给最后一跳落完。
          await page.waitForTimeout(800);
          report.push(await captureFullPage(
            page,
            path.join(OUT_DIR_1080P, probe.file),
            probe.selectors,
            probe.boxes,
          ));
        } catch (error) {
          // 首行往往只有「expect(locator).toBeVisible() failed」，真正的原因在后面几行；
          // 压成一行记全，回报时才不用凭猜。
          const reason = (error instanceof Error ? error.message : String(error))
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(0, 8)
            .join(' | ')
            .slice(0, 900);
          failures.push(`${probe.file}\t#${probe.hash}\t页面=${page.url()}\t${reason}`);
        }
      }

      console.log(`\n[captureDesignShots-1920] 第三批出图目录：${OUT_DIR_1080P}`);
      report.forEach((line) => console.log(`[captureDesignShots-1920-settings] ${line}`));
      failures.forEach((line) => console.log(`[captureDesignShots-1920-settings][失败] ${line}`));
      console.log(`[captureDesignShots-1920-settings] 本批帧数=${report.length}/${probes.length} 失败=${failures.length}`);

      // 带病出图不算成功：成功的照旧落盘，但整批有失败就红，不静默。
      if (failures.length > 0) {
        throw new Error(
          `[captureDesignShots-1920] 设置子页有 ${failures.length} 张没拍成：\n${failures.join('\n')}`,
        );
      }
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  /**
   * 第四批：信息库下的四个子页 + 报告与日志的日志页（1920×1080 口径）。
   *
   * 补的是设计稿上还没有的 5 张：
   *   演员库 / 新作品 / 收藏中心 / 回收站 / 日志。
   * 前三张靠本机库里的种子（演员 6 条、新作品 5 条、本地清单 4 份、日志 12 条）出内容，
   * 回收站这一页纯种子下本来就是空的——空态就是它真实的样子，不为了好看往里塞墓碑记录。
   *
   * 种子、脱敏、网络封锁与前三批逐字同源（只放行 chrome-extension:// 与回环 mock）。
   * 逐张隔离：哪张没进终态就记下原因接着拍下一张，全走完再统一报。
   */
  test('1920 captures the four info subpages and the logs page with seeded data', async ({}, testInfo: TestInfo) => {
    test.setTimeout(420_000);
    await fs.mkdir(OUT_DIR_1080P, { recursive: true });

    const { server: mockServer, origin: mockOrigin } = await startMockServer();
    const harnessOptions = resolveExtensionHarnessOptions(
      {
        ...process.env,
        JAVDB_EXTENSION_USE_CHROME_DATA: '0',
        JAVDB_EXTENSION_PROFILE: testInfo.outputPath('capture-profile-1920-d'),
      },
      process.cwd(),
    );
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      extraArgs: [`--force-device-scale-factor=${DEVICE_SCALE_FACTOR}`, '--hide-scrollbars', '--no-proxy-server'],
      contextOptions: { viewport: VIEWPORT_1080P, deviceScaleFactor: DEVICE_SCALE_FACTOR },
    });

    const report: string[] = [];
    const failures: string[] = [];
    try {
      await lockDownNetwork(context, mockOrigin);
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, seedFollowUpStoragePayload());

      const page = await openCapturePage1080p(context);
      const go = async (hash: string): Promise<void> => {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#${hash}`), {
          waitUntil: 'domcontentloaded',
        });
        await page.bringToFront();
      };

      // 本机库的表是首页渲染时才建起来的：先落一次首页，再直写各表，否则会撞「缺表」。
      await go('tab-home');
      await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 30_000 });
      await seedIndexedDb(page, {
        records: seedRecords(),
        actors: seedActors(),
        newWorks: seedNewWorks(),
        insightsViews: seedInsightsViews(),
        insightsReports: seedInsightsReports(),
        lists: seedLists(),
      });
      await seedIndexedDbLogs(page, seedLogs());

      type InfoProbe = {
        /** 出图文件名（与设计稿目录里的引用名一致） */
        file: string;
        /** 走的路由 hash */
        hash: string;
        /** 等到这一页真正进入终态（不是骨架/灰罩）才允许拍 */
        ready: () => Promise<void>;
        /** 出图时一并记录的元素计数 */
        selectors: Record<string, string>;
        /** 出图时一并记录的实测尺寸 */
        boxes: Record<string, string>;
      };

      const frameBoxes: Record<string, string> = {
        container: '.dashboard-container',
        mainContent: '.main-content',
        topbar: '.topbar',
        pageCard: '.card',
      };

      const probes: InfoProbe[] = [
        {
          file: 'info-actors.png',
          hash: 'tab-info-actors',
          ready: async () => {
            // 演员卡是「读本机库 → 算类别 → 画卡」三跳，等第一张卡可见再等满 6 张。
            await expect(page.locator('#actorListContainer .actor-card').first()).toBeVisible({ timeout: 30_000 });
            await expect.poll(
              async () => page.locator('#actorListContainer .actor-card').count(),
              { timeout: 20_000 },
            ).toBeGreaterThanOrEqual(6);
            await expect(page.locator('#actorStatsContainer > *').first()).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            cards: '#actorListContainer .actor-card',
            statCards: '#actorStatsContainer > *',
            filters: '.actors-filter-panel select, .actors-filter-panel input',
          },
          boxes: {
            ...frameBoxes,
            hero: '.actors-page-hero',
            statsGrid: '#actorStatsContainer',
            listContainer: '#actorListContainer',
          },
        },
        {
          file: 'info-new-works.png',
          hash: 'tab-info-new-works',
          ready: async () => {
            await expect(page.locator('#newWorksList .new-work-item').first()).toBeVisible({ timeout: 30_000 });
            // 产品默认筛选是「未读作品」（newWorksTabState 里写死的 filter:'unread'）；
            // 5 条种子里未读只有 3 条（第 4、5 条 isRead），所以这一页默认就是 3 行——
            // 那是它真实的默认视图，不为了凑满 5 行去改筛选、更不为了好看伪造未读数。
            await expect(page.locator('#newWorksFilterSelect')).toHaveValue('unread', { timeout: 15_000 });
            await expect.poll(
              async () => page.locator('#newWorksList .new-work-item').count(),
              { timeout: 20_000 },
            ).toBeGreaterThanOrEqual(3);
            await expect(
              page.locator('#newWorksList .new-work-item').filter({ hasText: 'NEW-001 示例新作' }).first(),
            ).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('#newWorksStatsContainer > *').first()).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            items: '#newWorksList .new-work-item',
            unreadItems: '#newWorksList .new-work-item:not(.read)',
            statCards: '#newWorksStatsContainer > *',
          },
          boxes: {
            ...frameBoxes,
            hero: '.new-works-hero',
            statsGrid: '#newWorksStatsContainer',
            filterBar: '.new-works-filter-bar',
            list: '#newWorksList',
          },
        },
        {
          file: 'info-lists.png',
          hash: 'tab-info-lists',
          ready: async () => {
            // 「本地清单」这一栏读本机库的 lists 表；有 4 份种子就该有 4 行。
            await expect(page.locator('#listsLocalContainer .lists-item').first()).toBeVisible({ timeout: 30_000 });
            await expect.poll(
              async () => page.locator('#listsLocalContainer .lists-item').count(),
              { timeout: 20_000 },
            ).toBeGreaterThanOrEqual(4);
          },
          selectors: {
            panels: '.lists-panel:not(.lists-panel--hidden)',
            localItems: '#listsLocalContainer .lists-item',
            mineItems: '#listsMineContainer .lists-item',
            favItems: '#listsFavContainer .lists-item',
            emptyStates: '.lists-empty, #listsEmptyTip',
          },
          boxes: {
            ...frameBoxes,
            hero: '.lists-hero',
            listsPanel: '#lists-panel-lists',
            localContainer: '#listsLocalContainer',
          },
        },
        {
          file: 'info-recycle.png',
          hash: 'tab-info-recycle',
          ready: async () => {
            // 纯种子下回收站就是空态：等两栏的空态与「0」计数落定，照它真实的样子拍。
            await expect(page.locator('#recordsRecycleList .recycle-bin-empty')).toBeVisible({ timeout: 30_000 });
            await expect(page.locator('#actorsRecycleList .recycle-bin-empty')).toBeVisible({ timeout: 15_000 });
            await expect(page.locator('#recordsRecycleCount')).toHaveText('0', { timeout: 15_000 });
            await expect(page.locator('#actorsRecycleCount')).toHaveText('0', { timeout: 15_000 });
          },
          selectors: {
            sections: '.recycle-bin-section',
            recordEmpty: '#recordsRecycleList .recycle-bin-empty',
            actorEmpty: '#actorsRecycleList .recycle-bin-empty',
            rows: '#recordsRecycleList .recycle-bin-item, #actorsRecycleList .recycle-bin-item',
          },
          boxes: {
            ...frameBoxes,
            hero: '.recycle-bin-hero',
            recordsSection: '.recycle-bin-section',
            recordsList: '#recordsRecycleList',
          },
        },
        {
          file: 'logs.png',
          hash: 'tab-reports-logs',
          ready: async () => {
            await expect(page.locator('#log-body .log-entry').first()).toBeVisible({ timeout: 30_000 });
            await expect.poll(
              async () => page.locator('#log-body .log-entry').count(),
              { timeout: 20_000 },
            ).toBeGreaterThanOrEqual(8);
            await expect(
              page.locator('#log-body .log-entry').filter({ hasText: '数据同步完成：示例站点已观看 6 条入库' }).first(),
            ).toBeVisible({ timeout: 15_000 });
          },
          selectors: {
            logEntries: '#log-body .log-entry',
            levelBadges: '#log-body .log-level-badge',
            filters: '#log-filters-ext select, #log-filters-ext input',
          },
          boxes: {
            ...frameBoxes,
            filters: '#log-filters-ext',
            logBody: '#log-body',
          },
        },
      ];

      for (const probe of probes) {
        try {
          await go(probe.hash);
          await probe.ready();
          // 内容读库 → 画 DOM 是两跳，末跳落完再拍，免得拍到半张列表。
          await page.waitForTimeout(800);
          report.push(await captureFullPage(
            page,
            path.join(OUT_DIR_1080P, probe.file),
            probe.selectors,
            probe.boxes,
          ));
        } catch (error) {
          const reason = (error instanceof Error ? error.message : String(error))
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(0, 8)
            .join(' | ')
            .slice(0, 900);
          failures.push(`${probe.file}\t#${probe.hash}\t页面=${page.url()}\t${reason}`);
        }
      }

      console.log(`\n[captureDesignShots-1920] 第四批出图目录：${OUT_DIR_1080P}`);
      report.forEach((line) => console.log(`[captureDesignShots-1920-info] ${line}`));
      failures.forEach((line) => console.log(`[captureDesignShots-1920-info][失败] ${line}`));
      console.log(`[captureDesignShots-1920-info] 本批帧数=${report.length}/${probes.length} 失败=${failures.length}`);

      if (failures.length > 0) {
        throw new Error(
          `[captureDesignShots-1920] 信息库子页有 ${failures.length} 张没拍成：\n${failures.join('\n')}`,
        );
      }
    } finally {
      await context.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});
