/**
 * @file cardLayoutReflow.ts
 * @description JavBus 等原生瀑布流列表的「卡片注入物」重排协调器。
 *   - 卡片快捷按钮宿主 [data-site-movie-card][data-site-movie-card-layout="flow"] 以文档流块挂在
 *     a.movie-box 之后、.item 之内，参与砖块真实高度（不绝对定位、不写死卡片高度/底部偏移、不遮挡封面与标题）；
 *   - 演员穿透行等其他注入物同样会撑高砖块，由本协调器统一监听「砖块增删 / 注入物增删 / 砖块尺寸变化」，
 *     防抖后请求 SITE_LIST:REFLOW，让站点原生 masonry 重新量高；
 *   - 只做 JavBus 的样式与重排协调，不触碰原站 .item 的定位属性，也不改列表根的子节点顺序。
 * @module features/listEnhancement
 */
import type { SitePage } from '../../siteSupport/domain/types';

const STYLE_ID = 'javdb-javbus-card-layout-styles';
/** 扩展注入到卡片里的可撑高块（快捷按钮宿主、演员穿透行容器）。 */
const OWNED_SELECTOR = '[data-site-movie-card], .x-ap-actor-row-container';
/** 站点瀑布流砖块。 */
const BRICK_SELECTOR = '.item';
const DEFAULT_DEBOUNCE_MS = 80;

/** JavBus 列表卡片的扩展注入物样式：只作用于扩展自己的节点，几何取自站点公开的卡片边距（movie-box margin:10px）。 */
const LAYOUT_STYLES = `
/* 卡片快捷按钮（flow）：挂在 a.movie-box 之后走正常文档流，按钮组按卡片宽度换行、随内容撑高 */
[data-site-movie-card][data-site-movie-card-layout="flow"] {
  position: static !important;
  top: auto !important;
  left: auto !important;
  right: auto !important;
  z-index: auto !important;
  display: block !important;
  float: none !important;
  width: auto !important;
  max-width: 100% !important;
  min-width: 0 !important;
  height: auto !important;
  box-sizing: border-box !important;
  margin: 0 10px 10px !important;
  padding: 6px 8px !important;
  background: #fff !important;
  border-radius: 4px !important;
  box-shadow: 0 1px 3px rgba(0, 0, 0, .3) !important;
  overflow: visible !important;
}
[data-site-movie-card][data-site-movie-card-layout="flow"][hidden] {
  display: none !important;
}
/* 演员穿透行：同样只做换行/不溢出，让砖块高度随行数自然变化 */
#waterfall .item .x-ap-actor-row-container {
  box-sizing: border-box;
  max-width: 100%;
  margin: 0 10px 8px;
  padding: 4px 6px;
  background: #fafafa;
  border-radius: 4px;
  white-space: normal;
  overflow-wrap: anywhere;
}
`;

export interface CardLayoutReflowOptions {
  document: Document;
  window: Window;
  /** 经扩展后台转 MAIN 世界调用站点原生 masonry 重排（既有 SITE_LIST:REFLOW 链路）。 */
  sendRuntimeMessage: (message: { type: 'SITE_LIST:REFLOW' }) => unknown;
  debounceMs?: number;
  logger?: (...args: unknown[]) => void;
}

export interface CardLayoutReflow {
  /** 当前页面（仅列表/收藏/演员等带列表根的页面生效；详情页/未支持页解绑观察）。 */
  update(page: SitePage): void;
  /** 立即（防抖后）排一次原生重排；关键词过滤等非 DOM 结构变化但影响显隐的路径显式调用。 */
  schedule(): void;
  dispose(): void;
}

