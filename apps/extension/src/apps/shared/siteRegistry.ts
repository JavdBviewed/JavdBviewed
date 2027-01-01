/** @file siteRegistry.ts @description 内容与后台共用精确站点注册 @module apps/shared */
import { createSiteRegistry, javdbAdapter, javbusAdapter, missavAdapter, avmooAdapter, javlibraryAdapter, av123Adapter, AV123_SITE_ID, AV123_BUILTIN_ORIGINS } from '../../features/siteSupport';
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
// 站点键取适配器自带的 siteId（这里不再重抄站点名）；线路站点必须在线路表里有元数据，
// 拿不到就整站剔除注册（`siteIdentitySingleSource.test.ts` 钉住两处集合相等，漏配当场红）。
// 例外：123av 轻量内容站点不在线路表，origins 走适配器自带官方域（见下方分支）。
const builtinAdapters: readonly SiteAdapter[] = [javdbAdapter, javbusAdapter, missavAdapter, avmooAdapter, javlibraryAdapter, av123Adapter];

function asLineType(siteId: string): SiteLineType | undefined {
  return (SITE_LINE_TYPES as readonly string[]).includes(siteId)
    ? (siteId as SiteLineType)
    : undefined;
}

export function createContentSiteRegistry(settings: ContentRuntimeSettings) {
  return createSiteRegistry(builtinAdapters.flatMap((adapter) => {
    const siteType = asLineType(adapter.siteId);
    if (siteType) {
      return [{
        adapter,
        origins: [
          ...SITE_LINE_TYPE_META[siteType].builtinHosts.flatMap(host => [`http://${host}`, `https://${host}`]),
          // 用户线路：仅启用且已适配（旗标缺省视为已适配）的线路注册；标记未适配即从支持列表剔除
          ...adaptedConfiguredOrigins(settings.routes?.[siteType]),
        ],
      }];
    }
    // 123av 轻量内容站点：不在名册与线路表（无镜像线路语义、无影片数据种类），
    // origins 取适配器自带官方域 + 用户已配置线路；站点身份由适配器提供，不进站点名册。
    if (adapter.siteId === AV123_SITE_ID) {
      return [{
        adapter,
        origins: [...AV123_BUILTIN_ORIGINS, ...adaptedConfiguredOrigins(settings.routes?.[AV123_SITE_ID])],
      }];
    }
    return [];
  }));
}
