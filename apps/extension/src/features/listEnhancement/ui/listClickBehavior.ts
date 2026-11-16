/**
 * @file listClickBehavior.ts
 * @description 新站点列表卡点击行为控制器（WP-A）：左键统一跳转详情、右键后台标签打开。
 *              只消费 PageBindings（R1：本文件不写任何站点选择器）；FC2 弹窗语义保留在 JavDB 遗留链路。
 * @module features/listEnhancement
 */
import type { SitePage } from '../../siteSupport/domain/types';
import type { ListEnhancementConfig } from '../domain/config';

export interface ListClickBehaviorOptions {
  document: Document;
  navigateTo: (url: string) => void;
  sendRuntimeMessage: (message: { type: string; url: string }) => unknown;
  openWindow: (url: string) => void;
  showToast: (message: string, type?: 'info' | 'success' | 'error' | 'warning') => void;
}

export interface ListClickBehaviorController {
  update: (page: SitePage) => void;
  reconfigure: (config: ListEnhancementConfig) => void;
  dispose: () => void;
}

interface LinkClickState {
  url: string;
}

export function createListClickBehaviorController(options: ListClickBehaviorOptions): ListClickBehaviorController {
  const linkStates = new WeakMap<HTMLAnchorElement, LinkClickState>();
  const wiredRoots = new WeakSet<Node>();
  let config: ListEnhancementConfig | null = null;

  const isEnabled = (): boolean =>
    Boolean(config && config.enableClickEnhancement && config.enableClickEnhancementList !== false);

  const findState = (target: EventTarget | null): LinkClickState | null => {
    if (!(target instanceof Element)) return null;
    const link = target.closest<HTMLAnchorElement>('a[href]');
    if (!link) return null;
    return linkStates.get(link) ?? null;
  };

  const handleClick = (event: Event): void => {
    if (!(event instanceof MouseEvent)) return;
    if (!isEnabled()) return;
    // 修饰键与中/右键交给浏览器原生行为（新标签、后台原生打开等）。
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const state = findState(event.target);
    if (!state) return;
    event.preventDefault();
    event.stopPropagation();
    options.navigateTo(state.url);
  };

  const handleContextMenu = (event: Event): void => {
    if (!(event instanceof MouseEvent)) return;
    if (!isEnabled()) return;
    if (!config?.enableRightClickBackground) return;
    const state = findState(event.target);
    if (!state) return;
    event.preventDefault();
    event.stopPropagation();
    options.showToast('已在后台打开', 'success');
    // 与 JavDB 遗留一致：后台打开走运行时消息，失败回落为新窗口。
    Promise.resolve(options.sendRuntimeMessage({ type: 'OPEN_TAB_BACKGROUND', url: state.url }))
      .catch(() => { options.openWindow(state.url); });
  };

  const wireRoot = (root: Node): void => {
    if (wiredRoots.has(root)) return;
    wiredRoots.add(root);
    root.addEventListener('click', handleClick);
    root.addEventListener('contextmenu', handleContextMenu);
  };

  return {
    update: (page: SitePage) => {
      if (page.snapshot.kind === 'unsupported') return;
      wireRoot(page.bindings.list?.root ?? options.document);
      const urls = new Map(page.snapshot.movies.map(movie => [movie.ref.externalId, movie.url]));
      page.bindings.movies.forEach(binding => {
        if (!binding.link) return;
        const url = urls.get(binding.ref.externalId);
        if (!url) return;
        linkStates.set(binding.link, { url });
      });
    },
    reconfigure: (next: ListEnhancementConfig) => {
      config = next;
    },
    dispose: () => {
      // 遗留语义：根节点监听不摘除（宿主随页面生命周期回收），置空配置后事件直接放行。
      config = null;
    },
  };
}
