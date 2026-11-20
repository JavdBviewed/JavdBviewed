/**
 * @file siteLines.ts
 * @description 站点类型注册表与线路适配解析：popup 站点支持判定、内容站点注册与线路管理共用的单一事实源
 * @module shared
 */

/** 线路管理支持的站点类型（扩展新站点：在此追加一项并在 SITE_LINE_TYPE_META 登记元数据即可） */
export const SITE_LINE_TYPES = ['javdb', 'javbus', 'missav'] as const;

export type SiteLineType = (typeof SITE_LINE_TYPES)[number];

export interface SiteLineTypeMeta {
  id: SiteLineType;
  /** 界面展示名 */
  label: string;
  /** 默认主线路 URL */
  defaultPrimary: string;
  /** 内置已适配域名（不属于用户线路实体，作为自动判定基线） */
  builtinHosts: readonly string[];
}

export const SITE_LINE_TYPE_META: Record<SiteLineType, SiteLineTypeMeta> = {
  javdb: {
    id: 'javdb',
    label: 'JavDB',
    defaultPrimary: 'https://javdb.com',
    builtinHosts: ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com'],
  },
  javbus: {
    id: 'javbus',
    label: 'JavBus',
    defaultPrimary: 'https://www.javbus.com',
    builtinHosts: ['javbus.com', 'www.javbus.com'],
  },
  missav: {
    id: 'missav',
    label: 'MissAV',
    // 正站 missav.ws（Cloudflare 盾，真浏览器+代理可过）；镜像候选=官方族在用域 .ai/.cm/.cyou/.vip/.run/.chat/.cloud
    // （2026-11-20 实勘定罪·按族分型，判定方法学「404=真站未部署，301→乱码=farm」见 .trellis/tasks/11-20-cloud-2-0-plan/research/2026-11-20-domain-fix.md）。
    defaultPrimary: 'https://missav.ws',
    // ⚠️ 域名三分法（2026-11-20 定案；git 溯源 0e78a66e3 证明当初「候选含 missav.com/.asia」并无定罪依据，本表为首次定罪登记）：
    //   仿冒 farm（301→仿冒首页，禁止登记进任何官方域常量/默认线路/测试夹具）：missav.com、missav.asia、missav.com.tw、missav123.com。
    //   同族掉线（曾经族内、现已掉线；非仿冒，不入候选不登记）：missav.life（404 孤儿）、missav.shop（523 桥接失败）。
    //   存疑未勘（CF 挡住，不入候选不登记）：missav.live。
    // 封面/预览资产域 fourhoi.com=官方 CDN（Referer 门+真实片段 206），纯 <img>/<a> 展示不做站点身份，勿加入本表（判定见 domain-fix.md）。
    // 本表是 missav 官方域唯一事实源：siteRegistry/popup 判定/线路基线直读，SITE_SESSION_SPECS.missav.builtinHosts 派生自它。
    builtinHosts: ['missav.ws', 'missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'],
  },
};

export function isSiteLineType(value: unknown): value is SiteLineType {
  return typeof value === 'string' && (SITE_LINE_TYPES as readonly string[]).includes(value);
}

export function normalizeSiteLineType(value: unknown, fallback: SiteLineType = 'javdb'): SiteLineType {
  return isSiteLineType(value) ? value : fallback;
}

/** settings.routes 单个站点段的宽松形态（storage 数据不可信，全部 unknown 入参再归一） */
export interface SiteRouteBlock {
  primary?: unknown;
  /** 主线路适配开关；undefined 视为已适配（保持旧数据自动判定行为） */
  primaryAdapted?: unknown;
  alternatives?: unknown;
}

interface SiteRouteAlternativeLike {
  url?: unknown;
  enabled?: unknown;
  /** 备用线路适配开关；undefined 视为已适配 */
  adapted?: unknown;
}

/** http(s) URL 归一为 origin；非法或非 http(s) 返回 null */
export function originOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export type SiteLineMatchReason = 'unmatched' | 'disabled' | 'unadapted';

