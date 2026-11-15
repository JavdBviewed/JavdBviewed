/** @file siteRegistry.ts @description 内容与后台共用精确站点注册 @module apps/shared */
import { createSiteRegistry, javdbAdapter, javbusAdapter, missavAdapter } from '../../features/siteSupport';
import type { EmbyMatchUrlConfig } from '../../features/embyEnhancement';
import {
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
const builtins: ReadonlyArray<{ adapter: typeof javdbAdapter | typeof javbusAdapter | typeof missavAdapter; siteType: SiteLineType }> = [
  { adapter: javdbAdapter, siteType: 'javdb' },
  { adapter: javbusAdapter, siteType: 'javbus' },
  { adapter: missavAdapter, siteType: 'missav' },
];

export function createContentSiteRegistry(settings: ContentRuntimeSettings) {
  return createSiteRegistry(builtins.map(({ adapter, siteType }) => {
    return {
      adapter,
      origins: [
        ...SITE_LINE_TYPE_META[siteType].builtinHosts.flatMap(host => [`http://${host}`, `https://${host}`]),
        // 用户线路：仅启用且已适配（旗标缺省视为已适配）的线路注册；标记未适配即从支持列表剔除
        ...adaptedConfiguredOrigins(settings.routes?.[siteType]),
      ],
    };
  }));
}
