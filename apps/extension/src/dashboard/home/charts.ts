// src/dashboard/home/charts.ts

import { dbInsViewsRange, dbTrendsRecordsRange, dbTrendsActorsRange, dbTrendsNewWorksRange, dbNewWorksDailyStatRefresh, ensureBackgroundReady } from '../dbClient';
import { aggregateMonthly } from '../../features/insights';
import { initStatsOverview, initHomeSectionsOverview } from './overview';
import { themeManager } from '../services/themeManager';
import { shouldRefreshHomeOverview } from './homeRefreshPolicy';
import { createRefreshCoordinator } from './refreshCoordinator';
import {
  loadHomeOverviewStages,
} from './homeOverviewLoader';
import {
  buildHomeStatusData,
  buildHomeTagsBarData,
  buildHomeTagsBarOptions,
  buildHomeStatusDonutOptions,
  readHomeChartColors,
  HOME_TAGS_BAR_PAGE_SIZE,
} from './homeChartData';
import {
  paintHomeG2PlotChart,
  recolorHomeChartsInPlace,
  type HomeChartsRecolorContext,
} from './homeChartRecolor';
import { createHomeChartRenderQueue, scheduleDeferredRender, scheduleHomeChartRender, type HomeChartRenderTask, yieldToBrowser } from './homeRenderScheduler';
import {
  createHomeChartLifecycle,
  disposeChartRegistry,
  type HomeChartSession,
} from './homeChartLifecycle';
import { invalidateHomeStatsSnapshot, loadHomeStatsSnapshot } from './homeStatsSnapshot';
import {
  getHomeChartRenderPlan,
  readHomeChartDiagnosticConfig,
  type HomeChartRenderPlan,
} from './homeChartDiagnosticMode';
import {
  getHomeEchartsInitOptions,
  withHomeChartRenderPolicy,
} from './homeChartRenderPolicy';

function installCanvasDirectionGuard(): void {
  try {
    const w: any = window as any;
    if (w.__CANVAS_DIR_GUARD_INSTALLED__) return;
    const Ctx = (w as any).CanvasRenderingContext2D;
    if (!Ctx || !Ctx.prototype) return;
    const proto = Ctx.prototype as any;
    const desc = Object.getOwnPropertyDescriptor(proto, 'direction');
    if (!desc) return;
    const origSet = desc.set;
    const origGet = desc.get;
    const allowed = ['ltr', 'rtl', 'inherit'];
    Object.defineProperty(proto, 'direction', {
      configurable: true,
      enumerable: true,
      get: origGet ? function(this: any) { try { return origGet.call(this); } catch { return 'ltr'; } } : function(this: any) { return 'ltr'; },
      set: function(this: any, val: any) {
        try {
          const v = allowed.includes(val) ? val : 'ltr';
          if (origSet) origSet.call(this, v);
        } catch {}
      }
    });

    // 额外：在实例级别兜底，拦截 getContext('2d') 返回的 ctx 并定义安全的 direction 访问器
    const CanvasProto = (w as any).HTMLCanvasElement?.prototype;
    const origGetContext = CanvasProto && CanvasProto.getContext;
    if (CanvasProto && typeof origGetContext === 'function') {
      CanvasProto.getContext = function(this: HTMLCanvasElement, type: any, ...args: any[]) {
        const ctx: any = origGetContext.apply(this, [type, ...args]);
        try {
          if (type === '2d' && ctx) {
            const desc2 = Object.getOwnPropertyDescriptor(ctx, 'direction');
            if (!desc2 || desc2.configurable) {
              Object.defineProperty(ctx, 'direction', {
                configurable: true,
                enumerable: true,
                get() { try { return proto.direction ? (proto as any).direction : 'ltr'; } catch { return 'ltr'; } },
                set(val: any) {
                  try {
                    const v = allowed.includes(val) ? val : 'ltr';
                    if (origSet) origSet.call(ctx, v);
                  } catch { try { (ctx as any)._direction = 'ltr'; } catch {} }
                }
              });
            }
          }
        } catch {}
        return ctx;
      } as any;
    }
    w.__CANVAS_DIR_GUARD_INSTALLED__ = true;
  } catch {}
}

// 确保被动事件监听器 polyfill 已加载
let passivePolyfillLoaded = false;
async function ensurePassivePolyfill(): Promise<void> {
  if (passivePolyfillLoaded) return;
  const inject = (src: string) => new Promise<void>((resolve, reject) => {
    try {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('load failed'));
      (document.head || document.documentElement).appendChild(s);
    } catch { resolve(); }
  });
  try {
    await inject(chrome.runtime.getURL('assets/templates/passive-events-polyfill.js'));
    passivePolyfillLoaded = true;
  } catch {
    // 如果加载失败，标记为已加载以避免重复尝试
    passivePolyfillLoaded = true;
  }
}

let echartsLoadingPromise: Promise<any> | null = null;
async function ensureEchartsLoaded(): Promise<any> {
  const w: any = window as any;
  if (w.echarts) return w.echarts;
  if (echartsLoadingPromise) return echartsLoadingPromise.then(() => (w.echarts || null));
  const inject = (src: string) => new Promise<void>((resolve, reject) => {
    try {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('load failed'));
      (document.head || document.documentElement).appendChild(s);
    } catch { resolve(); }
  });
  echartsLoadingPromise = new Promise(async (resolve) => {
    // 先加载 polyfill
    await ensurePassivePolyfill();
    try { await inject(chrome.runtime.getURL('assets/templates/echarts.min.js')); }
    catch { try { await inject(chrome.runtime.getURL('assets/echarts.min.js')); } catch {} }
    resolve(void 0);
  });
  return echartsLoadingPromise.then(() => ((window as any).echarts || null));
}

let g2plotLoadingPromise: Promise<any> | null = null;
async function ensureG2PlotLoaded(): Promise<any> {
  const w: any = window as any;
  if (w.G2Plot) return w.G2Plot;
  if (g2plotLoadingPromise) return g2plotLoadingPromise.then(() => (w.G2Plot || null));
  const inject = (src: string) => new Promise<void>((resolve, reject) => {
    try {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('load failed'));
      (document.head || document.documentElement).appendChild(s);
    } catch { resolve(); }
  });
  g2plotLoadingPromise = new Promise(async (resolve) => {
    // 先加载 polyfill
    await ensurePassivePolyfill();
    try { await inject(chrome.runtime.getURL('assets/templates/g2plot.min.js')); }
    catch { try { await inject(chrome.runtime.getURL('assets/g2plot.min.js')); } catch {} }
    resolve(void 0);
  });
  return g2plotLoadingPromise.then(() => ((window as any).G2Plot || null));
}

// L-5：g2plot 是 ~1MB 单文件经典脚本。消融对照（stub 换真）显示它约占冷窗口总 busy 的 ~14%，
// 不是 max 帧主因，但注入+求值与 app 模块顶层求值叠加会放大 0-3s 的长帧。
// 首访（homeOverviewHasRendered=false）先过 3.5s 保护窗（实测冷窗口顶层执行持续 ~3.2s），
// 再进空闲队列注入；期间 shell 已有 .chart-loading-overlay，用户侧无感知差异。
// 刷新场景（已渲染过）无保护窗，直接空闲队列。
const HOME_G2PLOT_COLD_GUARD_MS = 3500;
const HOME_G2PLOT_COLD_IDLE_TIMEOUT_MS = 2500;
const HOME_G2PLOT_WARM_IDLE_TIMEOUT_MS = 1200;

let g2plotDeferTask: HomeChartRenderTask | null = null;

