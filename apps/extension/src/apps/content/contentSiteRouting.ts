/**
 * @file contentSiteRouting.ts
 * @description 应用层装配站点注册与独立媒体服务器入口
 * @module apps/content
 */
import { createSiteRegistry, javdbAdapter, javbusAdapter, type SitePage } from '../../features/siteSupport';
import { getEffectiveEmbyMatchUrls, matchesEmbyUrlPattern, type EmbyMatchUrlConfig } from '../../features/embyEnhancement';
import { isEmbyRecognitionEnabled } from '../../utils/config';

interface SiteRoutes {
  primary?: string;
  alternatives?: readonly { url?: string; enabled?: boolean }[];
}
export interface ContentRuntimeSettings {
  routes?: Readonly<Record<string, SiteRoutes | undefined>>;
  emby?: EmbyMatchUrlConfig & { enabled?: unknown; recognitionEnabled?: unknown };
}
export interface SiteContentTarget { kind: 'site'; page: SitePage }
export type ContentRuntimeTarget =
  | { kind: 'javdb' | 'emby' }
  | SiteContentTarget
  | { kind: 'unsupported'; reason: string };

// 与既有静态注入边界相容；任意子域不因 manifest 通配符就自动取得站点身份。
const builtins = [
  { adapter: javdbAdapter, hosts: ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com'] },
  { adapter: javbusAdapter, hosts: ['javbus.com', 'www.javbus.com'] },
];

export function createContentSiteRegistry(settings: ContentRuntimeSettings) {
  return createSiteRegistry(builtins.map(({ adapter, hosts }) => {
    const configured = settings.routes?.[adapter.siteId];
    return {
      adapter,
      origins: [
        ...hosts.flatMap(host => [`http://${host}`, `https://${host}`]),
        ...(configured?.primary ? [configured.primary] : []),
        ...(configured?.alternatives?.filter(route => route.enabled && route.url).map(route => route.url ?? '') ?? []),
      ],
    };
  }));
}

export function selectContentRuntime(
  settings: ContentRuntimeSettings,
  input: { url: string; document: Document; pageInstanceId: string },
): ContentRuntimeTarget {
  const registry = createContentSiteRegistry(settings);
  const match = registry.resolve(input.url);
  if ('snapshot' in match && match.snapshot.kind === 'unsupported'
    && match.snapshot.reason !== 'unregistered-origin') {
    return { kind: 'unsupported', reason: match.snapshot.reason };
  }
  const isEmby = isEmbyRecognitionEnabled(settings.emby)
    && getEffectiveEmbyMatchUrls(settings.emby).some(pattern => matchesEmbyUrlPattern(input.url, pattern));
  if ('snapshot' in match) return isEmby ? { kind: 'emby' } : { kind: 'unsupported', reason: 'unregistered-origin' };
  if (isEmby) return { kind: 'unsupported', reason: 'ambiguous-origin' };
  // 旧站登录页仍需跨线路提示；JavDB业务的既有细分门控继续由原入口负责。
  if (match.adapter.siteId === 'javdb') return { kind: 'javdb' };
  const page = registry.parse(input);
  return page.snapshot.kind === 'unsupported'
    ? { kind: 'unsupported', reason: page.snapshot.reason }
    : { kind: 'site', page };
}
