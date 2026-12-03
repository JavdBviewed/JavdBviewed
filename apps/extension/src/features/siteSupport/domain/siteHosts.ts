/**
 * @file siteHosts.ts
 * @description 主机名 → 站点名：站点集合与域名边界一律从既有名册、线路表派生，调用方不再手抄域名
 * @module features/siteSupport
 *
 * 为什么要单独这一处：截图保护这类「本来就该跟着站点走」的功能，此前各自抄了一份 javdb/javbus
 * 域名清单，也各自写死了「支持哪几站」。站点登记进名册之后它们照样认不出来、也永远不会生效，
 * 用户在界面上看不见任何异常。这里把「这个主机名算哪一站、哪些站需要跟着站点走」收成一个口径。
 *
 * 判定通道（任一命中即算这一站，域名一个都不新写）：
 * 1. `shared/siteLines.ts` 的 `SITE_LINE_TYPE_META.builtinHosts`（各站已定罪的官方域清单）；
 * 2. 同表的 `hostFamilyRules` 域族形状规则（JavDB 换号镜像靠这条，不必逐条登记）；
 * 3. 内置默认线路表 `features/routeManagement/defaultRoutes.ts` 里登记的线路域名
 *    —— JavBus 的 seejav/busjav/fanbus 是「换牌子不换品牌」的镜像，域族规则覆盖不到
 *    （siteLines 里 javbus 那段注释已说明为什么不敢写形状规则），所以从默认线路取；
 * 4. 用户自己加的线路：入参带上 `settings.routes` 时按 `adaptedConfiguredOrigins` 认站，
 *    与 `apps/shared/siteRegistry.ts` 的站点注册口径完全一致；
 * 5. 不在线路表里的已登记站点（直播平台这一类）：指向该站适配器自带的主机判定函数，
 *    仍然不复制域名。
 *
 * 所有通道都拒绝仿冒写法：清单通道要求整段相等或以点分隔的后缀，规则通道先把主机收敛成
 * 可注册域再整段比对（判定实现见 `shared/siteLines.ts`，本文件不重复那套逻辑）。
 * missav 的仿冒 farm（missav.com/.asia/.com.tw/missav123.com）不在上面任何一张表里，
 * 因此结论就是「不是 missav」——与 siteLines 的三分法定罪口径一致。
 */
import {
  SITE_LINE_TYPE_META,
  SITE_LINE_TYPES,
  adaptedConfiguredOrigins,
  hostMatchesDomainFamily,
  originOf,
  registrableDomainOf,
  type SiteHostFamilyRule,
  type SiteLineType,
  type SiteRouteBlock,
} from '../../../shared/siteLines';
// defaultRoutes 是 DOM-free 叶子模块；utils/config.ts 与线路用例同样直引它，
// 避免把整个 features/routeManagement 桶（含 fetch / chrome 依赖）拖进内容脚本闭包。
import { createDefaultRouteSettings } from '../../routeManagement/defaultRoutes';
import { STRIPCHAT_SITE_ID, isStripchatHost } from '../adapters/stripchat';
import { REGISTERED_SITE_IDS } from './dataKinds';
import type { SiteId } from './types';

/** 用户线路段：`settings.routes` 的宽松形态，交给 shared 的读取函数解析。 */
export type SiteHostRoutes = Readonly<Record<string, SiteRouteBlock | undefined>>;

/**
 * 不在线路表里的已登记站点（直播平台这一类）的主机判定。
 * 这里登记的只有「用哪个已有函数判」，不登记域名——域名归各站适配器自己那份判定里。
 */
const NON_LINE_SITE_HOST_MATCHERS: ReadonlyArray<{
  siteId: SiteId;
  match: (host: string | undefined | null) => boolean;
}> = [
  { siteId: STRIPCHAT_SITE_ID, match: isStripchatHost },
];

/** 这一站是否登记了线路元数据（= 走 siteLines + 默认线路表这两条通道）。 */
function isLineSite(siteId: SiteId): siteId is SiteLineType {
  return (SITE_LINE_TYPES as readonly string[]).includes(siteId);
}

