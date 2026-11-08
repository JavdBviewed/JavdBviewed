/**
 * @file pageSession.ts
 * @description 单页面挂载、只读观察、取消与资源释放
 * @module features/siteSupport
 */
import type { SitePage } from '../domain/types';
import type { createSiteRegistry } from './siteRegistry';

type Registry = ReturnType<typeof createSiteRegistry>;
type PageInput = Parameters<Registry['parse']>[0];
interface ActivePage {
  input: PageInput;
  page: SitePage;
  controller: AbortController;
  cleanup?: () => void;
  stopObserving?: () => void;
}

/** 页面代次控制；只读消费者可仅订阅快照，UI挂载须自行响应同页更新。 */
export function createSitePageSession(options: {
  registry: Registry;
  mount?(page: SitePage, signal: AbortSignal): () => void;
  onPage?(page: SitePage, signal: AbortSignal): void;
}) {
  let current: ActivePage | undefined;

  function dispose(): void {
    const previous = current;
    current = undefined;
    if (!previous) return;
    previous.controller.abort();
    previous.stopObserving?.();
    previous.cleanup?.();
  }

  return {
    update(input: PageInput): SitePage {
      if (current && current.input.document === input.document && current.input.url === input.url
        && current.input.pageInstanceId === input.pageInstanceId) return current.page;
      dispose();
      const page = options.registry.parse(input);
      if (page.snapshot.kind === 'unsupported') return page;
      const active: ActivePage = { input: { ...input }, page, controller: new AbortController() };
      current = active;
      try {
        active.cleanup = options.mount?.(page, active.controller.signal);
        if (current !== active || active.controller.signal.aborted) {
          active.cleanup?.();
          return page;
        }
        options.onPage?.(page, active.controller.signal);
        if (current === active && !active.controller.signal.aborted) {
          const stopObserving = options.registry.observe(input, page, next => {
            if (current !== active || active.controller.signal.aborted) return;
            active.page = next;
            options.onPage?.(next, active.controller.signal);
          });
          if (current === active && !active.controller.signal.aborted) active.stopObserving = stopObserving;
          else stopObserving?.();
        }
      } catch (error) {
        if (current === active) dispose();
        throw error;
      }
      return page;
    },
    dispose,
  };
}