function ensureG2PlotLoadedDeferred(session: HomeChartSession, warmed: boolean): Promise<any> {
  return new Promise<any>((resolve) => {
    let settled = false;
    const done = (value: any): void => {
      if (settled) return;
      settled = true;
      session.signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = (): void => done(null);
    if (g2plotDeferTask) g2plotDeferTask.cancel();
    const task = scheduleDeferredRender(() => {
      if (g2plotDeferTask === task) g2plotDeferTask = null;
      void ensureG2PlotLoaded().then(done);
    }, {
      guardMs: warmed ? 0 : HOME_G2PLOT_COLD_GUARD_MS,
      timeoutMs: warmed ? HOME_G2PLOT_WARM_IDLE_TIMEOUT_MS : HOME_G2PLOT_COLD_IDLE_TIMEOUT_MS,
      signal: session.signal,
    });
    g2plotDeferTask = task;
    session.signal.addEventListener('abort', onAbort, { once: true });
  });
}

function getChartShell(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function getChartBody(shell: HTMLElement | null): HTMLElement | null {
  return shell?.querySelector('.chart-card-body') as HTMLElement | null;
}

// cycle-13：标签 Top 数据/选项构建器与状态 donut 选项已搬入 homeChartData.ts
// （主题切换 recolor 与首渲共用同一套构建器），此处 re-export 保持 API 兼容。
export {
  buildHomeTagsBarData,
  buildHomeTagsBarOptions,
  buildHomeStatusDonutOptions,
  type HomeTagsBarTheme,
  type HomeTagsBarDatum,
} from './homeChartData';

function renderChartEmptyState(el: HTMLElement, text: string): void {
  el.innerHTML = `<div class="chart-empty-state">${text}</div>`;
}

function clearChartEmptyState(el: HTMLElement): void {
  const empty = el.querySelector('.chart-empty-state');
  if (empty) empty.remove();
}

function hideChartLoading(el: HTMLElement): void {
  const loadingDiv = el.querySelector('.chart-loading-overlay');
  if (loadingDiv) loadingDiv.remove();
}

function updateG2Plot(
  charts: Record<string, any>,
  key: string,
  Plot: any,
  el: HTMLElement,
  options: Record<string, any>,
  data: any[],
): any {
  const current = charts[key];
  if (current?.changeData && charts[`${key}Element`] === el) {
    try {
      current.changeData(data);
      rememberHomeChartSize(charts, key, el);
      maybeRecolorAfterDrift();
      return current;
    } catch {}
  }
  try { current?.destroy?.(); } catch {}
  try { current?.dispose?.(); } catch {}
  const plot = new Plot(el, withHomeChartRenderPolicy({ ...options, data }));
  plot.render();
  charts[key] = plot;
  charts[`${key}Element`] = el;
  rememberHomeChartSize(charts, key, el);
  maybeRecolorAfterDrift();
  return plot;
}

interface HomeTrendRenderArgs {
  recordsTrendEl: HTMLElement | null;
  actorsTrendEl: HTMLElement | null;
  newWorksTrendEl: HTMLElement | null;
  range: { start: string; end: string };
  records: any[];
  actors: any[];
  newWorks: any[];
  colors: Record<string, string>;
  linePlot: any;
  charts: Record<string, any>;
  canRender: () => boolean;
  /** cycle-9 A2：只渲指定一张趋势图（首渲串行队列拆帧用）；缺省全渲。 */
  only?: 'records' | 'actors' | 'newWorks';
}

async function renderHomeTrendCharts(args: HomeTrendRenderArgs): Promise<void> {
  const { recordsTrendEl, actorsTrendEl, newWorksTrendEl, range, records, actors, newWorks, colors, linePlot, charts, canRender } = args;
  const doRecords = !args.only || args.only === 'records';
  const doActors = !args.only || args.only === 'actors';
  const doNewWorks = !args.only || args.only === 'newWorks';
  try {
    if (doRecords && recordsTrendEl) {
      await yieldToBrowser();
      if (!canRender()) return;
      hideChartLoading(recordsTrendEl);
      let data = ([] as any[]).concat(
        records.map((point: any) => ({ date: point.date, type: '总记录', value: point.total })),
        records.map((point: any) => ({ date: point.date, type: '已观看', value: point.viewed })),
        records.map((point: any) => ({ date: point.date, type: '已浏览', value: point.browsed })),
        records.map((point: any) => ({ date: point.date, type: '想看', value: point.want })),
      );
      const sum = data.reduce((total, point) => total + Number(point.value || 0), 0);
      if (!data.length) {
        data = [
          { date: range.start, type: '总记录', value: 0 },
          { date: range.end, type: '总记录', value: 0 },
          { date: range.start, type: '已观看', value: 0 },
          { date: range.end, type: '已观看', value: 0 },
          { date: range.start, type: '已浏览', value: 0 },
          { date: range.end, type: '已浏览', value: 0 },
          { date: range.start, type: '想看', value: 0 },
          { date: range.end, type: '想看', value: 0 },
        ];
      }
      const yAxis = sum <= 0 ? { min: 0, max: 1 } : { min: 0, nice: true };
      updateG2Plot(charts, 'recordsTrend', linePlot, recordsTrendEl, {
        xField: 'date', yField: 'value', seriesField: 'type', smooth: true, autoFit: false,
        legend: { position: 'top' }, tooltip: { shared: true }, yAxis,
        color: (datum: any) => ({
          '总记录': colors.primary,
          '已观看': colors.success,
          '已浏览': colors.info,
          '想看': colors.warning,
        } as Record<string, string>)[String(datum?.type)] || colors.primary,
      }, data);
      // 首渲补色（幂等）：线色与图例 marker 首渲已正确，这里统一走 op 兜底漂移场景。
      paintHomeG2PlotChart(charts, null, 'recordsTrend');
    }

    if (doActors && actorsTrendEl) {
      await yieldToBrowser();
      if (!canRender()) return;
      hideChartLoading(actorsTrendEl);
      let data = ([] as any[]).concat(
        actors.map((point: any) => ({ date: point.date, type: '总演员数', value: point.total })),
        actors.map((point: any) => ({ date: point.date, type: '女性', value: point.female })),
        actors.map((point: any) => ({ date: point.date, type: '男性', value: point.male })),
        actors.map((point: any) => ({ date: point.date, type: '拉黑', value: point.blacklisted })),
      );
      const sum = data.reduce((total, point) => total + Number(point.value || 0), 0);
      if (!data.length) {
        data = [
          { date: range.start, type: '总演员数', value: 0 },
          { date: range.end, type: '总演员数', value: 0 },
          { date: range.start, type: '女性', value: 0 },
          { date: range.end, type: '女性', value: 0 },
          { date: range.start, type: '男性', value: 0 },
          { date: range.end, type: '男性', value: 0 },
          { date: range.start, type: '拉黑', value: 0 },
          { date: range.end, type: '拉黑', value: 0 },
        ];
      }
      const yAxis = sum <= 0 ? { min: 0, max: 1 } : { min: 0, nice: true };
      updateG2Plot(charts, 'actorsTrend', linePlot, actorsTrendEl, {
        xField: 'date', yField: 'value', seriesField: 'type', smooth: true, autoFit: false,
        legend: { position: 'top' }, tooltip: { shared: true }, yAxis,
        color: (datum: any) => ({
          '总演员数': colors.primary,
          '女性': colors.success,
          '男性': colors.info,
          '拉黑': colors.danger,
        } as Record<string, string>)[String(datum?.type)] || colors.primary,
      }, data);
      paintHomeG2PlotChart(charts, null, 'actorsTrend');
    }

    if (doNewWorks && newWorksTrendEl) {
      await yieldToBrowser();
      if (!canRender()) return;
      hideChartLoading(newWorksTrendEl);
      let data = ([] as any[]).concat(
        newWorks.map((point: any) => ({ date: point.date, type: '当天总量', value: point.total })),
        newWorks.map((point: any) => ({ date: point.date, type: '未读', value: point.unread })),
        newWorks.map((point: any) => ({ date: point.date, type: '已读', value: Math.max(0, (point.total || 0) - (point.unread || 0)) })),
      );
      const sum = data.reduce((total, point) => total + Number(point.value || 0), 0);
      if (!data.length) {
        data = [
          { date: range.start, type: '当天总量', value: 0 },
          { date: range.end, type: '当天总量', value: 0 },
          { date: range.start, type: '未读', value: 0 },
          { date: range.end, type: '未读', value: 0 },
          { date: range.start, type: '已读', value: 0 },
          { date: range.end, type: '已读', value: 0 },
        ];
      }
      const yAxis = sum <= 0 ? { min: 0, max: 1 } : { min: 0, nice: true };
      updateG2Plot(charts, 'newWorksTrend', linePlot, newWorksTrendEl, {
        xField: 'date', yField: 'value', seriesField: 'type', smooth: true, autoFit: false,
        legend: { position: 'top' }, tooltip: { shared: true }, yAxis,
        color: (datum: any) => ({
          '当天总量': colors.primary,
          '未读': colors.warning,
          '已读': colors.success,
        } as Record<string, string>)[String(datum?.type)] || colors.primary,
      }, data);
      paintHomeG2PlotChart(charts, null, 'newWorksTrend');
    }
  } catch {}
}

let homeChartsThemeListenerBound = false;
let homeChartsPageLifecycleBound = false;
let homeOverviewRefreshPromise: Promise<void> | null = null;
let homeOverviewInitialized = false;
let homeOverviewNeedsRender = false;
let homeOverviewHasRendered = false;
let homeNewWorksDailyStatRefreshed = false;
// cycle-13：主题切换不再全量刷新。渲染 pass 结束时的数据快照，主题变化时
// buildHome*RecolorPatches 据此生成「只改颜色」的 patch，直接打到已有实例。
let lastHomeChartsRecolorContext: HomeChartsRecolorContext | null = null;
// 渲染 pass 开始时的 data-theme 戳：pass 进行中若切了主题（闭包已取旧色），
// 图表任务完成后轻量 recolor 兜底，避免个别图留在旧主题色。
let homeChartsPassTheme: string | null = null;
// home 后台期间主题切换过：tab:show 回来时轻量 recolor（不重拉数据）。
let homeThemeChangedWhileInactive = false;

function currentThemeStamp(): string {
  try {
    return document.documentElement.getAttribute('data-theme') || 'light';
  } catch {
    return 'light';
  }
}

function themeDriftedSincePass(): boolean {
  return homeChartsPassTheme !== null && currentThemeStamp() !== homeChartsPassTheme;
}

/** 渲染 pass（或其内部图表任务）发现主题已漂移 → 轻量 recolor 兜底（幂等、廉价）。 */
function maybeRecolorAfterDrift(): void {
  if (!themeDriftedSincePass()) return;
  try {
    recolorHomeCharts();
  } catch {}
}

/**
 * cycle-13：主题切换只改颜色，不拉数据、不重建图表。
 * 守卫：home 在前台且存在上次渲染 pass 的数据快照，否则 no-op。
 */
export function recolorHomeCharts(): void {
  if (!isHomeTabActive()) return;
  const ctx = lastHomeChartsRecolorContext;
  if (!ctx) return;
  try {
    const colors = readHomeChartColors();
    const isDark = currentThemeStamp() === 'dark';
    const HC = (window as any).__HOME_CHARTS__;
    if (!HC) return;
    const page = Number((HC.__tagsTopPager?.page ?? 0) || 0);
    recolorHomeChartsInPlace(HC, ctx, colors, isDark, page);
  } catch {}
}

const homeChartLifecycle = createHomeChartLifecycle();

function isHomeTabActive(): boolean {
  try {
    const activeTab = document.querySelector<HTMLElement>('.tab-content.active');
    return document.visibilityState !== 'hidden' && (!activeTab || activeTab.id === 'tab-home');
  } catch {
    return false;
  }
}

function isHomeChartSessionActive(session: HomeChartSession): boolean {
  return homeChartLifecycle.isCurrent(session) && isHomeTabActive();
}

export function disposeHomeCharts(options: { preserveOverviewRender?: boolean } = {}): void {
  homeChartLifecycle.dispose();
  if (options.preserveOverviewRender !== true) homeOverviewNeedsRender = false;
  if (options.preserveOverviewRender !== true) lastHomeChartsRecolorContext = null;
  homeOverviewHasRendered = false;
  const charts = (window as any).__HOME_CHARTS__ as Record<string, unknown> | undefined;
  if (!charts) return;
  try {
    const trendRenderTask = charts.__trendRenderTask as { cancel?: () => void } | undefined;
    trendRenderTask?.cancel?.();
    delete charts.__trendRenderTask;
  } catch {}
  try {
    const resizeCleanup = charts._resizeCleanup;
    if (typeof resizeCleanup === 'function') resizeCleanup();
  } catch {}
  try {
    homeChartSizeCache = {};
    if (homeChartSizeSyncTimer !== null) { window.clearTimeout(homeChartSizeSyncTimer); homeChartSizeSyncTimer = null; }
  } catch {}
  disposeChartRegistry(charts);
}

// cycle-12 G2Plot 另案：图表 autoFit 全部关闭后，G2 不再给每个图表容器挂 ResizeObserver，
// 消除 tab 隐藏→重显时 8 图同步重绘的 home 再激活长任务。尺寸变化（窗口 resize / tab 重显）
// 统一走 debounce 后的 syncHomeChartSizes：容器尺寸未变不重绘（尺寸缓存），
// G2Plot 用 changeSize(w,h)，echarts 用 resize()。
const HOME_CHART_SIZE_SYNC_KEYS = [
  'statusDonut','newWorksBars','activityTrend','tagsTop','tagsChange','newTagsTop','recordsTrend','actorsTrend','newWorksTrend',
];
const HOME_CHART_SIZE_SYNC_DEBOUNCE_MS = 150;
let homeChartSizeCache: Record<string, { w: number; h: number }> = {};
let homeChartSizeSyncTimer: number | null = null;
let homeChartsSizeSyncBound = false;

function getHomeChartElement(HC: Record<string, any>, key: string): HTMLElement | null {
  try {
    const c = HC[key];
    if (!c) return null;
    let el: any = null;
    if (typeof c.getContainer === 'function') { try { el = c.getContainer(); } catch {} }
    if (!el && typeof c.getDom === 'function') { try { el = c.getDom(); } catch {} }
    if (!el) el = c.container;
    if (!el) el = HC[`${key}Element`];
    return el instanceof HTMLElement ? el : null;
  } catch { return null; }
}

function syncHomeChartSizes(HC: Record<string, any>): void {
  try {
    for (const key of HOME_CHART_SIZE_SYNC_KEYS) {
      const c = HC[key];
      if (!c) continue;
      const el = getHomeChartElement(HC, key);
      if (!el) continue;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) continue; // 容器 0x0（tab 隐藏中），等下次 tab:show 再补
      const cached = homeChartSizeCache[key];
      if (cached && cached.w === w && cached.h === h) continue;
      let resized = false;
      if (typeof c.changeSize === 'function') {
        try { c.changeSize(w, h); resized = true; } catch {}
      } else if (typeof c.resize === 'function') {
        try { c.resize(); resized = true; } catch {}
      }
      if (resized) homeChartSizeCache[key] = { w, h };
    }
  } catch {}
}

function rememberHomeChartSize(HC: Record<string, any>, key: string, el: HTMLElement | null): void {
  try {
    if (!el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w && h) homeChartSizeCache[key] = { w, h };
  } catch {}
}

function scheduleHomeChartSizeSync(delayMs: number = HOME_CHART_SIZE_SYNC_DEBOUNCE_MS): void {
  try {
    if (homeChartSizeSyncTimer !== null) window.clearTimeout(homeChartSizeSyncTimer);
    homeChartSizeSyncTimer = window.setTimeout(() => {
      homeChartSizeSyncTimer = null;
      // cycle-12 保活防护：home 非前台时不做尺寸同步（保活方案下隐藏容器仍可能有实际布局尺寸，
      // 避免窗口 resize 时对不可见图表做无效 changeSize）；tab:show 后的 60ms 补偿会补上。
      if (!isHomeTabActive()) return;
      const HC = (window as any).__HOME_CHARTS__;
      if (HC) syncHomeChartSizes(HC);
    }, Math.max(0, delayMs));
  } catch {}
}

function bindHomeChartsSizeSync(): void {
  if (homeChartsSizeSyncBound) return;
  homeChartsSizeSyncBound = true;
  try {
    const onResize = () => scheduleHomeChartSizeSync();
    window.addEventListener('resize', onResize);
    const W: any = window as any;
    const HC: any = (W.__HOME_CHARTS__ = W.__HOME_CHARTS__ || {});
    try { if (typeof HC._resizeCleanup === 'function') HC._resizeCleanup(); } catch {}
    HC._resizeCleanup = () => {
      window.removeEventListener('resize', onResize);
      homeChartsSizeSyncBound = false;
      if (homeChartSizeSyncTimer !== null) { window.clearTimeout(homeChartSizeSyncTimer); homeChartSizeSyncTimer = null; }
    };
  } catch {}
}

function bindHomeChartsPageLifecycle(): void {
  if (homeChartsPageLifecycleBound) return;
  homeChartsPageLifecycleBound = true;
  try {
    window.addEventListener('pagehide', () => disposeHomeCharts());
    window.addEventListener('tab:hide', (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string }>).detail;
      if (detail?.tabId !== 'tab-home') return;
      // 隐藏时使未完成的异步渲染失效，但保留已绘制的图表表面供恢复时复用。
      homeChartLifecycle.cancel();
    });
    window.addEventListener('tab:show', (event: Event) => {
      const detail = (event as CustomEvent<{ tabId?: string }>).detail;
      if (detail?.tabId !== 'tab-home') return;
      // 隐藏→重显后容器尺寸可能已变（窗口 resize），补一次去抖尺寸同步；尺寸未变则不会重绘。
      scheduleHomeChartSizeSync(60);
      // cycle-13：home 隐藏期间切过主题 → 回前台轻量 recolor（不重拉数据）。
      if (homeThemeChangedWhileInactive) {
        homeThemeChangedWhileInactive = false;
        try { recolorHomeCharts(); } catch {}
      }
    });
  } catch {}
}

