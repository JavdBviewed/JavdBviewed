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
import { ensureUsableSiteOrigin } from './lineHealth';
import { SITE_LINE_TYPES, originOf, type SiteLineType } from '../../shared/siteLines';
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

/** 记录里存下来的链接：旧记录只有绝对地址；新记录带「站点 + 站内路径」，优先按它拼。 */
export interface StoredSiteLink {
  url?: string | null;
  siteId?: string | null;
  sitePath?: string | null;
}

/** 写记录时从地址里取出「站点 + 站内路径」；认不出站点就返回空对象，不写这两个字段。 */
export function siteLinkFieldsOfUrl(url: string): { siteId?: string; sitePath?: string } {
  const parts = splitSiteLink(String(url ?? '').trim());
  if (!parts) return {};
  return { siteId: parts.siteId, sitePath: parts.path };
}

/**
 * 存下来的链接 → 当前线路下的地址。
 * 有站点 + 站内路径就直接按它们拼（不依赖旧 host 还能被认出来）；没有就回落到旧地址认站换域。
 */
export async function resolveStoredLink(link: StoredSiteLink): Promise<string> {
  const url = typeof link?.url === 'string' ? link.url.trim() : '';
  const siteId = typeof link?.siteId === 'string' ? link.siteId.trim() : '';
  const sitePath = typeof link?.sitePath === 'string' ? link.sitePath.trim() : '';
  if (siteId && sitePath && sitePath.startsWith('/') && isLineSite(siteId)) {
    try {
      const origin = new URL(await getRouteManager().getCurrentRoute(siteId)).origin;
      if (origin) return `${origin}${sitePath}`;
    } catch {
      // 线路读不到：回落到旧地址的处理
    }
  }
  return url ? resolveSiteLink(url) : '';
}

/** 打开前解析出来的最终地址：带了「是否换过线路」的说明，界面可提示用户。 */
export interface OpenSiteLinkResult {
  url: string;
  switchedFrom?: string;
  switchedTo?: string;
}

/**
 * 打开前的解析：先按站点 + 路径换到当前线路，再确认这条线路现在还能用。
 * 首选打不开/成了停放页时，在同站其它已启用线路上找能用的那条并切换；全都不行就用原首选。
 * 只给真正打开页面的入口用（打开动作可以多等一次探活），渲染/展示不要走这个。
 */
export async function resolveStoredLinkForOpen(link: StoredSiteLink): Promise<OpenSiteLinkResult> {
  const url = typeof link?.url === 'string' ? link.url.trim() : '';
  const rawSiteId = typeof link?.siteId === 'string' ? link.siteId.trim() : '';
  const rawSitePath = typeof link?.sitePath === 'string' ? link.sitePath.trim() : '';

  let lineSite: SiteLineType | null = null;
  let sitePath = '';
  if (rawSiteId && rawSitePath.startsWith('/') && isLineSite(rawSiteId)) {
    lineSite = rawSiteId;
    sitePath = rawSitePath;
  } else if (url) {
    const parts = splitSiteLink(url);
    if (parts && isLineSite(parts.siteId)) {
      lineSite = parts.siteId;
      sitePath = parts.path;
    }
  }
  if (!lineSite || !sitePath) {
    return { url: url ? await resolveSiteLink(url) : '' };
  }

  const usable = await ensureUsableSiteOrigin(lineSite);
  const origin = (originOf(usable.origin) || usable.origin).replace(/\/$/, '');
  if (!origin) {
    return { url: await resolveStoredLink(link) };
  }
  return {
    url: `${origin}${sitePath}`,
    ...(usable.switched ? { switchedFrom: usable.from, switchedTo: usable.to } : {}),
  };
}
