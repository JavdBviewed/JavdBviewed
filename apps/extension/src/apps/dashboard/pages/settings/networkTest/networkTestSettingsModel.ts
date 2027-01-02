/**
 * @file networkTestSettingsModel.ts
 * @description 线路管理设置纯数据模型：站点类型线路默认值、映射、线路 CRUD、适配旗标、校验
 * @module apps/dashboard/pages/settings/networkTest
 */
import type { ExtensionSettings } from '../../../../../types';
import { mergeJavdbRoutesForPull, stampJavdbRouteEdit } from '../../../../../shared/javdbRouteSync';
import { SITE_LINE_TYPES, type SiteLineType } from '../../../../../shared/siteLines';
// 出厂默认线路的唯一出口是 defaultRoutes（它自己再派生自 shared/siteLines 的站点表）。
// 这里直引叶子模块而不走 features/routeManagement 桶：桶里带 fetch / chrome 依赖，
// 本文件要在 node 环境的纯函数用例里跑（同 utils/config.ts、features/siteSupport/domain/siteHosts.ts 的取舍）。
import { createDefaultRouteSettings } from '../../../../../features/routeManagement/defaultRoutes';
import { judgeLineLatency, type LineLatencyLevel } from '../../../../../shared/lineLatency';

export { SITE_LINE_TYPES, type SiteLineType } from '../../../../../shared/siteLines';

/** GitHub 加速代理服务 */
export type GithubProxyService =
  | 'ghproxy'
  | 'mirror'
  | 'api99988866'
  | 'jsdelivr'
  | 'custom';

export type RouteAlternative = {
  url: string;
  enabled: boolean;
  /** 是否需要扩展适配该线路；undefined 视为已适配（自动判定），显式 false 为用户覆盖 */
  adapted?: boolean;
  description: string;
  addedAt: number;
};

export type ServiceRoutesConfig = {
  primary: string;
  /** 主线路适配开关；undefined 视为已适配 */
  primaryAdapted?: boolean;
  preferredUrl?: string;
  alternatives: RouteAlternative[];
  updatedAt?: number;
};

export type RoutesConfig = Record<SiteLineType, ServiceRoutesConfig>;

/** 线路展示行（主线路 + 备用） */
export type RouteListItem = {
  url: string;
  siteType: SiteLineType;
  enabled: boolean;
  /** 已归一的适配状态（缺省=true） */
  adapted: boolean;
  description: string;
  isPrimary: boolean;
  addedAt: number;
};

export type NetworkTestSettingsFormState = {
  githubEnabled: boolean;
  proxyService: GithubProxyService;
  customProxyUrl: string;
  routes: RoutesConfig;
};

export const GITHUB_PROXY_OPTIONS: { value: GithubProxyService; label: string }[] = [
  { value: 'ghproxy', label: 'ghproxy.com（推荐）' },
  { value: 'mirror', label: 'mirror.ghproxy.com' },
  { value: 'api99988866', label: 'gh.api.99988866.xyz' },
  { value: 'jsdelivr', label: 'jsDelivr CDN' },
  { value: 'custom', label: '自定义代理' },
];

export const PROXY_URL_MAP: Record<Exclude<GithubProxyService, 'custom'>, string> = {
  ghproxy: 'https://ghproxy.com/',
  mirror: 'https://mirror.ghproxy.com/',
  api99988866: 'https://gh.api.99988866.xyz/',
  jsdelivr: 'https://cdn.jsdelivr.net/gh/',
};

/**
 * 出厂默认线路的唯一出口：主线路与备用线路**一个域名都不在这里写**，
 * 全部从 `shared/siteLines.ts` 的 `SITE_LINE_TYPE_META` 派生（经 `createDefaultRouteSettings`）。
 *
 * 这里原先是两份手抄表：`DEFAULT_ROUTES`（三条 JavDB 备用线路，说明写「备用线路1/2/3」）与
 * `RESET_DEFAULT_ROUTES`（两份抄本的条数与说明文字都不一样：恢复默认只给两条、首条叫「备用线路」），
 * 而 JavBus 的三条防屏蔽地址只在出厂默认那份里——于是「恢复默认」会把它们清掉。
 * 现在两者同源于一张站点表，缺项兜底与恢复默认给出的是同一份出厂值。
 *
 * `addedAt` 属于运行时字段而不是出厂事实：读默认值给 0，恢复默认给当前时间。
 */