function bindHomeChartsThemeListener(): void {
  if (homeChartsThemeListenerBound) return;
  homeChartsThemeListenerBound = true;
  try {
    const onThemeChange = () => {
      // cycle-13：主题切换不再触发全量刷新（加载遮罩 + 重拉 DB）。
      // 前台 → 轻量 recolor；后台 → 只置位，tab:show 回来时轻量 recolor。
      if (!isHomeTabActive()) {
        homeThemeChangedWhileInactive = true;
        return;
      }
      try { recolorHomeCharts(); } catch {}
    };
    themeManager.onThemeChange(onThemeChange);
  } catch {}
}

/** L-4（cycle-5 S1-A）：视口外图表懒渲染——图表容器进入视口（200px 预缘）前不启动渲染；
 * 会话失效（被顶替 / tab 隐藏 / pagehide）立即 resolve，由调用方 canRender 门禁跳过渲染。 */
function whenChartShellVisible(shell: HTMLElement | null, session: HomeChartSession): Promise<void> {
  if (!shell || typeof IntersectionObserver === 'undefined') return Promise.resolve();
  try {
    const rect = shell.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (rect.bottom > -200 && rect.top < vh + 200) return Promise.resolve();
  } catch { return Promise.resolve(); }
  return new Promise<void>(resolve => {
    let done = false;
    let io: IntersectionObserver | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      io?.disconnect();
      session.signal.removeEventListener('abort', finish);
      resolve();
    };
    io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) { finish(); break; }
      }
    }, { root: null, rootMargin: '200px 0px' });
    session.signal.addEventListener('abort', finish, { once: true });
    io.observe(shell);
  });
}

