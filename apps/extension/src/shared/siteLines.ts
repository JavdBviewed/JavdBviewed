/**
 * @file siteLines.ts
 * @description 站点类型注册表与线路适配解析：popup 站点支持判定、内容站点注册与线路管理共用的单一事实源
 * @module shared
 */

/** 线路管理支持的站点类型（扩展新站点：在此追加一项并在 SITE_LINE_TYPE_META 登记元数据即可） */
export const SITE_LINE_TYPES = ['javdb', 'javbus', 'missav', 'avmoo', 'javlibrary'] as const;

export type SiteLineType = (typeof SITE_LINE_TYPES)[number];

/**
 * 出厂默认备用线路的一条（12-04 补的事实位）。
 * 只登记「URL + 界面说明」两件事：是否启用、什么时候加的是**运行时**字段，由派生处补，
 * 不进这张表——表里一旦有 `enabled`/`addedAt`，就等于把用户数据的形状写进了事实源。
 */
export interface SiteDefaultAlternativeLine {
  url: string;
  /** 线路上界面上显示的那句说明（例如「备用线路1」），显示文字也属于出厂事实 */
  description: string;
}

/** 站点表的派生读法：一站的出厂默认线路（主线路 + 备用线路），不含运行时字段 */
export interface SiteDefaultRouteLines {
  primary: string;
  alternatives: readonly SiteDefaultAlternativeLine[];
}

export interface SiteLineTypeMeta {
  id: SiteLineType;
  /** 界面展示名 */
  label: string;
  /** 默认主线路 URL */
  defaultPrimary: string;
  /**
   * 这一站的**出厂默认备用线路**（12-04 补齐）：新装机给哪几条备用线路、界面上「恢复默认」
   * 该恢复成什么，都以这里为准。此前这三站的默认备用线路只写在
   * `features/routeManagement/defaultRoutes.ts` 与线路管理页里，两处还与出厂默认不一致
   * （JavBus 三条防屏蔽地址只在其中一份里，JavDB 恢复默认少一条且说明文字不同）。
   * 它与 `builtinHosts` 是两件事，别混用：`builtinHosts` 参与**站点身份判定**
   * （`resolveSiteLine` 的内置基线通道），这里只是出厂就带的线路条目，不参与判定。
   */
  defaultAlternatives: readonly SiteDefaultAlternativeLine[];
  /** 内置已适配域名（不属于用户线路实体，作为自动判定基线） */
  builtinHosts: readonly string[];
  /**
   * 这一站的**域族形状规则**（2026-12-02 加）：一条规则描述"这一族的可注册域长什么样"。
   * 命中规则的域名整族算这一站（含任意级子域），不必每换一个镜像就往 `builtinHosts` 里补一条。
   * 留空 = 这一站**没有可信形状可写**，只按 `builtinHosts` ∪ 用户配置线路判定（宁缺勿编）。
   * 判定实现见本文件 `hostMatchesSiteHostFamilyRules`；会话登录态的域家族读取见
   * `features/cloudSync/siteSessionVault.ts` 的 `readSiteHostFamily`。
   */
  hostFamilyRules?: readonly SiteHostFamilyRule[];
}

/**
 * 域族形状规则：按"可注册域"（主机名最后两段）整段比对，所以仿冒后缀在结构上就进不来——
 * `javdb.com.evil.com` 的可注册域是 `evil.com`，`javdb568.evil.com` 同理（写法口径沿用
 * `features/siteSupport/adapters/stripchat.ts` 的 `isStripchatHost`：整段相等或以点分隔）。
 */
export interface SiteHostFamilyRule {
  /** 品牌标签：可注册域的第一段必须以它开头（`javdb`） */
  brand: string;
  /** 品牌标签后是否允许出现轮换的数字（`javdb570`/`javdb568` 这一类镜像换号） */
  numbered: boolean;
  /** 这一族在用的顶级域，只登记有仓内证据的，一个都不多写（同 missav 三分法的定罪纪律） */
  tlds: readonly string[];
}

/**
 * 在用的 JavDB 编号镜像是既成事实，不必逐条登记：
 * 域名表里已有 `javdb570.com`/`javdb575.com`（本文件下方与 `siteSessionCookies.ts`），
 * 中文显示名表也把这两域叫"镜像 1/镜像 2"（`siteLineDisplayNames.ts:20-21`），
 * 线路用例里 `javdb36.com`/`javdb100.com`/`javdb200.com` 都是用户自配的同类镜像
 * （`siteLines.test.ts:159-172`）。形状只有一个变量：数字会变、顶级域仍是 .com。
 *
 * 刻意**不**把 `.cc`/`.me`/`.fun` 之类写进来：本仓没有任何一处证据说它们是 JavDB 官方域，
 * 写进去就是编造判定边界（这些形状也正好是仿冒注册爱用的）。需要时按证据补 `tlds`，
 * 或者由用户在"线路管理"里加一条线路（线路域名本来就并入域家族）。
 */