function derivedDefaultRoutes(now: number): RoutesConfig {
  return createDefaultRouteSettings(now) as RoutesConfig;
}

/** 出厂默认线路（本页与用例共用的基线；要改默认值请改站点表 `shared/siteLines.ts`） */
export const DEFAULT_ROUTES: RoutesConfig = derivedDefaultRoutes(0);

export const DEFAULT_NETWORK_TEST_FORM: NetworkTestSettingsFormState = {
  githubEnabled: true,
  proxyService: 'ghproxy',
  customProxyUrl: '',
  routes: structuredClone
    ? structuredClone(DEFAULT_ROUTES)
    : (JSON.parse(JSON.stringify(DEFAULT_ROUTES)) as RoutesConfig),
};

function cloneRoutes(routes: RoutesConfig): RoutesConfig {
  return JSON.parse(JSON.stringify(routes)) as RoutesConfig;
}

function normalizeAlternative(raw: any): RouteAlternative {
  return {
    url: String(raw?.url || ''),
    enabled: raw?.enabled !== false,
    ...(typeof raw?.adapted === 'boolean' ? { adapted: raw.adapted } : {}),
    description: String(raw?.description || ''),
    addedAt: typeof raw?.addedAt === 'number' ? raw.addedAt : 0,
  };
}

function normalizeServiceRoutes(
  raw: any,
  fallback: ServiceRoutesConfig,
): ServiceRoutesConfig {
  const primary = String(raw?.primary || fallback.primary);
  const alternatives = Array.isArray(raw?.alternatives)
    ? raw.alternatives.map(normalizeAlternative).filter((r: RouteAlternative) => !!r.url)
    : fallback.alternatives.map((r) => ({ ...r }));
  const preferredUrl =
    typeof raw?.preferredUrl === 'string' && raw.preferredUrl
      ? raw.preferredUrl
      : undefined;
  return {
    primary,
    ...(typeof raw?.primaryAdapted === 'boolean' ? { primaryAdapted: raw.primaryAdapted } : {}),
    ...(preferredUrl ? { preferredUrl } : {}),
    alternatives,
    ...(Number.isSafeInteger(raw?.updatedAt) && raw.updatedAt > 0 ? { updatedAt: raw.updatedAt } : {}),
  };
}

export function stampEditedJavdbRoutes(previous: RoutesConfig, next: RoutesConfig, now = Date.now()): RoutesConfig {
  return { ...next, javdb: stampJavdbRouteEdit(previous.javdb, next.javdb, now) };
}

/**
 * 解析代理基址（对齐遗留 getProxyUrl）
 */
export function getProxyBaseUrl(
  service: GithubProxyService | string,
  customUrl: string,
): string {
  if (service === 'custom') {
    return customUrl || PROXY_URL_MAP.ghproxy;
  }
  return (
    PROXY_URL_MAP[service as Exclude<GithubProxyService, 'custom'>] || PROXY_URL_MAP.ghproxy
  );
}

/**
 * 从 ExtensionSettings 映射表单
 */
export function mapSettingsToNetworkTestForm(
  settings: Partial<ExtensionSettings> | null | undefined,
): NetworkTestSettingsFormState {
  const github = (settings as any)?.networkAcceleration?.github;
  const routesRaw = (settings as any)?.routes;
  return {
    githubEnabled: github?.enabled !== false,
    proxyService: (github?.proxyService as GithubProxyService) || 'ghproxy',
    customProxyUrl: String(github?.customProxyUrl || ''),
    routes: {
      javdb: normalizeServiceRoutes(routesRaw?.javdb, DEFAULT_ROUTES.javdb),
      javbus: normalizeServiceRoutes(routesRaw?.javbus, DEFAULT_ROUTES.javbus),
      missav: normalizeServiceRoutes(routesRaw?.missav, DEFAULT_ROUTES.missav),
      avmoo: normalizeServiceRoutes(routesRaw?.avmoo, DEFAULT_ROUTES.avmoo),
      javlibrary: normalizeServiceRoutes(routesRaw?.javlibrary, DEFAULT_ROUTES.javlibrary),
    },
  };
}