async function renderHomeChartsWithEcharts(
  session: HomeChartSession,
  plan: HomeChartRenderPlan,
): Promise<void> {
  try {
    const canRender = () => isHomeChartSessionActive(session);
    if (!canRender()) return;
    installCanvasDirectionGuard();
    try { await ensureBackgroundReady(); } catch {}
    if (!canRender()) return;
    const statusShell = getChartShell('homeStatusDonut') as HTMLDivElement | null;
    const barsShell = getChartShell('homeNewWorksBars') as HTMLDivElement | null;
    const recordsTrendShell = getChartShell('homeRecordsTrend') as HTMLDivElement | null;
    const actorsTrendShell = getChartShell('homeActorsTrend') as HTMLDivElement | null;
    const newWorksTrendShell = getChartShell('homeNewWorksTrend') as HTMLDivElement | null;
    const tagsShell = getChartShell('homeTagsTop') as HTMLDivElement | null;
    const changeShell = getChartShell('homeTagsChange') as HTMLDivElement | null;
    const newTagsShell = getChartShell('homeNewTagsTop') as HTMLDivElement | null;
    const statusEl = plan.enabled.status ? getChartBody(statusShell) : null;
    const barsEl = plan.enabled.bars ? getChartBody(barsShell) : null;
    const recordsTrendEl = plan.enabled.recordsTrend ? getChartBody(recordsTrendShell) : null;
    const actorsTrendEl = plan.enabled.actorsTrend ? getChartBody(actorsTrendShell) : null;
    const newWorksTrendEl = plan.enabled.newWorksTrend ? getChartBody(newWorksTrendShell) : null;
    const tagsEl = plan.enabled.tags ? getChartBody(tagsShell) : null;
    const changeEl = plan.enabled.change ? getChartBody(changeShell) : null;
    const newTagsEl = plan.enabled.newTags ? getChartBody(newTagsShell) : null;
    if (!statusEl && !barsEl && !recordsTrendEl && !actorsTrendEl && !newWorksTrendEl && !tagsEl && !changeEl && !newTagsEl) return;
    const ech = await ensureEchartsLoaded();
    if (!ech) return;
    const W: any = window as any;
    const HC: any = (W.__HOME_CHARTS__ = W.__HOME_CHARTS__ || {});
    const getChart = (el: HTMLElement | null, key: string) => {
      if (!el) return null;
      const cur = HC[key];
      if (cur && cur.getDom && cur.getDom() === el) return cur;
      if (cur && cur.dispose) { try { cur.dispose(); } catch {} }
      const inst = ech.init(el, undefined, getHomeEchartsInitOptions());
      HC[key] = inst;
      rememberHomeChartSize(HC, key, el);
      return inst;
    };
    // 图表尺寸同步统一走 bindHomeChartsSizeSync（window resize 去抖 + tab:show 补偿，
    // 兼容 G2Plot changeSize 与 echarts resize），此处不再单独绑定。
    // cycle-13：颜色统一走 readHomeChartColors()（与 recolor 共用唯一颜色来源）
    const COLORS: any = readHomeChartColors();
    const fmtDate = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };
    let s: any = null, w: any = null, insRange: any = null, insAll: any = null, viewsArrRange: any[] = [];
    // cycle-13：提升给 recolor 上下文用（ECharts 路径标签 Top 数据源）
    let tagsFull: Array<{ name: string; count: number }> = [];
    const parse = (s: string) => { try { const [Y,M,D] = String(s||'').split('-').map((n) => Number(n)); return new Date(Y, (M||1)-1, D||1); } catch { return new Date(); } };
    const msDay = 24*60*60*1000;
    try {
      const stats = await loadHomeStatsSnapshot();
      s = stats.viewedStats;
      w = stats.newWorksStats;
    } catch {}
    try {
      const { start: startStr, end: endStr } = getHomeChartsRange();
      const sDate = parse(startStr), eDate = parse(endStr);
      const span = Math.max(1, Math.round((eDate.getTime() - sDate.getTime())/msDay) + 1);
      const prevEnd = new Date(sDate.getTime() - msDay);
      const prevStart = new Date(prevEnd.getTime() - (span - 1) * msDay);
      const prevArr = await dbInsViewsRange(fmtDate(prevStart), fmtDate(prevEnd));
      viewsArrRange = await dbInsViewsRange(startStr, endStr);
      insRange = aggregateMonthly(viewsArrRange || [], { topN: 8, previousDays: prevArr || [] });
      try { console.info('[INSIGHTS] home echarts range', { start: startStr, end: endStr, views: (viewsArrRange || []).length, trend: Array.isArray(insRange?.trend) ? insRange.trend.length : 0 }); } catch {}
    } catch {}
    if (!canRender()) return;

    try {
      if (statusEl) {
        // L-4：状态分布卡在视口外时等待滚入再渲染
        await whenChartShellVisible(statusShell, session);
        if (!canRender()) return;
        const c = getChart(statusEl, 'statusDonut');
        if (c) {
          const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
          const data = [
            { name: '已观看', value: s?.byStatus?.viewed ?? 0, color: isDark ? '#4ade80' : COLORS.success },
            { name: '已浏览', value: s?.byStatus?.browsed ?? 0, color: isDark ? '#2dd4bf' : COLORS.info },
            { name: '想看', value: s?.byStatus?.want ?? 0, color: isDark ? '#fbbf24' : COLORS.warning },
          ];
          const total = data.reduce((s, d) => s + Number(d.value || 0), 0);
          c.setOption({
            tooltip: { trigger: 'item', confine: true },
            legend: {
              orient: 'horizontal',
              left: 'center',
              bottom: 2,
              itemWidth: 10,
              itemHeight: 10,
              icon: 'circle',
              textStyle: { color: COLORS.muted, fontSize: 12 },
            },
            graphic: [{
              type: 'text', left: 'center', top: 'middle', z: 10,
              style: {
                text: `总数\n${total}`,
                textAlign: 'center',
                fill: COLORS.text,
                lineHeight: 18,
                fontSize: 14,
                fontWeight: 700,
              }
            }],
            series: [
              {
                type: 'pie',
                radius: ['46%', '72%'],
                center: ['50%', '42%'],
                avoidLabelOverlap: false,
                minAngle: 6,
                itemStyle: {
                  borderRadius: 12,
                  borderWidth: 2,
                  borderColor: COLORS.pieBorder,
                  shadowBlur: isDark ? 10 : 6,
                  shadowColor: isDark ? 'rgba(15, 23, 42, 0.35)' : 'rgba(15, 23, 42, 0.10)',
                },
                label: { show: true, position: 'inside', color: '#fff', fontWeight: 700, formatter: ({ value }: any) => `${value ?? 0}` },
                labelLine: { show: false },
                emphasis: { label: { show: true, fontWeight: 'bold' } },
                data: data.map(d => ({ name: d.name, value: d.value, itemStyle: { color: d.color } }))
              }
            ]
          });
        }
      }
    } catch {}

    try {
      if (barsEl) {
        if (!canRender()) return;
        const c = getChart(barsEl, 'newWorksBars');
        if (c) {
          const vals = [w?.today ?? 0, w?.week ?? 0, w?.unread ?? 0];
          const cats = ['今日发现', '本周发现', '未读'];
          c.setOption({
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
            grid: { left: 50, right: 12, top: 10, bottom: 10 },
            xAxis: { type: 'category', data: cats, axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
            yAxis: { type: 'value', axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted }, splitLine: { lineStyle: { color: COLORS.border } } },
            series: [{ type: 'bar', data: vals, itemStyle: { color: COLORS.primary, borderRadius: [6,6,0,0] }, barMaxWidth: 22 }]
          });
        }
      }
    } catch {}

    try {
      if (tagsEl) {
        if (!canRender()) return;
        const full = await getTagsTopFromRecords(50);
        tagsFull = full;
        if (!canRender()) return;
        const pager = document.getElementById('homeTagsPager') as HTMLDivElement | null;
        const prevBtn = document.getElementById('homeTagsPrevBtn') as HTMLButtonElement | null;
        const nextBtn = document.getElementById('homeTagsNextBtn') as HTMLButtonElement | null;
        const pageText = document.getElementById('homeTagsPageText') as HTMLSpanElement | null;
        const pageSize = HOME_TAGS_BAR_PAGE_SIZE;
        const totalPages = Math.max(1, Math.ceil(full.length / pageSize));
        const color = (idx: number) => ['#60a5fa','#34d399','#fbbf24','#f472b6','#a78bfa','#f59e0b','#ef4444','#06b6d4','#84cc16','#fb7185'][idx % 10];
        let chart: any = null;

        const ctrl: any = {
          page: 0,
          render() {
            if (!chart) chart = getChart(tagsEl, 'tagsTop');
            if (!chart) return;
              const start = this.page * pageSize;
              const pageData = full.slice(start, start + pageSize);
              const option = {
                dataset: [{ source: pageData.map((d, i) => ({ label: d.name, value: d.count, color: color(i) })) }],
                grid: { left: 80, right: 12, top: 10, bottom: 10 },
                xAxis: { type: 'value', axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
                yAxis: { type: 'category', axisTick: { show: false }, axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
                series: [{ type: 'bar', encode: { x: 'value', y: 'label' }, label: { show: true, position: 'right', color: COLORS.text }, itemStyle: { color: (p: any) => p.data.color, borderRadius: [0,6,6,0] }, barMaxWidth: 18 }]
              };
              try { chart.setOption(option as any, true); } catch { chart.setOption(option as any); }
              this.updatePager();
              maybeRecolorAfterDrift();
          },
          updatePager() {
            try { if (pageText) pageText.textContent = `${this.page + 1}/${totalPages}`; } catch {}
            try { if (prevBtn) prevBtn.disabled = (this.page <= 0); } catch {}
            try { if (nextBtn) nextBtn.disabled = ((this.page + 1) >= totalPages); } catch {}
          }
        };
        (W as any).__HOME_CHARTS__.__tagsTopPager = ctrl;
        const renderTask = scheduleHomeChartRender(() => {
          void whenChartShellVisible(tagsShell, session).then(() => {
            if (canRender()) ctrl.render();
          });
        });
        (W as any).__HOME_CHARTS__.__tagsTopRenderTask = renderTask;

        if (pager) {
          if (prevBtn && !(prevBtn as any)._bound) {
            prevBtn.onclick = () => {
              const P = (W as any).__HOME_CHARTS__?.__tagsTopPager; if (!P) return;
              if (P.page > 0) { P.page--; P.render(); }
            };
            (prevBtn as any)._bound = true;
          }
          if (nextBtn && !(nextBtn as any)._bound) {
            nextBtn.onclick = () => {
              const P = (W as any).__HOME_CHARTS__?.__tagsTopPager; if (!P) return;
              if ((P.page + 1) < totalPages) { P.page++; P.render(); }
            };
            (nextBtn as any)._bound = true;
          }
        }
      }
    } catch {}

    try {
      if (changeEl) {
        if (!canRender()) return;
        const c = getChart(changeEl, 'tagsChange');
        if (c) {
          const rising = Array.isArray((insRange as any)?.changes?.risingDetailed) ? (insRange as any).changes.risingDetailed : [];
          const falling = Array.isArray((insRange as any)?.changes?.fallingDetailed) ? (insRange as any).changes.fallingDetailed : [];
          const changes = ([] as any[])
            .concat(rising.map((d: any) => ({ name: d.name, change: Number((d.diffRatio || 0) * 100) })))
            .concat(falling.map((d: any) => ({ name: d.name, change: Number((d.diffRatio || 0) * 100) })))
            .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
            .slice(0, 10);
          const cats = changes.map((r: any) => r.name);
          const vals = changes.map((r: any) => Number(r.change || 0));
          c.setOption({
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p: any) => {
              const v = Array.isArray(p) ? (p[0]?.value ?? 0) : (p?.value ?? 0);
              const sign = v > 0 ? '+' : '';
              return `${sign}${v.toFixed ? v.toFixed(2) : v}%`;
            } },
            grid: { left: 80, right: 12, top: 10, bottom: 10 },
            xAxis: { type: 'value', axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted, formatter: '{value}%' }, splitLine: { lineStyle: { color: COLORS.border } } },
            yAxis: { type: 'category', data: cats, axisTick: { show: false }, axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
            series: [{
              type: 'bar', data: vals.map((v: number) => ({ value: v, itemStyle: { color: v >= 0 ? '#16a34a' : '#ef4444', borderRadius: [0,6,6,0] } })),
              barMaxWidth: 18, label: { show: true, position: 'right', color: COLORS.text, formatter: (p: any) => `${p.value > 0 ? '+' : ''}${(p.value as number).toFixed ? (p.value as number).toFixed(2) : p.value}%` }
            }]
          });
        }
      }
    } catch {}

    // 新增标签 Top 5（ECharts）
    try {
      if (newTagsEl) {
        if (!canRender()) return;
        const c = getChart(newTagsEl, 'newTagsTop');
        if (c) {
          const list = Array.isArray((insRange as any)?.changes?.newTagsDetailed) ? (insRange as any).changes.newTagsDetailed : [];
          const top = list.slice(0, 5);
          c.setOption({
            dataset: [{ source: top.map((d: any, i: number) => ({ label: d.name, value: Number(d.count || 0), color: ['#60a5fa','#34d399','#fbbf24','#f472b6','#a78bfa'][i % 5] })) }],
            grid: { left: 80, right: 12, top: 10, bottom: 10 },
            xAxis: { type: 'value', axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
            yAxis: { type: 'category', axisTick: { show: false }, axisLine: { lineStyle: { color: COLORS.border } }, axisLabel: { color: COLORS.muted } },
            series: [{ type: 'bar', encode: { x: 'value', y: 'label' }, label: { show: true, position: 'right', color: COLORS.text }, itemStyle: { color: (p: any) => p.data.color, borderRadius: [0,6,6,0] }, barMaxWidth: 18 }]
          });
        }
      }
    } catch {}

    // cycle-13：ECharts 路径数据快照（趋势图不渲染，三趋势为空数组）。
    lastHomeChartsRecolorContext = {
      renderer: 'echarts',
      s,
      w,
      ins: insRange,
      tagsTop: tagsFull,
      records: [],
      actors: [],
      newWorks: [],
    };
    maybeRecolorAfterDrift();

  } catch {}
}

