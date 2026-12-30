/** @file siteRegistry.ts @description 内容与后台共用精确站点注册 @module apps/shared */
import { createSiteRegistry, javdbAdapter, javbusAdapter, missavAdapter, avmooAdapter, javlibraryAdapter } from '../../features/siteSupport';
import type { SiteAdapter } from '../../features/siteSupport';
import type { EmbyMatchUrlConfig } from '../../features/embyEnhancement';
import {
  SITE_LINE_TYPES,
  SITE_LINE_TYPE_META,
  adaptedConfiguredOrigins,
  type SiteLineType,
  type SiteRouteBlock,
} from '../../shared/siteLines';
export interface ContentRuntimeSettings {
  routes?: Readonly<Record<string, SiteRouteBlock | undefined>>;
  emby?: EmbyMatchUrlConfig & { enabled?: unknown; recognitionEnabled?: unknown };
}
// 与既有静态注入边界相容；任意子域不因 manifest 通配符就自动取得站点身份。
// 内置域名与线路管理共用 SITE_LINE_TYPE_META 单一事实源。
// 站点键取适配器自带的 siteId（这里不再重抄站点名）；适配器登记的站点必须在线路表里有元数据，
// 拿不到就整站剔除注册（`siteIdentitySingleSource.test.ts` 钉住两处集合相等，漏配当场红）。
const builtinAdapters: readonly SiteAdapter[] = [javdbAdapter, javbusAdapter, missavAdapter, avmooAdapter, javlibraryAdapter];

function asLineType(siteId: string): SiteLineType | undefined {
  return (SITE_LINE_TYPES as readonly string[]).includes(siteId)
    ? (siteId as SiteLineType)
    : undefined;
}

export function createContentSiteRegistry(settings: ContentRuntimeSettings) {
  return createSiteRegistry(builtinAdapters.flatMap((adapter) => {
    const siteType = asLineType(adapter.siteId);
    if (!siteType) return [];
    return [{
      adapter,
      origins: [
        ...SITE_LINE_TYPE_META[siteType].builtinHosts.flatMap(host => [`http://${host}`, `https://${host}`]),
        // 用户线路：仅启用且已适配（旗标缺省视为已适配）的线路注册；标记未适配即从支持列表剔除
        ...adaptedConfiguredOrigins(settings.routes?.[siteType]),
      ],
    }];
  }));
}
