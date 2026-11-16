/**
 * @file listScrollPagingConsumer.ts
 * @description 新站点滚动翻页消费器（WP-A spike）：消费适配器 nextPage 绑定抓取下一页，
 *              去重追加进 list.root 后由站点自身 MutationObserver 重解析、增强自动覆盖新卡；
 *              重排交给站点原生 masonry（SITE_LIST:REFLOW 走既有后台链路）。只读 PageBindings，无站点选择器。
 *              与 JavDB 遗留管线差异（spike 记录）：不 pushState 地址栏、无加载指示器、页码指针即 a#next。
 * @module features/listEnhancement
 */
import type { SitePage } from '../../siteSupport/domain/types';
import { DEFAULT_SCROLL_PAGING_LOAD_COOLDOWN_MS, shouldTriggerScrollPaging } from './scrollPaging';

export interface ScrollPagingConsumerOptions {
  document: Document;
  window: Window;
  fetchText: (url: string) => Promise<{ html: string; status: number }>;
  /** 用当前设置代的站点注册表解析抓回的文档（路由判定与适配器共用一份声明面）。 */
  parseDocument: (url: string, document: Document) => SitePage | null;
  sendRuntimeMessage: (message: { type: string }) => unknown;
  logger?: (...args: unknown[]) => void;
  threshold?: number;
  pageLoadCooldownMs?: number;
  now?: () => number;
}

export interface ScrollPagingConsumer {
  update: (page: SitePage) => void;
  /** enableScrollPaging 开关同步：true 挂滚动监听，false 摘除。 */
  setActive: (enabled: boolean) => void;
  dispose: () => void;
}

export function createScrollPagingConsumer(options: ScrollPagingConsumerOptions): ScrollPagingConsumer {
  const threshold = options.threshold ?? 200;
  const cooldownMs = options.pageLoadCooldownMs ?? DEFAULT_SCROLL_PAGING_LOAD_COOLDOWN_MS;
  const now = options.now ?? (() => Date.now());
  const logger = options.logger ?? (() => {});
  let latestPage: SitePage | null = null;
  let lastUrl = '';
  let consumedNextUrl: string | null = null;
  let isLoading = false;
  let cooldownUntil = 0;
  let generation = 0;
  let scrollHandler: ((event: Event) => void) | null = null;

  const sameOrigin = (href: string | null | undefined): string | null => {
    if (!href) return null;
    try {
      const url = new URL(href, options.window.location.href);
      return url.origin === options.window.location.origin ? url.href : null;
    } catch {
      return null;
    }
  };

  const loadNextPage = async (): Promise<void> => {
    const page = latestPage;
    const root = page?.bindings.list?.root;
    const next = page?.bindings.nextPage;
    if (!page || !root || !next) return;
    const nextHref = sameOrigin(next.href);
    if (!nextHref || nextHref === consumedNextUrl) return;
    if (now() < cooldownUntil) {
      logger('[ScrollPaging] page load cooling down, skip resend');
      return;
    }
    const generationAtStart = generation;
    isLoading = true;
    try {
      const { html, status } = await options.fetchText(nextHref);
      if (generationAtStart !== generation) return;
      if (status < 200 || status >= 300) {
        logger(`[ScrollPaging] fetch status ${status}, cooldown ${cooldownMs}ms`);
        cooldownUntil = now() + cooldownMs;
        return;
      }
      const fetched = new DOMParser().parseFromString(html, 'text/html');
      const parsed = options.parseDocument(nextHref, fetched);
      if (!parsed || parsed.snapshot.kind === 'unsupported') {
        logger('[ScrollPaging] fetched page unparsable, cooldown');
        cooldownUntil = now() + cooldownMs;
        return;
      }
      const seen = new Set(page.snapshot.kind !== 'unsupported'
        ? page.snapshot.movies.map(movie => movie.ref.externalId)
        : []);
      let appended = 0;
      parsed.bindings.movies.forEach(binding => {
        if (seen.has(binding.ref.externalId)) return;
        seen.add(binding.ref.externalId);
        root.appendChild(options.document.importNode(binding.root, true));
        appended += 1;
      });
      if (appended === 0) {
        logger('[ScrollPaging] fetched page added nothing, cooldown');
        cooldownUntil = now() + cooldownMs;
        return;
      }
      consumedNextUrl = nextHref;
      const parsedNextRaw = parsed.bindings.nextPage?.getAttribute('href');
      const parsedNext = parsedNextRaw ? sameOrigin(new URL(parsedNextRaw, nextHref).href) : null;
      if (parsedNext) {
        next.setAttribute('href', parsedNextRaw ?? '');
      } else {
        next.remove();
      }
      // 布局重排：交给站点自身 masonry（后台仅对已登记列表页放行）。
      Promise.resolve(options.sendRuntimeMessage({ type: 'SITE_LIST:REFLOW' })).catch(() => {});
      logger(`[ScrollPaging] appended ${appended} cards from ${nextHref}`);
    } catch (error) {
      logger('[ScrollPaging] load failed:', error);
      cooldownUntil = now() + cooldownMs;
    } finally {
      isLoading = false;
    }
  };

  const handleScroll = (): void => {
    const documentElement = options.document.documentElement;
    const body = options.document.body;
    if (!shouldTriggerScrollPaging({
      isLoadingNextPage: isLoading,
      currentPage: 1,
      maxPage: null,
      scrollTop: options.window.scrollY,
      windowHeight: options.window.innerHeight,
      documentHeight: Math.max(documentElement?.scrollHeight ?? 0, body?.scrollHeight ?? 0),
      threshold,
    })) return;
    void loadNextPage();
  };

  return {
    update: (page: SitePage) => {
      const url = page.snapshot.kind === 'unsupported' ? '' : page.snapshot.context.url;
      if (url && url !== lastUrl) {
        // 路由迁移：翻页代际与已消费指针复位（新路由的 a#next 可能恰好等于旧消费值）。
        generation += 1;
        consumedNextUrl = null;
        cooldownUntil = 0;
        lastUrl = url;
      }
      latestPage = page;
    },
    setActive: (enabled: boolean) => {
      if (enabled && !scrollHandler) {
        scrollHandler = handleScroll;
        options.window.addEventListener('scroll', scrollHandler);
      } else if (!enabled && scrollHandler) {
        options.window.removeEventListener('scroll', scrollHandler);
        scrollHandler = null;
      }
    },
    dispose: () => {
      if (scrollHandler) {
        options.window.removeEventListener('scroll', scrollHandler);
        scrollHandler = null;
      }
      latestPage = null;
      generation += 1;
    },
  };
}