function getHomeOverviewStages(
  range: { start: string; end: string },
  needs: {
    statusStats: boolean;
    newWorksStats: boolean;
    tagsTop: boolean;
    trends: boolean;
    insights: boolean;
  } = {
    statusStats: true,
    newWorksStats: true,
    tagsTop: true,
    trends: true,
    insights: true,
  },
) {
  const emptyViews = () => Promise.resolve([]);
  const emptyStats = () => Promise.resolve({});
  const emptyTags = () => Promise.resolve([] as Array<{ name: string; count: number }>);
  return loadHomeOverviewStages(range, {
    viewedStats: needs.statusStats
      ? () => loadHomeStatsSnapshot().then((stats) => stats.viewedStats)
      : emptyStats,
    newWorksStats: needs.newWorksStats
      ? () => loadHomeStatsSnapshot().then((stats) => stats.newWorksStats)
      : emptyStats,
    previousViews: needs.insights
      ? (startDate, endDate) => dbInsViewsRange(startDate, endDate).catch(() => [])
      : emptyViews,
    currentViews: needs.insights
      ? (startDate, endDate) => dbInsViewsRange(startDate, endDate).catch(() => [])
      : emptyViews,
    tagsTop: needs.tagsTop
      ? (limit) => getTagsTopFromRecords(limit)
      : emptyTags,
    recordsTrend: needs.trends
      ? (startDate, endDate, mode) => dbTrendsRecordsRange(startDate, endDate, mode).catch(() => [])
      : emptyViews,
    actorsTrend: needs.trends
      ? (startDate, endDate, mode) => dbTrendsActorsRange(startDate, endDate, mode).catch(() => [])
      : emptyViews,
    newWorksTrend: needs.trends
      ? (startDate, endDate, mode) => dbTrendsNewWorksRange(startDate, endDate, mode).catch(() => [])
      : emptyViews,
  });

}