const JAVDB_HOST_FAMILY_RULES: readonly SiteHostFamilyRule[] = [
  { brand: 'javdb', numbered: true, tlds: ['com'] },
];

export const SITE_LINE_TYPE_META: Record<SiteLineType, SiteLineTypeMeta> = {
  javdb: {
    id: 'javdb',
    label: 'JavDB',
    defaultPrimary: 'https://javdb.com',
    // 出厂就带的三条备用线路：570/575 是域名表里那两个在用的编号镜像，
    // javdb36 是历史出厂值（同族编号镜像，靠 hostFamilyRules 认族，不必进 builtinHosts）
    defaultAlternatives: [
      { url: 'https://javdb570.com', description: '备用线路1' },
      { url: 'https://javdb575.com', description: '备用线路2' },
      { url: 'https://javdb36.com', description: '备用线路3' },
    ],
    // 下面这几个是**已知示例**，不是判定边界：镜像换号由 hostFamilyRules 覆盖
    builtinHosts: ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com'],
    hostFamilyRules: JAVDB_HOST_FAMILY_RULES,
  },
  javbus: {
    id: 'javbus',
    label: 'JavBus',
    defaultPrimary: 'https://www.javbus.com',
    // 三条防屏蔽地址是出厂默认，也是 JavBus 站点身份的域名来源之一：
    // 它们换的是牌子不是号，域族规则覆盖不到（见下面注释），只能逐条登记
    defaultAlternatives: [
      { url: 'https://www.seejav.cyou', description: '防屏蔽地址1' },
      { url: 'https://www.busjav.cyou', description: '防屏蔽地址2' },
      { url: 'https://www.fanbus.cyou', description: '防屏蔽地址3' },
    ],
    // 不写域族规则：JavBus 的镜像是换牌子不是换号（seejav.cyou/busjav.cyou/fanbus.cyou），
    // 任何按 `javbus` 品牌写的形状规则都覆盖不到它们，写了只会给出假安全感
    builtinHosts: ['javbus.com', 'www.javbus.com'],
  },
  missav: {
    id: 'missav',
    label: 'MissAV',
    // 正站 missav.ws（Cloudflare 盾，真浏览器+代理可过）；镜像候选=官方族在用域 .ai/.cm/.cyou/.vip/.run/.chat/.cloud
    // （2026-11-20 实勘定罪·按族分型，判定方法学「404=真站未部署，301→乱码=farm」见 .trellis/tasks/11-20-cloud-2-0-plan/research/2026-11-20-domain-fix.md）。
    defaultPrimary: 'https://missav.ws',
    // 出厂不带备用线路：官方族八域已经在下面 builtinHosts 里作为内置基线自动适配，
    // 再登记一遍就是把同一批域名抄成第二份（2026-11-20 定案，见 builtinHosts 上方注释）
    defaultAlternatives: [],
    // ⚠️ 域名三分法（2026-11-20 定案；git 溯源 0e78a66e3 证明当初「候选含 missav.com/.asia」并无定罪依据，本表为首次定罪登记）：
    //   仿冒 farm（301→仿冒首页，禁止登记进任何官方域常量/默认线路/测试夹具）：missav.com、missav.asia、missav.com.tw、missav123.com。
    //   同族掉线（曾经族内、现已掉线；非仿冒，不入候选不登记）：missav.life（404 孤儿）、missav.shop（523 桥接失败）。
    //   存疑未勘（CF 挡住，不入候选不登记）：missav.live。
    // 封面/预览资产域 fourhoi.com=官方 CDN（Referer 门+真实片段 206），纯 <img>/<a> 展示不做站点身份，勿加入本表（判定见 domain-fix.md）。
    // 本表是 missav 官方域唯一事实源：siteRegistry/popup 判定/线路基线直读，SITE_SESSION_SPECS.missav.builtinHosts 派生自它。
    builtinHosts: ['missav.ws', 'missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'],
    // 不写域族规则（12-02 复核）：仿冒 farm `missav123.com` 与官方域只差一个数字段，
    // 任何 `missav`+数字 的形状规则都会把已定罪的仿冒域放进来；只认上面这张定罪表
  },
  avmoo: {
    id: 'avmoo',
    label: 'AVMOO',
    // avmoo.com 会 301 到 avmoo.shop；avmoo.shop 为当前正站，avmoo.cyou 为在用镜像（油猴脚本 @include 实证）。
    defaultPrimary: 'https://avmoo.shop',
    defaultAlternatives: [],
    builtinHosts: ['avmoo.shop', 'www.avmoo.shop', 'avmoo.com', 'avmoo.cyou'],
    // 域族规则：品牌 avmoo + 在用顶级域，镜像换 TLD 不必逐条补；仿冒后缀（avmoo.evil.com）可注册域是 evil.com，结构上进不来。
    hostFamilyRules: [{ brand: 'avmoo', numbered: false, tlds: ['shop', 'com', 'cyou'] }],
  },
  javlibrary: {
    id: 'javlibrary',
    label: 'JAVLibrary',
    defaultPrimary: 'https://www.javlibrary.com',
    defaultAlternatives: [],
    builtinHosts: ['javlibrary.com', 'www.javlibrary.com'],
  },
};

