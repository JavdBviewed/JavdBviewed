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
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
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
        requestInterval: 0,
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
    const missing = need.filter((name) => !db.objectStoreNames.contains(name));
    if (missing.length) {
      const version = db.version;
      db.close();
      return { ok: false as const, reason: `本机库 v${version} 缺表：${missing.join(', ')}` };
    }
    try {
      const tx = db.transaction(need, 'readwrite');
      for (const row of data.records) tx.objectStore('viewedRecords').put(row);
      for (const row of data.actors) tx.objectStore('actors').put(row);
      for (const row of data.newWorks) tx.objectStore('newWorks').put(row);
      for (const row of data.insightsViews) tx.objectStore('insightsViews').put(row);
      for (const row of data.insightsReports) tx.objectStore('insightsReports').put(row);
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

      // 8. 设置 · 数据同步
      await go('tab-settings/sync-settings');
      await expect(page.locator('#dataSyncWantWatchUrl')).toHaveValue(/example\.test\/users\/want_watch_videos/, { timeout: 30_000 });
      await expect(page.locator('#actorSyncEnabled')).toBeChecked();
      const syncSettingsPath = path.join(OUT_DIR, 'settings-data-sync.png');
      report.push(await captureFullPage(page, syncSettingsPath, {
        fields: '#sync-settings input, #sync-settings select',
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
      await expect(page.locator('#sync-site-overview .sync-site-card').first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(async () => page.locator('#sync-site-overview .sync-site-card').count()).toBeGreaterThanOrEqual(3);
      await expect.poll(async () => page.locator('#sync-history .sync-history-row').count()).toBeGreaterThanOrEqual(4, { timeout: 30_000 });
      const syncOverviewPath = path.join(OUT_DIR, 'sync-overview.png');
      report.push(await captureFullPage(page, syncOverviewPath, {
        siteCards: '#sync-site-overview .sync-site-card',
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