async function renderHomeCharts(): Promise<void> {
  try {
    if (!isHomeTabActive()) return;
    const session = homeChartLifecycle.begin();
    homeChartsPassTheme = currentThemeStamp();
    const plan = getHomeChartRenderPlan(readHomeChartDiagnosticConfig());
    if (!Object.values(plan.enabled).some(Boolean)) {
      if (isHomeChartSessionActive(session)) homeOverviewHasRendered = true;
      return;
    }
    bindHomeChartsPageLifecycle();
    bindHomeChartsSizeSync();
    installCanvasDirectionGuard();
    bindHomeChartsThemeListener();
    try { await ensureBackgroundReady(); } catch {}
    if (!isHomeChartSessionActive(session)) return;
    const statusShell = getChartShell('homeStatusDonut') as HTMLDivElement | null;
    const barsShell = getChartShell('homeNewWorksBars') as HTMLDivElement | null;
    const trendShell = getChartShell('homeActivityTrend') as HTMLDivElement | null;
    const tagsShell = getChartShell('homeTagsTop') as HTMLDivElement | null;
    const changeShell = getChartShell('homeTagsChange') as HTMLDivElement | null;
    const newTagsShell = getChartShell('homeNewTagsTop') as HTMLDivElement | null;
    const recordsTrendShell = getChartShell('homeRecordsTrend') as HTMLDivElement | null;
    const actorsTrendShell = getChartShell('homeActorsTrend') as HTMLDivElement | null;
    const newWorksTrendShell = getChartShell('homeNewWorksTrend') as HTMLDivElement | null;
    const statusEl = plan.enabled.status ? getChartBody(statusShell) : null;
    const barsEl = plan.enabled.bars ? getChartBody(barsShell) : null;
    const trendEl = null;
    const tagsEl = plan.enabled.tags ? getChartBody(tagsShell) : null;
    const changeEl = plan.enabled.change ? getChartBody(changeShell) : null;
    const newTagsEl = plan.enabled.newTags ? getChartBody(newTagsShell) : null;
    const recordsTrendEl = plan.enabled.recordsTrend ? getChartBody(recordsTrendShell) : null;
    const actorsTrendEl = plan.enabled.actorsTrend ? getChartBody(actorsTrendShell) : null;
    const newWorksTrendEl = plan.enabled.newWorksTrend ? getChartBody(newWorksTrendShell) : null;
    if (!statusEl && !barsEl && !trendEl && !tagsEl && !changeEl && !newTagsEl && !recordsTrendEl && !actorsTrendEl && !newWorksTrendEl) return;
    if (newWorksTrendEl && !homeNewWorksDailyStatRefreshed) {
      try { await dbNewWorksDailyStatRefresh(); } catch {}
      homeNewWorksDailyStatRefreshed = true;
    }
    
    // 显示加载动画（使用绝对定位覆盖层，不清空容器）
    const showLoading = (el: HTMLElement) => {
      // 移除旧的加载层
      const oldLoading = el.querySelector('.chart-loading-overlay');
      if (oldLoading) oldLoading.remove();
      
      // 添加新的加载层
      const loadingDiv = document.createElement('div');
      loadingDiv.className = 'chart-loading-overlay';
      loadingDiv.innerHTML = '<div class="chart-loading"><div class="chart-spinner"></div><div class="chart-loading-text">加载中...</div></div>';
      el.style.position = 'relative';
      el.appendChild(loadingDiv);
    };
    
    // 隐藏加载动画
    const hideLoading = (el: HTMLElement) => {
      const loadingDiv = el.querySelector('.chart-loading-overlay');
      if (loadingDiv) loadingDiv.remove();
    };
    
    const chartElements = [statusEl, barsEl, tagsEl, changeEl, newTagsEl, recordsTrendEl, actorsTrendEl, newWorksTrendEl].filter(Boolean) as HTMLElement[];
    chartElements.forEach(showLoading);
    if (plan.renderer === 'echarts') {
      await renderHomeChartsWithEcharts(session, plan);
      if (isHomeChartSessionActive(session)) homeOverviewHasRendered = true;
      return;
    }
    const G2P: any = await ensureG2PlotLoadedDeferred(session, homeOverviewHasRendered);
    if (!isHomeChartSessionActive(session)) return;
    if (!G2P) {
      if (plan.renderer === 'g2plot') return;
      await renderHomeChartsWithEcharts(session, plan);
      if (isHomeChartSessionActive(session)) homeOverviewHasRendered = true;
      return;
    }
    const { Column, Line, Bar, Pie } = G2P;
    const W: any = window as any;
    const HC: any = (W.__HOME_CHARTS__ = W.__HOME_CHARTS__ || {});
    const summaryRenderQueue = createHomeChartRenderQueue();
    HC.__summaryRenderQueue = summaryRenderQueue;
    // cycle-9 A2：G2Plot 首渲 5 图（趋势 3 Line + 状态 donut + 新作品 bars）统一进一条串行队列，
    // 任务间强制让 2 帧。旧实现趋势(3图)/donut/bars 各排独立空闲回调（timeout 2500ms），
    // 5 张重渲染挤同一空闲窗（基线：2.8–5.1s 内 9 帧 ≥100ms，含一个 223ms longtask）。
    // 队列每 pass 新建，死亡 session 的任务体由 session 校验自然失效，无需跨 pass cancel。
    const firstRenderQueue = createHomeChartRenderQueue({ timeoutMs: 2500, gapFrames: 2 });
    HC.__firstRenderQueue = firstRenderQueue;
    // cycle-13：颜色统一走 readHomeChartColors()（与 recolor 共用唯一颜色来源）
    const COLORS = readHomeChartColors();
    const r = getHomeChartsRange();
    let s: any = null, w: any = null, ins: any = null, homeTagsTop: Array<{ name: string; count: number }> = [];
    let homeTrendRecords: any[] = [], homeTrendActors: any[] = [], homeTrendNewWorks: any[] = [];
    let overviewSummary: Promise<{ viewedStats: any; newWorksStats: any; tagsTop: Array<{ name: string; count: number }> }> = Promise.resolve({ viewedStats: {}, newWorksStats: {}, tagsTop: [] });
    try {
      const overviewStages = getHomeOverviewStages(r, plan.needs);
      const trendData = await overviewStages.trends;
      overviewSummary = overviewStages.summary;
      ins = trendData.insights;
      homeTrendRecords = trendData.trends.records;
      homeTrendActors = trendData.trends.actors;
      homeTrendNewWorks = trendData.trends.newWorks;
      try { console.info('[INSIGHTS] home g2plot range', { start: r.start, end: r.end, trend: Array.isArray(ins?.trend) ? ins.trend.length : 0 }); } catch {}
    } catch {}

    // 趋势图不是首屏交互必需项，延迟到空闲时段，避免阻塞摘要和导航响应。
    // cycle-9 A2：3 张趋势图从「1 个任务串行渲 3 图」拆成 3 个独立任务入队，
    // 图与图之间由队列强制让帧，避免与 donut/bars/tagsTop 堆在同一空闲窗。
    try {
      const trendArgs = {
        recordsTrendEl,
        actorsTrendEl,
        newWorksTrendEl,
        range: r,
        records: homeTrendRecords,
        actors: homeTrendActors,
        newWorks: homeTrendNewWorks,
        colors: COLORS,
        linePlot: Line,
        charts: HC,
        canRender: () => isHomeChartSessionActive(session),
      };
      firstRenderQueue.enqueue(() => renderHomeTrendCharts({ ...trendArgs, only: 'records' }));
      firstRenderQueue.enqueue(() => renderHomeTrendCharts({ ...trendArgs, only: 'actors' }));
      firstRenderQueue.enqueue(() => renderHomeTrendCharts({ ...trendArgs, only: 'newWorks' }));
    } catch {}

    try {
      const summary = await overviewSummary;
      if (!isHomeChartSessionActive(session)) return;
      s = summary.viewedStats;
      w = summary.newWorksStats;
      homeTagsTop = summary.tagsTop;
      try { console.info('[INSIGHTS] home g2plot summary ready', { tagsTop: homeTagsTop.length }); } catch {}
    } catch {}

    // cycle-13：数据快照就绪（s/w/ins/趋势/tagsTop）→ 写 recolor 上下文。
    // 此后主题切换只走轻量 recolor，不再全量刷新。
    lastHomeChartsRecolorContext = {
      renderer: 'g2plot',
      s,
      w,
      ins,
      tagsTop: homeTagsTop,
      records: homeTrendRecords,
      actors: homeTrendActors,
      newWorks: homeTrendNewWorks,
    };
    maybeRecolorAfterDrift();

    // cycle-9 A2：状态 donut 进首渲串行队列（保留 L-4 视口滚入门控；
    // 主流程不再内联等待渲染，summary 就绪后任务体直接取闭包数据）
    try {
      if (statusEl) {
        firstRenderQueue.enqueue(async () => {
          if (!isHomeChartSessionActive(session)) return;
          // L-4：状态分布卡在视口外时等待滚入再渲染（首屏只渲染趋势行）
          await whenChartShellVisible(statusShell, session);
          if (!isHomeChartSessionActive(session)) return;
          hideLoading(statusEl);
          const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
          const data = buildHomeStatusData(s, COLORS, isDark);
          const total = data.reduce((sum, datum) => sum + Number(datum.value || 0), 0);
          const statusOptions = buildHomeStatusDonutOptions(COLORS, total);
          // 扇区顺序固定为 已观看→想看→已浏览（数据本身仍按 已观看→已浏览→想看 供其它消费方使用）：
          // 配合 startAngle/endAngle 让 已观看 落左半、想看 右上、已浏览 右下，与设计稿的标注位一致。
          const chartData = data.length === 3 ? [data[0], data[2], data[1]] : data;
          updateG2Plot(HC, 'statusDonut', Pie, statusEl, {
            angleField: 'value',
            colorField: 'name',
            autoFit: false,
            radius: 0.72,
            innerRadius: 0.46,
            startAngle: Math.PI / 2,
            endAngle: Math.PI * 5 / 2,
            legend: false,
            label: statusOptions.label,
            labelLine: statusOptions.labelLine,
            statistic: {
              title: statusOptions.statistic.title,
              content: { content: String(total), style: { fill: COLORS.text, fontSize: 16, fontWeight: 700 } },
            },
            tooltip: { showTitle: false },
            color: chartData.map((datum) => datum.color),
          }, chartData);
          // 首渲补色：statistic 为 HTML 节点且首渲颜色不跟主题，统一走就地改色 op 修正（幂等）。
          paintHomeG2PlotChart(HC, lastHomeChartsRecolorContext, 'statusDonut');
        });
      }
    } catch {}

    // cycle-9 A2：新作品 bars 进首渲串行队列
    try {
      if (barsEl) {
        firstRenderQueue.enqueue(async () => {
          if (!isHomeChartSessionActive(session)) return;
          hideLoading(barsEl);
          const data = [
            { type: '今日发现', value: w?.today ?? 0 },
            { type: '本周发现', value: w?.week ?? 0 },
            { type: '未读', value: w?.unread ?? 0 },
          ];
          updateG2Plot(HC, 'newWorksBars', Column, barsEl, {
            xField: 'type',
            yField: 'value',
            columnStyle: { radius: [6,6,0,0] },
            color: COLORS.primary,
            label: { position: 'top' },
            autoFit: false,
            animation: false,
          }, data);
        });
      }
    } catch {}

    try {
      if (tagsEl) {
        await yieldToBrowser();
        if (!isHomeChartSessionActive(session)) return;
        const full = homeTagsTop;
        const pageSize = HOME_TAGS_BAR_PAGE_SIZE;
        const totalPages = Math.max(1, Math.ceil(full.length / pageSize));
        const pageText = document.getElementById('homeTagsPageText') as HTMLSpanElement | null;
        const pager = document.getElementById('homeTagsPager') as HTMLDivElement | null;
        const prevBtn = document.getElementById('homeTagsPrevBtn') as HTMLButtonElement | null;
        const nextBtn = document.getElementById('homeTagsNextBtn') as HTMLButtonElement | null;
        const tagTheme = { text: COLORS.text, muted: COLORS.muted, border: COLORS.border };

        const ctrl: any = {
          page: 0,
          isFirstRender: true,
          render() {
            const list = buildHomeTagsBarData(full, this.page, pageSize);
            try {
              if (list.length === 0) {
                if (HC['tagsTop']?.destroy) { try { HC['tagsTop'].destroy(); } catch {} }
                HC['tagsTop'] = null;
                hideLoading(tagsEl);
                renderChartEmptyState(tagsEl, '暂无标签数据');
                this.updatePager();
                maybeRecolorAfterDrift();
                return;
              }
              clearChartEmptyState(tagsEl);
              if (HC['tagsTop'] && typeof HC['tagsTop'].changeData === 'function') {
                HC['tagsTop'].changeData(list);
                // changeData 内部是 clear+重渲，Bar 的 color 通道失效会刷回默认蓝，立即补涂调色板。
                paintHomeG2PlotChart(HC, lastHomeChartsRecolorContext, 'tagsTop');
              } else {
                if (HC['tagsTop']?.destroy) { try { HC['tagsTop'].destroy(); } catch {} }
                
                // 首次渲染时先移除加载动画
                if (this.isFirstRender) {
                  hideLoading(tagsEl);
                  this.isFirstRender = false;
                }
                
                 const plot = new Bar(tagsEl, withHomeChartRenderPolicy(buildHomeTagsBarOptions(list, tagTheme)));
                plot.render();
                HC['tagsTop'] = plot;
                HC['tagsTopElement'] = tagsEl;
                rememberHomeChartSize(HC, 'tagsTop', tagsEl);
                // 首渲补涂：Bar 的 color 回调在 vendored bundle 里失效，这里补上固定调色板。
                paintHomeG2PlotChart(HC, lastHomeChartsRecolorContext, 'tagsTop');
              }
            } catch {
              try { if (HC['tagsTop']?.destroy) { HC['tagsTop'].destroy(); } } catch {}
              
              // 首次渲染时先移除加载动画
              if (this.isFirstRender) {
                hideLoading(tagsEl);
                this.isFirstRender = false;
              }
              
               const plot = new Bar(tagsEl, withHomeChartRenderPolicy(buildHomeTagsBarOptions(list, tagTheme)));
              plot.render();
              HC['tagsTop'] = plot;
              HC['tagsTopElement'] = tagsEl;
              rememberHomeChartSize(HC, 'tagsTop', tagsEl);
              paintHomeG2PlotChart(HC, lastHomeChartsRecolorContext, 'tagsTop');
            }
            this.updatePager();
            maybeRecolorAfterDrift();
          },
          updatePager() {
            try { if (pageText) pageText.textContent = `${this.page + 1}/${totalPages}`; } catch {}
            try { if (prevBtn) prevBtn.disabled = (this.page <= 0); } catch {}
            try { if (nextBtn) nextBtn.disabled = ((this.page + 1) >= totalPages); } catch {}
          }
        };
        HC.__tagsTopPager = ctrl;
        const renderTask = scheduleHomeChartRender(() => {
          void whenChartShellVisible(tagsShell, session).then(() => {
            if (isHomeChartSessionActive(session)) ctrl.render();
          });
        });
        HC.__tagsTopRenderTask = renderTask;

        if (pager) {
          if (prevBtn && !(prevBtn as any)._bound) {
            prevBtn.onclick = () => {
              const P = HC.__tagsTopPager; if (!P) return;
              if (P.page > 0) { P.page--; P.render(); }
            };
            (prevBtn as any)._bound = true;
          }
          if (nextBtn && !(nextBtn as any)._bound) {
            nextBtn.onclick = () => {
              const P = HC.__tagsTopPager; if (!P) return;
              if ((P.page + 1) < totalPages) { P.page++; P.render(); }
            };
            (nextBtn as any)._bound = true;
          }
        }
      }
    } catch {}

    try {
      if (changeEl) {
        const rising = Array.isArray((ins as any)?.changes?.risingDetailed) ? (ins as any).changes.risingDetailed : [];
        const falling = Array.isArray((ins as any)?.changes?.fallingDetailed) ? (ins as any).changes.fallingDetailed : [];
        const changes = ([] as any[])
          .concat(rising.map((d: any) => ({ name: d.name, value: Number((d.diffRatio || 0) * 100) })))
          .concat(falling.map((d: any) => ({ name: d.name, value: Number((d.diffRatio || 0) * 100) })))
          .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
          .slice(0, 10);
        const renderChange = () => {
          if (!isHomeChartSessionActive(session)) return;
          hideLoading(changeEl);
          updateG2Plot(HC, 'tagsChange', Bar, changeEl, {
          xField: 'value', yField: 'name', legend: false, autoFit: false,
          barStyle: { radius: [0, 6, 6, 0] }, label: { position: 'right', formatter: (d: any) => `${d.value > 0 ? '+' : ''}${(d.value as number).toFixed ? (d.value as number).toFixed(2) : d.value}%` }, tooltip: { showTitle: false },
          xAxis: { nice: true }, yAxis: { label: { autoHide: true, autoEllipsis: true } },
          color: (d: any) => d.value >= 0 ? '#16a34a' : '#ef4444',
          }, changes);
        };
        summaryRenderQueue.enqueue(renderChange);
      }
    } catch {}

    // 新增标签 Top 5（G2Plot）
    try {
      if (newTagsEl) {
        const list = Array.isArray((ins as any)?.changes?.newTagsDetailed) ? (ins as any).changes.newTagsDetailed : [];
        const top = list.slice(0, 5).map((d: any, i: number) => ({ name: d.name, value: Number(d.count || 0), color: ['#60a5fa','#34d399','#fbbf24','#f472b6','#a78bfa'][i % 5] }));
        const renderNewTags = () => {
          if (!isHomeChartSessionActive(session)) return;
          hideLoading(newTagsEl);
          updateG2Plot(HC, 'newTagsTop', Bar, newTagsEl, {
          xField: 'value', yField: 'name', legend: false, autoFit: false,
          barStyle: { radius: [0, 6, 6, 0] }, label: { position: 'right' }, tooltip: { showTitle: false },
          xAxis: { min: 0, nice: true }, yAxis: { label: { autoHide: true, autoEllipsis: true } },
          color: (d: any) => d.color,
          }, top);
        };
        summaryRenderQueue.enqueue(renderNewTags);
      }
    } catch {}

    if (isHomeChartSessionActive(session)) homeOverviewHasRendered = true;
  } catch {}
}