export type SiteLineMatch = {
  /** URL 命中内置域名或任意站点类型的已配置线路 */
  matched: boolean;
  siteType?: SiteLineType;
  origin?: string;
  /** configured=用户线路实体（适配旗标可覆盖）；builtin=内置域名（恒为已适配） */
  source?: 'configured' | 'builtin';
  isPrimary: boolean;
  enabled: boolean;
  /** 适配旗标：line.adapted !== false（undefined 自动判定为已适配） */
  adapted: boolean;
  /** 扩展实际适配该线路 = 命中且启用且已适配 */
  effective: boolean;
  reason?: SiteLineMatchReason;
};

const UNMATCHED: SiteLineMatch = {
  matched: false,
  isPrimary: false,
  enabled: false,
  adapted: false,
  effective: false,
  reason: 'unmatched',
};

function readRoutesBlock(routes: unknown, siteType: SiteLineType): SiteRouteBlock | undefined {
  if (!routes || typeof routes !== 'object') return undefined;
  const block = (routes as Record<string, unknown>)[siteType];
  return block && typeof block === 'object' ? (block as SiteRouteBlock) : undefined;
}

function readAlternatives(block: SiteRouteBlock): SiteRouteAlternativeLike[] {
  return Array.isArray(block.alternatives) ? (block.alternatives as SiteRouteAlternativeLike[]) : [];
}

/**
 * 解析 URL 对应的线路与适配状态。
 *
 * 判定优先级：用户配置线路（含适配旗标）> 内置域名基线（恒已适配）> 未命中。
 * 主线路无独立 enabled 概念（恒启用）。
 */
export function resolveSiteLine(url: unknown, routes: unknown): SiteLineMatch {
  const origin = originOf(url);
  if (!origin) return UNMATCHED;

  for (const siteType of SITE_LINE_TYPES) {
    const block = readRoutesBlock(routes, siteType);
    if (!block) continue;

    if (originOf(block.primary) === origin) {
      const adapted = block.primaryAdapted !== false;
      return {
        matched: true,
        siteType,
        origin,
        source: 'configured',
        isPrimary: true,
        enabled: true,
        adapted,
        effective: adapted,
        ...(adapted ? {} : { reason: 'unadapted' as const }),
      };
    }

    for (const alt of readAlternatives(block)) {
      if (originOf(alt?.url) !== origin) continue;
      const enabled = alt.enabled !== false;
      const adapted = alt.adapted !== false;
      const effective = enabled && adapted;
      return {
        matched: true,
        siteType,
        origin,
        source: 'configured',
        isPrimary: false,
        enabled,
        adapted,
        effective,
        ...(effective ? {} : { reason: !enabled ? ('disabled' as const) : ('unadapted' as const) }),
      };
    }
  }

  for (const siteType of SITE_LINE_TYPES) {
    const host = origin.replace(/^https?:\/\//, '');
    if (SITE_LINE_TYPE_META[siteType].builtinHosts.includes(host)) {
      return {
        matched: true,
        siteType,
        origin,
        source: 'builtin',
        isPrimary: false,
        enabled: true,
        adapted: true,
        effective: true,
      };
    }
  }

  return UNMATCHED;
}

/**
 * 某站点类型下「扩展应注册适配」的配置线路 origin 列表：
 * 启用且已适配（旗标缺省视为已适配），按 origin 归一去重。
 * 供内容侧站点注册表与线路统计复用。
 */
export function adaptedConfiguredOrigins(block: SiteRouteBlock | undefined): string[] {
  if (!block) return [];
  const origins: string[] = [];
  const primaryOrigin = originOf(block.primary);
  if (primaryOrigin && block.primaryAdapted !== false) origins.push(primaryOrigin);
  for (const alt of readAlternatives(block)) {
    if (alt.enabled === false || alt.adapted === false) continue;
    const altOrigin = originOf(alt.url);
    if (altOrigin) origins.push(altOrigin);
  }
  return Array.from(new Set(origins));
}
