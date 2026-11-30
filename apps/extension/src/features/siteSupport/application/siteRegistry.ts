/**
 * @file siteRegistry.ts
 * @description 按精确 origin 选择站点适配器
 * @module features/siteSupport
 */
import { pageLocale } from '../adapters/pageValues';
import { unsupportedPage, type SiteAdapter, type SiteContext, type SitePage, type SiteRegistration } from '../domain/types';

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

/** 由应用层传入注册项；此层不读存储、网络或全局 DOM。 */
export function createSiteRegistry(registrations: readonly SiteRegistration[]) {
  const byOrigin = new Map<string, Set<SiteAdapter>>();
  for (const registration of registrations) {
    for (const raw of registration.origins) {
      const origin = parseHttpUrl(raw)?.origin;
      if (!origin) continue;
      const adapters = byOrigin.get(origin) ?? new Set<SiteAdapter>();
      adapters.add(registration.adapter);
      byOrigin.set(origin, adapters);
    }
  }

  function resolve(raw: string): { adapter: SiteAdapter; url: URL } | SitePage {
    const url = parseHttpUrl(raw);
    if (!url) return unsupportedPage('invalid-url');
    const adapters = byOrigin.get(url.origin);
    if (!adapters?.size) return unsupportedPage('unregistered-origin');
    if (adapters.size !== 1) return unsupportedPage('ambiguous-origin');
    const adapter = [...adapters][0];
    return { adapter, url };
  }

  return {
    resolve,
    observe(input: { url: string; document: Document }, page: SitePage, onPage: (next: SitePage) => void): (() => void) | undefined {
      const match = resolve(input.url);
      if ('snapshot' in match || page.snapshot.kind === 'unsupported') return undefined;
      if (match.adapter.siteId !== page.snapshot.context.siteId) return undefined;
      return match.adapter.observe?.(page.snapshot.context, input.document, page, onPage);
    },
    parse(input: { url: string; document: Document; pageInstanceId: string }): SitePage {
      const match = resolve(input.url);
      if ('snapshot' in match) return match;
      const { adapter, url } = match;
      const route = adapter.classifyRoute(url);
      if (!route) return unsupportedPage('unsupported-route');
      const context: SiteContext = {
        siteId: adapter.siteId,
        origin: url.origin,
        url: url.origin + url.pathname,
        locale: pageLocale(input.document),
        pageInstanceId: input.pageInstanceId,
        route,
        autoRecordViewedOnDetail: adapter.autoRecordViewedOnDetail === true,
        panelLightTheme: adapter.panelLightTheme === true,
        // 数据种类原样带上：上层（界面/数据流程）按"有没有这类数据"判断，不再比较站点名。
        ...(adapter.dataKinds ? { dataKinds: adapter.dataKinds } : {}),
        ...(adapter.contentFilterProfile ? { contentFilterProfile: adapter.contentFilterProfile } : {}),
      };
      return adapter.parse(context, input.document);
    },
  };
}