const requestHomeChartsRefresh = createRefreshCoordinator(renderHomeCharts);

export function initOrUpdateHomeCharts(): Promise<void> {
  return requestHomeChartsRefresh();
}

export async function refreshHomeOverview(options: { force?: boolean } = {}): Promise<void> {
  if (!shouldRefreshHomeOverview({
    initialized: homeOverviewInitialized,
    force: options.force,
    needsRender: homeOverviewNeedsRender,
  })) return;
  if (homeOverviewRefreshPromise) return homeOverviewRefreshPromise;

  if (options.force) {
    invalidateHomeStatsSnapshot();
    homeOverviewInitialized = false;
    homeOverviewNeedsRender = false;
    homeOverviewHasRendered = false;
  }

  if (homeOverviewInitialized) {
    homeOverviewNeedsRender = false;
    homeOverviewRefreshPromise = initOrUpdateHomeCharts();
    try {
      await homeOverviewRefreshPromise;
    } finally {
      homeOverviewRefreshPromise = null;
    }
    return;
  }

  // 先占位，避免快速离开/返回时把同一轮首页查询重复启动。
  homeOverviewInitialized = true;
  homeOverviewRefreshPromise = (async () => {
    try {
      if (options.force) homeNewWorksDailyStatRefreshed = false;
      await initStatsOverview();
      await initHomeSectionsOverview();
      try { await initOrUpdateHomeCharts(); } catch {}
      homeOverviewInitialized = true;
    } finally {
      homeOverviewRefreshPromise = null;
    }
  })();
  return homeOverviewRefreshPromise;
}

