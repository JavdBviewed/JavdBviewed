/**
 * @file siteLink.ts
 * @description 站点链接解析：记录里只认「站点 + 站内路径」，域名在打开那一刻按当前线路拼
 * @module features/routeManagement
 *
 * 立约缘由：记录/新作品里曾经直接存绝对地址（域名被写死）。源站换域或把某条线路的域注销后，
 * 换线路只影响新扫到的数据，旧记录永远指向失效域名（javdb575.com 已变成停放页）。
 * 这里把「判站点 → 取路径 → 拼当前线路」收成一个出口，打开前过一遍，域名不再固化。
 */
import { resolveSiteIdByUrl, type SiteHostRoutes } from '../siteSupport/domain/siteHosts';
import { SITE_LINE_TYPES, type SiteLineType } from '../../shared/siteLines';
import { createDefaultRouteSettings } from './defaultRoutes';
import { getRouteManager } from './index';

const ROUTES_CACHE_TTL_MS = 5000;
let cachedRoutes: { at: number; routes: SiteHostRoutes } | null = null;

/** 读一份线路配置快照：认用户自己加的线路域名，也认出厂默认；读不到时交给默认表。 */
async function readRoutesSnapshot(): Promise<SiteHostRoutes> {
  if (cachedRoutes && Date.now() - cachedRoutes.at < ROUTES_CACHE_TTL_MS) return cachedRoutes.routes;
  let routes: SiteHostRoutes;
  try {
    const result = await chrome.storage.local.get('settings');
    const settings = result?.settings as { routes?: SiteHostRoutes } | undefined;
    routes = settings?.routes ?? createDefaultRouteSettings();
  } catch {
    routes = createDefaultRouteSettings();
  }
  cachedRoutes = { at: Date.now(), routes };
  return routes;
}

function isLineSite(siteId: string): siteId is SiteLineType {
  return (SITE_LINE_TYPES as readonly string[]).includes(siteId);
}

/** 拆出来的站内路径（含查询串与 hash）。 */
export interface SiteLinkParts {
  siteId: string;
  path: string;
}

/**
 * 把地址拆成「站点 + 站内路径」；判不出站点（没登记、仿冒域、非 http(s)）返回 null。
 * 判站只用登记的域名族，不做宽泛猜测。
 */
export function splitSiteLink(url: string, routes?: SiteHostRoutes): SiteLinkParts | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const siteId = resolveSiteIdByUrl(parsed, routes);
    if (!siteId) return null;
    return { siteId, path: `${parsed.pathname}${parsed.search}${parsed.hash}` };
  } catch {
    return null;
  }
}

/**
 * 把存下来的地址换成当前可用线路下的地址。
 * 判不出站点、站点不在线路表里、或线路读不到时原样返回——宁可用旧地址，也不跳到猜出来的站。
 */
export async function resolveSiteLink(url: string): Promise<string> {
  const raw = String(url ?? '').trim();
  if (!raw) return url;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return url;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url;
  const routes = await readRoutesSnapshot();
  const parts = splitSiteLink(raw, routes);
  if (!parts || !isLineSite(parts.siteId)) return url;
  try {
    const origin = new URL(await getRouteManager().getCurrentRoute(parts.siteId)).origin;
    if (!origin) return url;
    const target = new URL(raw);
    target.protocol = new URL(origin).protocol;
    target.host = new URL(origin).host;
    return target.toString();
  } catch {
    return url;
  }
}

/** 批量版本：逐个解析，解析失败的原样保留。 */
export async function resolveSiteLinks(urls: readonly string[]): Promise<string[]> {
  return Promise.all(urls.map((url) => resolveSiteLink(url)));
}