/**
 * 将表单合并回 ExtensionSettings
 */
export function applyNetworkTestFormToSettings(
  current: ExtensionSettings,
  form: NetworkTestSettingsFormState,
): ExtensionSettings {
  return {
    ...current,
    networkAcceleration: {
      ...((current as any).networkAcceleration || {}),
      github: {
        enabled: form.githubEnabled,
        proxyService: form.proxyService,
        customProxyUrl: form.customProxyUrl,
      },
    },
    routes: (mergeJavdbRoutesForPull(current, { routes: cloneRoutes(form.routes) }) as { routes: RoutesConfig }).routes,
  };
}

/**
 * 合并主线路与备用线路，首选排前；行内带站点类型与归一后的适配状态
 */
export function buildRouteListItems(
  serviceRoutes: ServiceRoutesConfig,
  siteType: SiteLineType = 'javdb',
): RouteListItem[] {
  const preferred = serviceRoutes.preferredUrl || serviceRoutes.primary;
  const items: RouteListItem[] = [
    {
      url: serviceRoutes.primary,
      siteType,
      enabled: true,
      adapted: serviceRoutes.primaryAdapted !== false,
      description: '主线路',
      isPrimary: true,
      addedAt: 0,
    },
    ...serviceRoutes.alternatives.map((r) => ({
      url: r.url,
      siteType,
      enabled: r.enabled,
      adapted: r.adapted !== false,
      description: r.description,
      isPrimary: false,
      addedAt: r.addedAt,
    })),
  ];
  return items.sort((a, b) => {
    const aPref = a.url === preferred;
    const bPref = b.url === preferred;
    if (aPref && !bPref) return -1;
    if (!aPref && bPref) return 1;
    return 0;
  });
}

export function getPreferredUrl(serviceRoutes: ServiceRoutesConfig): string {
  return serviceRoutes.preferredUrl || serviceRoutes.primary;
}

export type AddRouteResult =
  | { ok: true; routes: RoutesConfig }
  | { ok: false; error: string };

/**
 * 添加指定站点类型的备用线路
 */
export function addRoute(
  routes: RoutesConfig,
  siteType: SiteLineType,
  urlRaw: string,
  description: string,
): AddRouteResult {
  const url = urlRaw.trim();
  if (!url) {
    return { ok: false, error: '请输入线路 URL' };
  }
  try {
    // eslint-disable-next-line no-new
    new URL(url);
  } catch {
    return { ok: false, error: 'URL 格式不正确' };
  }

  const next = cloneRoutes(routes);
  const block = next[siteType];
  if (url === block.primary) {
    return { ok: false, error: '该线路已存在（主线路）' };
  }
  if (block.alternatives.some((r) => r.url === url)) {
    return { ok: false, error: '该线路已存在' };
  }

  block.alternatives.push({
    url,
    enabled: true,
    description: description.trim(),
    addedAt: Date.now(),
  });
  return { ok: true, routes: next };
}

/**
 * 切换备用线路启用状态
 */
export function toggleRoute(
  routes: RoutesConfig,
  siteType: SiteLineType,
  url: string,
  enabled: boolean,
): RoutesConfig | null {
  const next = cloneRoutes(routes);
  const route = next[siteType].alternatives.find((r) => r.url === url);
  if (!route) return null;
  route.enabled = enabled;
  return next;
}

/**
 * 设置线路是否需要适配（主线路写 primaryAdapted，备用线路写 adapted）
 */