export function invalidateHomeOverview(): void {
  invalidateHomeStatsSnapshot();
  lastHomeChartsRecolorContext = null;
  homeOverviewInitialized = false;
  homeOverviewNeedsRender = false;
  homeOverviewHasRendered = false;
}

export function bindHomeRefreshButton(): void {
  const btn = document.getElementById('homeRefreshBtn') as HTMLButtonElement | null;
  if (!btn) return;
  if ((btn as any)._bound) return;
  btn.addEventListener('click', async () => {
    try {
      btn.disabled = true;
      btn.classList.add('loading');
      await refreshHomeOverview({ force: true });
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading');
    }
  });
  (btn as any)._bound = true;
}

export function bindHomeChartsRangeControls(): void {
  try {
    const preset = document.getElementById('homeChartsRangePreset') as HTMLSelectElement | null;
    const start = document.getElementById('homeChartsRangeStart') as HTMLInputElement | null;
    const end = document.getElementById('homeChartsRangeEnd') as HTMLInputElement | null;
    const sep = document.getElementById('homeChartsRangeSep') as HTMLSpanElement | null;
    const apply = document.getElementById('homeChartsRangeApply') as HTMLButtonElement | null;
    if (!preset || !start || !end || !sep) return;
    const fmt = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${dd}`;
    };
    const setVisible = (custom: boolean) => {
      try { start.style.display = custom ? '' : 'none'; } catch {}
      try { end.style.display = custom ? '' : 'none'; } catch {}
      try { sep.style.display = custom ? '' : 'none'; } catch {}
    };
    const restore = () => {
      preset.value = '30';
      const now = new Date();
      const endStr = fmt(now);
      const startStr = fmt(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000));
      start.value = startStr;
      end.value = endStr;
      setVisible(false);
    };
    const applyNow = async () => {
      try {
        let s = start.value;
        let e = end.value;
        const pv = preset.value || '30';
        if (pv !== 'custom') {
          const days = Math.max(1, parseInt(pv, 10) || 30);
          const now = new Date();
          e = fmt(now);
          s = fmt(new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000));
        }
        if (s && e && s > e) { const t = s; s = e; e = t; }
        await initOrUpdateHomeCharts();
      } catch {}
    };
    const debounce = (() => {
      let timer: any = null;
      return (fn: () => void, ms = 300) => { try { if (timer) clearTimeout(timer); } catch {}; timer = setTimeout(fn, ms); };
    })();
    if (!(preset as any)._rangeBound) {
      preset.onchange = () => { setVisible(preset.value === 'custom'); applyNow(); };
      const onDateChange = () => debounce(applyNow, 250);
      try { start.oninput = onDateChange; start.onchange = onDateChange; } catch {}
      try { end.oninput = onDateChange; end.onchange = onDateChange; } catch {}
      if (apply) {
        try { apply.onclick = applyNow; } catch {}
        try { (apply.style as any).display = 'none'; } catch {}
      }
      (preset as any)._rangeBound = true;
    }
    restore();
  } catch {}
}

export function getHomeChartsRange(): { start: string; end: string } {
  try {
    const fmt = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${dd}`;
    };
    let pv = '30', s = '', e = '';
    const preset = document.getElementById('homeChartsRangePreset') as HTMLSelectElement | null;
    const start = document.getElementById('homeChartsRangeStart') as HTMLInputElement | null;
    const end = document.getElementById('homeChartsRangeEnd') as HTMLInputElement | null;
    if (preset && start && end) {
      pv = preset.value || '30';
      s = start.value || '';
      e = end.value || '';
    }
    if (pv !== 'custom') {
      const days = Math.max(1, parseInt(pv, 10) || 30);
      const now = new Date();
      e = fmt(now);
      s = fmt(new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000));
    }
    if (s && e && s > e) { const t = s; s = e; e = t; }
    if (!(s && e)) {
      const now = new Date();
      e = fmt(now);
      s = fmt(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000));
    }
    return { start: s, end: e };
  } catch {
    const now = new Date();
    const fmt = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${dd}`;
    };
    const e = fmt(now);
    const s = fmt(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000));
    return { start: s, end: e };
  }
}

export async function getTagsTopFromRecords(limit: number = 10): Promise<Array<{ name: string; count: number }>> {
  // 优化：在后台直接统计标签，只返回统计结果
  // 避免传输大量数据，减少前端计算压力
  try {
    const response = await chrome.runtime.sendMessage({ 
      type: 'DB:GET_ALL_TAGS',
      payload: { limit: Math.max(1, Number(limit || 10)) }
    });
    
    if (response?.success && Array.isArray(response?.tags)) {
      return response.tags;
    }
    
    return [];
  } catch (e) {
    console.error('[getTagsTopFromRecords] 查询失败:', e);
    return [];
  }
}
