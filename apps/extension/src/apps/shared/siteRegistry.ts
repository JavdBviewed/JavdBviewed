/** @file siteRegistry.ts @description 内容与后台共用精确站点注册 @module apps/shared */
import { createSiteRegistry, javdbAdapter, javbusAdapter, missavAdapter } from '../../features/siteSupport';
import type { EmbyMatchUrlConfig } from '../../features/embyEnhancement';
interface SiteRoutes {
  primary?: string;
  alternatives?: readonly { url?: string; enabled?: boolean }[];
}
export interface ContentRuntimeSettings {
  routes?: Readonly<Record<string, SiteRoutes | undefined>>;
  emby?: EmbyMatchUrlConfig & { enabled?: unknown; recognitionEnabled?: unknown };
}
// 与既有静态注入边界相容；任意子域不因 manifest 通配符就自动取得站点身份。
const builtins = [
  { adapter: javdbAdapter, hosts: ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com'] },
  { adapter: javbusAdapter, hosts: ['javbus.com', 'www.javbus.com'] },
  { adapter: missavAdapter, hosts: ['missav.ws'] },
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
