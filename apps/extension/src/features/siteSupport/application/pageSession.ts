/**
 * @file pageSession.ts
 * @description 单页面挂载、取消与资源释放
 * @module features/siteSupport
 */
import type { SitePage } from '../domain/types';
import type { createSiteRegistry } from './siteRegistry';

type Registry = ReturnType<typeof createSiteRegistry>;
type PageInput = Parameters<Registry['parse']>[0];

/** 管理一个内容页挂载；消费者须用 signal 阻止过期异步结果落地。 */
export function createSitePageSession(options: {
  registry: Registry;
  mount(page: SitePage, signal: AbortSignal): () => void;
}) {
  let current: { input: PageInput; page: SitePage; controller: AbortController; cleanup: () => void } | undefined;

  function dispose(): void {
    const previous = current;
    current = undefined;
    if (!previous) return;
    previous.controller.abort();
    previous.cleanup();
  }

  return {
    update(input: PageInput): SitePage {
      if (current && current.input.document === input.document && current.input.url === input.url
        && current.input.pageInstanceId === input.pageInstanceId) return current.page;
      dispose();
      const page = options.registry.parse(input);
      if (page.snapshot.kind === 'unsupported') return page;
      const controller = new AbortController();
      try {
        const cleanup = options.mount(page, controller.signal);
        current = { input: { ...input }, page, controller, cleanup };
      } catch (error) {
        controller.abort();
        throw error;
      }
      return page;
    },
    dispose,
  };
}
