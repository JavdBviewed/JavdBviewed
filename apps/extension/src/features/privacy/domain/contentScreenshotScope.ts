/**
 * @file contentScreenshotScope.ts
 * @description 内容页截图模糊的范围判定：这一页算哪一站、算哪种形态（站点集合与元素档案见 contentPageProfiles）
 * @module features/privacy/domain
 *
 * 这里是「隐私功能跟着站点走」的收敛点：
 * - 站点集合 = 站点名册 ∩ 已登记内容页档案（`contentPageProfiles.ts`），不写死是哪几站；
 * - 主机名归谁 = `features/siteSupport/domain/siteHosts.ts`，域名与域族规则都不在本文件出现；
 * - 页面形态 = 各站自己的路由判定（missav 直接用它的适配器 `classifyMissavRoute`）。
 *
 * 结果只有两种：认出站点+形态+档案 → 这一页归本功能管；否则 null → 什么都不做（不猜站点）。
 * 没有档案的站点（例如只做账号采集的直播平台）不会被列进保护范围，
 * 免得出一个「界面有开关、页面根本不生效」的假格子。
 */
import { classifyMissavRoute, resolveSiteIdByHost, type SiteHostRoutes, type SiteId } from '../../siteSupport';
import { contentPageProfile, isContentScreenshotSite, type ContentPageShape } from './contentPageProfiles';

export {
  contentPageProfile,
  contentScreenshotSiteIds,
  createDefaultContentPagesSites,
  isContentScreenshotSite,
} from './contentPageProfiles';
export type { ContentPageProfile, ContentPageShape } from './contentPageProfiles';

/** 内容页类型 = 站点名 + 形态（例如 `javdb-detail`）。站点名来自名册，所以这里不枚举站点。 */
export type ContentPageKind = string;

/** 站点名 + 形态 → 内容页类型字符串。 */
export function contentPageKindOf(siteId: SiteId, shape: ContentPageShape): ContentPageKind {
  return `${siteId}-${shape}`;
}

/** 内容页类型 → 站点名与形态；不是本功能认得的类型给 null。 */
export function parseContentPageKind(kind: ContentPageKind | null | undefined): { siteId: SiteId; shape: ContentPageShape } | null {
  if (!kind) return null;
  const split = kind.lastIndexOf('-');
  if (split <= 0) return null;
  const siteId = kind.slice(0, split);
  const shape = kind.slice(split + 1) as ContentPageShape;
  if (!isContentScreenshotSite(siteId)) return null;
  if (!contentPageProfile(siteId, shape)) return null;
  return { siteId, shape };
}

/** 主机名或页面地址 → 受保护站点名；不在名册里、或这一站没有内容页档案，返回 null（不猜）。 */
export function resolveContentScreenshotSiteId(url: unknown, routes?: SiteHostRoutes): SiteId | null {
  const host = typeof url === 'string' ? (parseHost(url) || url) : (url as { hostname?: unknown } | null | undefined)?.hostname;
  const siteId = resolveSiteIdByHost(host, routes);
  return isContentScreenshotSite(siteId) ? siteId : null;
}

/** 从地址里取主机名；不是地址（就是裸主机名）时返回空串。 */
function parseHost(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return '';
  }
}

/**
 * 这一站的页面上是哪一种形态：先认出站点，再按这一站自己的路由判定分形态。
 * missav 直接复用适配器的路由分类（列表／收藏／演员／作品四态），路径规则不在这里另抄一份；
 * 收藏页与列表页要糊的是同一批卡片，所以按列表形态处理。
 */
export function resolveContentPageShape(
  siteId: SiteId,
  location: { hostname?: string; pathname?: string } | URL,
): ContentPageShape | null {
  const pathname = typeof location.pathname === 'string' ? location.pathname.toLowerCase() : '';
  if (siteId === 'javdb') {
    if (pathname.startsWith('/actors/')) return 'actor';
    return pathname.startsWith('/v/') ? 'detail' : 'list';
  }
  if (siteId === 'javbus') {
    if (pathname.startsWith('/star/')) return 'actor';
    if (pathname.startsWith('/movie/')) return 'detail';
    // JavBus 的作品页就是根路径下的番号段，与既有判定同一形状；搜索页不算作品页
    const looksLikeCode = /^\/[a-z0-9]+-[a-z0-9]+(?:[/?]|$)/i.test(pathname);
    return looksLikeCode && !pathname.startsWith('/search') ? 'detail' : 'list';
  }
  if (siteId === 'missav') {
    const route = classifyMissavRoute(toUrl(location));
    if (!route) return 'list';
    return route.kind === 'actor' ? 'actor' : route.kind === 'detail' ? 'detail' : 'list';
  }
  return null;
}

/** 把 location 形状的入参收敛成 URL：适配器只认 URL，不认散装字段。 */
function toUrl(location: { hostname?: string; pathname?: string } | URL): URL {
  if (location instanceof URL) return location;
  const host = typeof location.hostname === 'string' ? location.hostname : '';
  const pathname = typeof location.pathname === 'string' && location.pathname ? location.pathname : '/';
  return new URL(`https://${host}${pathname}`);
}
