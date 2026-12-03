/**
 * @file defaultRoutes.ts
 * @description 出厂默认线路：从 shared/siteLines 的站点表派生，DOM-free，供 config 与后台线路管理器共用
 * @module features/routeManagement
 */
import type { ExtensionSettings } from '../../types';
import { SITE_LINE_TYPES, siteDefaultRouteLines, type SiteLineType } from '../../shared/siteLines';

export type RouteSettings = NonNullable<ExtensionSettings['routes']>;

/** 单站出厂默认线路段（备用线路补齐运行时字段后的形状，与线路管理页的站点段一致） */
export interface DefaultRouteAlternativeLine {
  url: string;
  enabled: boolean;
  description: string;
  addedAt: number;
}

/** 单站出厂默认线路段：主线路 + 备用线路；preferredUrl/updatedAt 属于用户状态，出厂不给 */
export interface DefaultRouteBlock {
  primary: string;
  alternatives: DefaultRouteAlternativeLine[];
}

/**
 * 三站出厂默认线路。域名与说明文字**一个都不在这里写**：全部来自
 * `shared/siteLines.ts` 的 `SITE_LINE_TYPE_META`（`defaultPrimary` / `defaultAlternatives`）。
 * 新增一站只需在站点表登记，这里按 `SITE_LINE_TYPES` 自动带上，不用再加字面量。
 */
export function createDefaultRouteSettings(now = Date.now()): RouteSettings {
  const defaults = siteDefaultRouteLines();
  const out = {} as Record<SiteLineType, DefaultRouteBlock>;
  for (const siteId of SITE_LINE_TYPES) {
    out[siteId] = {
      primary: defaults[siteId].primary,
      alternatives: defaults[siteId].alternatives.map((line) => ({
        url: line.url,
        // 出厂备用线路恒为启用：是否停用属用户状态，事实源里不写
        enabled: true,
        description: line.description,
        addedAt: now,
      })),
    };
  }
  return out as RouteSettings;
}