/** origin → 主机名（含端口剥离），拿不到给空串。 */
function hostOfOrigin(origin: string): string {
  return origin.replace(/^https?:\/\//, '');
}

/**
 * 内置默认线路里属于这一站的域名：origin 主机名 + 它的可注册域两种写法都收进来。
 * 收可注册域是因为默认线路按 `https://www.seejav.cyou` 登记，而页面主机名可能是裸域
 * `seejav.cyou`——同一个站，带不带 www 不该影响站点身份。
 */
function defaultRouteHosts(siteType: SiteLineType): string[] {
  const routes = createDefaultRouteSettings() as Record<string, { primary?: unknown; alternatives?: unknown } | undefined>;
  const block = routes[siteType];
  if (!block) return [];
  const urls: unknown[] = [block.primary];
  if (Array.isArray(block.alternatives)) {
    for (const alt of block.alternatives as Array<{ url?: unknown }>) urls.push(alt?.url);
  }

  const hosts: string[] = [];
  for (const raw of urls) {
    const origin = originOf(raw);
    if (!origin) continue;
    const host = hostOfOrigin(origin);
    if (!host) continue;
    hosts.push(host);
    const registrable = registrableDomainOf(host);
    if (registrable && registrable !== host) hosts.push(registrable);
  }
  return hosts;
}

/** 这一站的域名清单与域族形状规则；没有线路登记的非影片站返回空表，交给第 5 条通道判。 */
function siteHostSources(siteId: SiteId, routes?: SiteHostRoutes): { hosts: string[]; rules: readonly SiteHostFamilyRule[] } {
  if (!isLineSite(siteId)) return { hosts: [], rules: [] };
  const meta = SITE_LINE_TYPE_META[siteId];
  const configured = adaptedConfiguredOrigins(routes?.[siteId]).map(hostOfOrigin).filter(Boolean);
  return {
    hosts: [...meta.builtinHosts, ...defaultRouteHosts(siteId), ...configured],
    rules: meta.hostFamilyRules ?? [],
  };
}

/**
 * 这个主机名是否属于这一站。空值、非法主机名、仿冒写法一律 false。
 * 主机名可以带端口或前导点（cookie 的域写法），归一交给 `hostMatchesDomainFamily`。
 */
export function hostMatchesSite(siteId: SiteId | undefined, host: unknown, routes?: SiteHostRoutes): boolean {
  if (typeof siteId !== 'string' || !siteId) return false;
  if (typeof host !== 'string' || !host) return false;
  const sources = siteHostSources(siteId, routes);
  if (hostMatchesDomainFamily(host, sources.hosts, sources.rules)) return true;
  return NON_LINE_SITE_HOST_MATCHERS.some((entry) => entry.siteId === siteId && entry.match(host));
}

/**
 * 主机名 → 站点名：按站点名册逐站问「算不算你这儿」，命中即返回。
 * 认不出来返回 null——调用方据此什么都不做，不猜站点。
 *
 * 名册顺序稳定（就是 `SITE_DATA_KINDS` 的登记顺序），且任意两站的域家族互不相交，
 * 这条不相交前提由 `features/cloudSync/siteHostFamilyDisjoint.test.ts` 全量枚举钉住。
 */
export function resolveSiteIdByHost(host: unknown, routes?: SiteHostRoutes): SiteId | null {
  for (const siteId of REGISTERED_SITE_IDS) {
    if (hostMatchesSite(siteId, host, routes)) return siteId;
  }
  return null;
}

/**
 * 页面地址 → 站点名：只取主机名参与判定，协议、路径、查询串都不算站点身份。
 * 入参可以是 URL、location 形状的对象，或一个完整地址字符串。
 */
export function resolveSiteIdByUrl(url: unknown, routes?: SiteHostRoutes): SiteId | null {
  if (typeof url === 'string') {
    const origin = originOf(url);
    if (!origin) return null;
    return resolveSiteIdByHost(hostOfOrigin(origin), routes);
  }
  const host = (url as { hostname?: unknown } | null | undefined)?.hostname;
  return resolveSiteIdByHost(host, routes);
}

/** 站点名册（受保护站点集合的唯一来源）；新站点登记进 `SITE_DATA_KINDS` 就自动进这张表。 */
export function listRosterSiteIds(): readonly SiteId[] {
  return REGISTERED_SITE_IDS;
}