/**
 * 三站出厂默认线路的唯一派生出口（线路管理页、设置出厂值、会话域家族基线都读这里）。
 * 返回的是表里的**同一批只读引用**，调用方要改就先克隆——事实源不接受就地修改。
 */
export function siteDefaultRouteLines(): Record<SiteLineType, SiteDefaultRouteLines> {
  const out = {} as Record<SiteLineType, SiteDefaultRouteLines>;
  for (const siteId of SITE_LINE_TYPES) {
    const meta = SITE_LINE_TYPE_META[siteId];
    out[siteId] = { primary: meta.defaultPrimary, alternatives: meta.defaultAlternatives };
  }
  return out;
}

/** 这一站登记的域族形状规则；没登记返回空表（= 只按域名清单判定），调用方不必各自判空 */
export function siteHostFamilyRules(siteId: unknown): readonly SiteHostFamilyRule[] {
  if (typeof siteId !== 'string' || !siteId) return [];
  return SITE_LINE_TYPE_META[siteId as SiteLineType]?.hostFamilyRules ?? [];
}

/**
 * 取主机名的可注册域（最后两段，小写、去端口）。
 * 非法写法一律给空串：空值、带协议/路径/查询串、带尾点（`javdb568.com.` 这种根点写法
 * 是 DNS 全限定写法，站点身份不接受）、前导点、空标签与纯数字尾段（IP 直连）。
 */
export function registrableDomainOf(host: unknown): string {
  if (typeof host !== 'string') return '';
  const raw = host.trim().toLowerCase();
  if (!raw || raw.endsWith('.') || raw.startsWith('.') || raw.startsWith('[')) return '';
  if (/[/?#@\\]/.test(raw)) return '';
  const withoutPort = raw.replace(/:\d+$/, '');
  const labels = withoutPort.split('.');
  if (labels.length < 2) return '';
  const tail = labels[labels.length - 1];
  // 纯数字尾段说明这是 IP 而不是域名
  if (!tail || /^\d+$/.test(tail)) return '';
  if (labels.some((label) => !label)) return '';
  return `${labels[labels.length - 2]}.${tail}`;
}

/**
 * host 是否命中给定域族形状规则之一（整段比对可注册域，不做子串包含）。
 * 拿不到可注册域（非法写法）直接 false——非法主机名不当作任何站的域族。
 */
export function hostMatchesSiteHostFamilyRules(host: unknown, rules: readonly SiteHostFamilyRule[]): boolean {
  if (!rules || rules.length === 0) return false;
  const registrable = registrableDomainOf(host);
  if (!registrable) return false;
  const split = registrable.indexOf('.');
  const label = registrable.slice(0, split);
  const tld = registrable.slice(split + 1);
  return rules.some((rule) => {
    if (!rule || !rule.brand) return false;
    if (!rule.tlds.some((t) => t === tld)) return false;
    if (label === rule.brand) return true;
    if (!rule.numbered) return false;
    return label.startsWith(rule.brand) && /^\d+$/.test(label.slice(rule.brand.length));
  });
}

/**
 * 域族判定的唯一入口（12-02）：**已知示例域** ∪ **域族形状规则**，两条通道任一命中即算同族。
 *
 * 两条通道都拒绝仿冒后缀，口径与 `features/siteSupport/adapters/stripchat.ts` 的
 * `isStripchatHost` 一致（整段相等或以点分隔的后缀，不做子串包含）：
 * - 清单通道：`h === d || h.endsWith('.' + d)` ⇒ `javdb.com.evil.com` 拒；
 * - 规则通道：先把 host 收敛成可注册域再整段比对 ⇒ `javdb568.evil.com`、`eviljavdb.com` 拒。
 *
 * cookie 的域属性写法 `.javdb.com`（前导点）照常命中；带尾点的 `javdb568.com.` 是非法主机名写法，一律拒。
 */
export function hostMatchesDomainFamily(
  host: unknown,
  hosts: readonly string[],
  rules: readonly SiteHostFamilyRule[] = [],
): boolean {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase().replace(/^\.+/, '');
  if (!h || h.endsWith('.')) return false;
  if ((hosts ?? []).some((d) => h === d || h.endsWith(`.${d}`))) return true;
  return hostMatchesSiteHostFamilyRules(h, rules);
}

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