export function createCardLayoutReflow(options: CardLayoutReflowOptions): CardLayoutReflow {
  const doc = options.document;
  const win = options.window;
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const logger = options.logger ?? (() => {});
  let root: Element | null = null;
  let url = '';
  let timer: number | null = null;
  let disposed = false;
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;
  const observedBricks = new Set<Element>();

  const ensureStyle = (): void => {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = LAYOUT_STYLES;
    (doc.head || doc.documentElement).appendChild(style);
  };

  const cancelTimer = (): void => {
    if (timer !== null) {
      win.clearTimeout(timer);
      timer = null;
    }
  };

  const schedule: CardLayoutReflow['schedule'] = () => {
    if (disposed || !root || timer !== null) return;
    timer = win.setTimeout(() => {
      timer = null;
      if (disposed || !root || !root.isConnected) return;
      try {
        // 后台校验当前 URL/文档身份后调用站点原生 masonry；失败时保持现状（不在这里重试或模拟布局）。
        Promise.resolve(options.sendRuntimeMessage({ type: 'SITE_LIST:REFLOW' })).catch(() => {});
      } catch (error) {
        logger('[CardLayoutReflow] reflow request failed:', error);
      }
    }, debounceMs);
  };

  const observeBricks = (): void => {
    if (!resizeObserver || !root) return;
    const current = new Set(root.querySelectorAll(BRICK_SELECTOR));
    for (const brick of Array.from(observedBricks)) {
      if (current.has(brick)) continue;
      try { resizeObserver.unobserve(brick); } catch { /* 已脱离文档的砖块忽略 */ }
      observedBricks.delete(brick);
    }
    for (const brick of current) {
      if (observedBricks.has(brick)) continue;
      try { resizeObserver.observe(brick); observedBricks.add(brick); } catch { /* 不可观察时退回仅 DOM 变更触发 */ }
    }
  };

  const onMutations = (mutations: MutationRecord[]): void => {
    if (disposed || !root) return;
    let relevant = false;
    let bricksChanged = false;
    for (const mutation of mutations) {
      if (mutation.type === 'attributes') {
        // 只关心宿主 hidden / 布局能力切换这类会改变占位的属性；masonry 写入的 style 不在监听范围。
        const target = mutation.target;
        if (target instanceof Element && target.matches(OWNED_SELECTOR)) relevant = true;
        continue;
      }
      if (mutation.type !== 'childList') continue;
      for (const node of [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)]) {
        if (node.nodeType !== 1) continue;
        const element = node as Element;
        if (element.matches(OWNED_SELECTOR)) { relevant = true; continue; }
        if (element.matches(BRICK_SELECTOR)) { relevant = true; bricksChanged = true; continue; }
        if (element.querySelector?.(`${OWNED_SELECTOR}, ${BRICK_SELECTOR}`)) { relevant = true; bricksChanged = true; }
      }
    }
    if (!relevant) return;
    if (bricksChanged) observeBricks();
    schedule();
  };

  const bind = (nextRoot: Element | null, nextUrl: string): void => {
    cancelTimer();
    mutationObserver?.disconnect();
    if (resizeObserver) {
      for (const brick of observedBricks) { try { resizeObserver.unobserve(brick); } catch { /* ignore */ } }
      observedBricks.clear();
    }
    root = nextRoot;
    url = nextUrl;
    if (disposed || !root) return;
    // 只在真正绑定到列表根（有卡片可增强的页面）时注入样式；详情页/未支持页零 DOM 变更。
    ensureStyle();
    mutationObserver?.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-site-movie-card-layout'],
    });
    observeBricks();
  };

  const MutationObserverCtor = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  if (typeof MutationObserverCtor === 'function') {
    mutationObserver = new MutationObserverCtor(onMutations);
  }
  const ResizeObserverCtor = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (typeof ResizeObserverCtor === 'function') {
    resizeObserver = new ResizeObserverCtor(() => { schedule(); });
  }

  return {
    update(page: SitePage): void {
      if (disposed) return;
      const snapshot = page.snapshot;
      const nextUrl = snapshot.kind === 'unsupported' ? '' : snapshot.context.url;
      const nextRoot = snapshot.kind === 'unsupported' || snapshot.kind === 'detail'
        ? null
        : (page.bindings.list?.root ?? null);
      if (nextRoot === root && nextUrl === url) return;
      logger('[CardLayoutReflow] bound list root', { hasRoot: !!nextRoot, url: nextUrl });
      bind(nextRoot, nextUrl);
    },
    schedule,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelTimer();
      mutationObserver?.disconnect();
      mutationObserver = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      observedBricks.clear();
      root = null;
      url = '';
      doc.getElementById(STYLE_ID)?.remove();
    },
  };
}