export function setRouteAdapted(
  routes: RoutesConfig,
  siteType: SiteLineType,
  url: string,
  adapted: boolean,
): RoutesConfig | null {
  const next = cloneRoutes(routes);
  const block = next[siteType];
  if (url === block.primary) {
    block.primaryAdapted = adapted;
    return next;
  }
  const route = block.alternatives.find((r) => r.url === url);
  if (!route) return null;
  route.adapted = adapted;
  return next;
}

/**
 * 设为首选线路
 */
export function setPreferredRoute(routes: RoutesConfig, siteType: SiteLineType, url: string): RoutesConfig {
  const next = cloneRoutes(routes);
  next[siteType].preferredUrl = url;
  return next;
}

/**
 * 删除备用线路
 */
export function deleteRoute(routes: RoutesConfig, siteType: SiteLineType, url: string): RoutesConfig | null {
  const next = cloneRoutes(routes);
  const index = next[siteType].alternatives.findIndex((r) => r.url === url);
  if (index < 0) return null;
  next[siteType].alternatives.splice(index, 1);
  return next;
}

/**
 * 恢复全部站点类型的默认线路
 */
export function resetDefaultRoutes(): RoutesConfig {
  // 与出厂默认同源：恢复出来的就是站点表登记的那几条，addedAt 记为当前时间
  return cloneRoutes(derivedDefaultRoutes(Date.now()));
}

/**
 * 仅恢复指定站点类型的默认线路，其他站点段保持不变
 */
export function resetServiceRoutesToDefault(routes: RoutesConfig, siteType: SiteLineType): RoutesConfig {
  const next = cloneRoutes(routes);
  next[siteType] = cloneRoutes(derivedDefaultRoutes(Date.now()))[siteType];
  return next;
}

/**
 * 延迟徽章等级：唯一口径在 shared/lineLatency.judgeLineLatency
 * （≤450 ok / 450~1000 slow 仍算可用 / >1000 或探测失败 down 不可用）
 */
export type LatencyLevel = LineLatencyLevel;

export function getLatencyLevel(latency: number): LatencyLevel {
  return judgeLineLatency({ latencyMs: latency }).level;
}

export function formatLatencyLabel(latency: number): string {
  // <0 为历史缓存失败哨兵：统一显示「不可用」（红色），不再显示无语义的「失败」
  if (latency < 0) return '不可用';
  return `耗时 ${latency}ms`;
}

export function getPriorityText(priority: 'high' | 'medium' | 'low'): string {
  const map = { high: '高', medium: '中', low: '低' };
  return map[priority];
}

/**
 * 格式化上次测试时间（相对）
 */
export function formatLastTestTime(isoTime: string | null | undefined): string {
  if (!isoTime) return '从未';
  try {
    const testDate = new Date(isoTime);
    if (Number.isNaN(testDate.getTime())) return '从未';
    const now = new Date();
    const diffMs = now.getTime() - testDate.getTime();
    const diffMinutes = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMinutes < 1) return '刚刚';
    if (diffMinutes < 60) return `${diffMinutes}分钟前`;
    if (diffHours < 24) return `${diffHours}小时前`;
    if (diffDays < 7) return `${diffDays}天前`;

    const year = testDate.getFullYear();
    const month = String(testDate.getMonth() + 1).padStart(2, '0');
    const day = String(testDate.getDate()).padStart(2, '0');
    const hours = String(testDate.getHours()).padStart(2, '0');
    const minutes = String(testDate.getMinutes()).padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}`;
  } catch {
    return '从未';
  }
}

export function validateNetworkTestForm(form: NetworkTestSettingsFormState): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (form.proxyService === 'custom' && form.githubEnabled) {
    const url = form.customProxyUrl.trim();
    if (!url) {
      errors.push('自定义代理地址不能为空');
    } else {
      try {
        // eslint-disable-next-line no-new
        new URL(url);
      } catch {
        errors.push('自定义代理地址格式不正确');
      }
    }
  }
  return { isValid: errors.length === 0, errors };
}
