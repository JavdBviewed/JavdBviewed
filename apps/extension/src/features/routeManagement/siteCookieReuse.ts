/**
 * @file siteCookieReuse.ts
 * @description feat/site-cookie-sync：javbus/missav 镜像站会话复用（把已存会话按目标域重写注入）
 *
 * javdb 由 crosslineCookieBridge 覆盖（本模块零改动不动它）；此处按同一保护原则做泛化轻量版：
 * - 事件驱动：cookies.onChanged 命中站点可复用会话键 → 复制到同站点类型其它启用域；
 * - 线路变更：storage.onChanged(settings) / 启动 → reconcile 补齐；
 * - 独立会话保护：目标域同名键已存在（无论同值异值）一律不覆写；
 * - CF/CSRF 绑定键（cf_clearance / XSRF-TOKEN / acw_tc / __cf_bm）永不跨域复制——
 *   Cloudflare 挑战票据绑 IP/UA/域，跨注册域必无效，复制只会干扰目标域的新挑战；
 *   失败自然回退到重新登录路径（已知限制，交付文档如实说明）。
 * - 域重写为纯函数（https/wss/http 边界），见 rewriteCookieForTargetOrigin。
 */
import {
  SITE_SESSION_SPECS,
  cookieNameMatchesSpec,
  hostMatchesSiteFamily,
  type SiteSessionType,
} from '../cloudSync/siteSessionVault';
import { originOf } from '../../shared/siteLines';

const REUSE_ENABLED_KEY = 'siteCookieReuseEnabled';

/** 本模块负责复用桥的站点类型（javdb 归 crosslineCookieBridge） */
export const SITE_COOKIE_REUSE_TYPES = ['javbus', 'missav'] as const;
export type SiteCookieReuseType = (typeof SITE_COOKIE_REUSE_TYPES)[number];

/** 跨域禁复制键：CF 挑战/传输绑定与 CSRF 瞬态令牌 */
export const NEVER_REUSE_COOKIE_NAMES = ['cf_clearance', 'XSRF-TOKEN', 'acw_tc', '__cf_bm'] as const;

export interface CookieSetSpec {
  url: string;
  domain: string;
  name: string;
  value: string;
  path: '/';
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
  expirationDate?: number;
}

type ReusableCookieLike = {
  name: string;
  value: string;
  domain: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  sameSite?: string;
  storeId?: string;
  partitionKey?: unknown;
};

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

/**
 * 解析注入目标：https/http 直通，wss 映射 https（cookie jar 无 wss 域）；其余非法返回 null。
 */
function parseTargetOrigin(target: string): { origin: string; host: string; secure: boolean } | null {
  const t = String(target || '').trim();
  if (!t) return null;
  let parsed: URL;
  try {
    parsed = new URL(t);
  } catch {
    return null;
  }
  let scheme: 'https' | 'http';
  let secure: boolean;
  if (parsed.protocol === 'https:') { scheme = 'https'; secure = true; }
  else if (parsed.protocol === 'http:') { scheme = 'http'; secure = false; }
  else if (parsed.protocol === 'wss:') { scheme = 'https'; secure = true; }
  else return null;
  const host = parsed.hostname.toLowerCase();
  if (!host) return null;
  return { origin: `${scheme}://${parsed.host}`, host, secure };
}

/**
 * 把一枚 cookie 重写注入到目标 origin：domain 替换、path 归 '/'、secure 按目标协议调整。
 * wss:// 目标映射为 https://（cookie jar 无 wss 域）；非 http(s)/wss 与非法目标返回 null。
 */
export function rewriteCookieForTargetOrigin(cookie: ReusableCookieLike, target: string): CookieSetSpec | null {
  const parsed = parseTargetOrigin(target);
  if (!parsed) return null;
  const spec: CookieSetSpec = {
    url: `${parsed.origin}/`,
    domain: parsed.host,
    name: cookie.name,
    value: cookie.value,
    path: '/',
    secure: parsed.secure,
    httpOnly: Boolean(cookie.httpOnly),
  };
  if (cookie.sameSite) spec.sameSite = cookie.sameSite;
  if (cookie.session === false && typeof cookie.expirationDate === 'number') spec.expirationDate = cookie.expirationDate;
  return spec;
}

export interface InjectCookiesOutcome {
  injected: string[];
  skipped: string[];
  failed: string[];
}

/**
 * 会话注入统一收口（域 + cookie 集参数化，lead 范围扩展 1）：
 * 线路轮转 / popup 探测换域 / 增强功能跨域消费方（视频预览、磁力源、密码助手等）都调用此函数，
 * 不再各自触碰 chrome.cookies.set。
 * - overwrite=false（默认）：目标域已有同名键一律跳过（独立会话保护，与桥语义一致）；
 * - 仅按目标协议重写 secure/path/domain，不在此层做键名裁剪——调用方先用
 *   isReusableSessionCookie / spec.neverRestore 过滤（cf_clearance 等绑定键不得传入）。
 */
export async function injectCookiesForTargetOrigin(
  target: string,
  cookies: readonly ReusableCookieLike[],
  opts: { overwrite?: boolean } = {},
): Promise<InjectCookiesOutcome> {
  const out: InjectCookiesOutcome = { injected: [], skipped: [], failed: [] };
  if (!cookies?.length) return out;
  const origin = parseTargetOrigin(target);
  if (!origin) {
    for (const c of cookies) out.failed.push(c.name);
    return out;
  }
  const existing = await getCookies({ url: `${origin.origin}/` });
  for (const c of cookies) {
    if (!opts.overwrite && existing.some((e) => e.name === c.name)) {
      out.skipped.push(c.name);
      continue;
    }
    const spec = rewriteCookieForTargetOrigin(c, target);
    if (!spec) { out.failed.push(c.name); continue; }
    const ok = await setCookie(spec, c.storeId);
    if (ok) {
      out.injected.push(c.name);
      existing.push({ name: c.name, value: c.value, domain: spec.domain, path: spec.path });
    } else out.failed.push(c.name);
  }
  return out;
}

/** 会话键可复用判定：站点键集合（白名单 ∪ 模式）− CF/CSRF 绑定键，且值/路径/分区/有效期可用 */
export function isReusableSessionCookie(siteType: SiteSessionType, cookie: ReusableCookieLike): boolean {
  const spec = SITE_SESSION_SPECS[siteType];
  if (!cookie?.name || !cookie.value) return false;
  if ((NEVER_REUSE_COOKIE_NAMES as readonly string[]).includes(cookie.name)) return false;
  if (!cookieNameMatchesSpec(cookie.name, spec)) return false;
  if (cookie.path !== '/') return false;
  if (cookie.partitionKey) return false;
  if (!cookie.session && cookie.expirationDate && cookie.expirationDate <= Date.now() / 1000) return false;
  return true;
}

function hostOfUrl(url: unknown): string | null {
  const origin = originOf(url);
  if (!origin) return null;
  return origin.replace(/^https?:\/\//, '').toLowerCase() || null;
}

/**
 * 复用目标域集合 = 启用且已适配的配置线路 hosts ∪ 内置域（显式禁用/未适配的线路剔除）。
 * 与 resolveSiteLine 同口径：用户配置实体优先于内置基线。
 */
export function siteReuseHosts(siteType: SiteCookieReuseType, routes: unknown): string[] {
  const spec = SITE_SESSION_SPECS[siteType];
  const block = routes && typeof routes === 'object'
    ? (routes as Record<string, unknown>)[siteType] as Record<string, unknown> | undefined
    : undefined;
  const out = new Set<string>();
  const disabled = new Set<string>();
  const primaryHost = hostOfUrl(block?.primary);
  if (block && block.primaryAdapted === false && primaryHost) disabled.add(primaryHost);
  if (primaryHost) out.add(primaryHost);
  const preferredHost = hostOfUrl(block?.preferredUrl);
  if (preferredHost) out.add(preferredHost);
  if (Array.isArray(block?.alternatives)) {
    for (const raw of block!.alternatives as Array<Record<string, unknown>>) {
      const h = hostOfUrl(raw?.url);
      if (!h) continue;
      if (raw.enabled === false || raw.adapted === false) disabled.add(h);
      else out.add(h);
    }
  }
  for (const h of spec.builtinHosts) if (!disabled.has(h)) out.add(h);
  return [...out];
}

// ---------------------------------------------------------------------------
// chrome 访问薄封装
// ---------------------------------------------------------------------------

function readEnabled(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(REUSE_ENABLED_KEY, (res) => {
        resolve(chrome.runtime.lastError ? true : (res as Record<string, unknown> | undefined)?.[REUSE_ENABLED_KEY] !== false);
      });
    } catch {
      resolve(false);
    }
  });
}

function readRoutes(): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get('settings', (res) => {
        resolve(chrome.runtime.lastError ? undefined : (res as { settings?: { routes?: unknown } } | undefined)?.settings?.routes);
      });
    } catch {
      resolve(undefined);
    }
  });
}

function getCookies(query: { url?: string; name?: string }): Promise<ReusableCookieLike[]> {
  return new Promise((resolve) => {
    try {
      chrome.cookies.getAll(query, (res) => {
        resolve(chrome.runtime.lastError ? [] : (res as ReusableCookieLike[] || []));
      });
    } catch {
      resolve([]);
    }
  });
}

function setCookie(spec: CookieSetSpec, storeId?: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.cookies.set({ ...spec, ...(storeId ? { storeId } : {}) } as chrome.cookies.SetDetails, (result) => {
        resolve(Boolean(result) && !chrome.runtime.lastError);
      });
    } catch {
      resolve(false);
    }
  });
}

/** 域→origin 方案：配置线路里该 host 的协议优先，内置域默认 https */
function originForHost(host: string, routes: unknown, siteType: SiteCookieReuseType): string {
  const block = routes && typeof routes === 'object'
    ? (routes as Record<string, unknown>)[siteType] as Record<string, unknown> | undefined
    : undefined;
  const urls: unknown[] = [block?.preferredUrl, block?.primary];
  if (Array.isArray(block?.alternatives)) {
    for (const raw of block!.alternatives as Array<Record<string, unknown>>) urls.push(raw?.url);
  }
  for (const u of urls) {
    if (hostOfUrl(u) === host) {
      const o = originOf(u);
      if (o) return o;
    }
  }
  return `https://${host}`;
}

// ---------------------------------------------------------------------------
// 复用桥
// ---------------------------------------------------------------------------

/**
 * 把源域已存的可复用会话集注入到同站点类型其它启用域：
 * 目标同名键存在（同值或独立会话）一律跳过；CF/CSRF 绑定键不进入复制集。
 */
export async function bridgeSiteSessionCookie(siteType: SiteCookieReuseType, source: ReusableCookieLike): Promise<void> {
  if (!(await readEnabled())) return;
  const routes = await readRoutes();
  const hosts = siteReuseHosts(siteType, routes);
  if (hosts.length < 2) return;
  const srcHost = String(source?.domain || '').replace(/^\./, '').toLowerCase();
  if (!srcHost || !hostMatchesSiteFamily(source.domain, hosts)) return;
  if (!isReusableSessionCookie(siteType, source)) return;
  const srcCookies = (await getCookies({ url: `${originForHost(srcHost, routes, siteType)}/` }))
    .filter((c) => isReusableSessionCookie(siteType, c));
  if (srcCookies.length === 0) return;
  for (const target of hosts) {
    if (target === srcHost || srcHost.endsWith(`.${target}`)) continue; // 同域/父域天然共享
    const targetOrigin = originForHost(target, routes, siteType);
    const res = await injectCookiesForTargetOrigin(targetOrigin, srcCookies); // 同名键默认跳过=独立会话保护
    for (const name of res.injected) {
      console.info(`[siteCookieReuse] ${siteType} 会话已复用`, { source: srcHost, target, name });
    }
  }
}

/** 启动/线路变更补齐：家族内每个源会话向缺键的启用镜像域复制一遍（幂等）。 */
export async function reconcileSiteSessions(): Promise<void> {
  if (!(await readEnabled())) return;
  const routes = await readRoutes();
  const all = await getCookies({});
  for (const siteType of SITE_COOKIE_REUSE_TYPES) {
    const hosts = siteReuseHosts(siteType, routes);
    if (hosts.length < 2) continue;
    const seen = new Set<string>();
    for (const c of all) {
      if (!isReusableSessionCookie(siteType, c)) continue;
      if (!hostMatchesSiteFamily(c.domain, hosts)) continue;
      const key = `${siteType}:${c.domain}:${c.name}:${c.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await bridgeSiteSessionCookie(siteType, c);
    }
  }
}

let cookieListener: ((change: unknown) => void) | null = null;
let storageListener: ((changes: Record<string, unknown>, area: string) => void) | null = null;
let pending: Promise<void> = Promise.resolve();

function reportError(err: unknown): void {
  console.warn('[siteCookieReuse] 会话复用未完成:', (err as Error)?.message || 'unknown');
}

/**
 * 注册镜像复用桥（幂等）：cookie 事件驱动复制 + settings(routes) 变更 reconcile + 启动补齐。
 * 与 javdb crosslineCookieBridge 并列，各管各的站点类型（javdb 域不进入本模块判定）。
 */
export function initSiteCookieReuseBridge(): void {
  if (typeof chrome === 'undefined' || !chrome.cookies?.onChanged || !chrome.storage?.onChanged) return;
  if (cookieListener) {
    try { chrome.cookies.onChanged.removeListener(cookieListener); } catch {}
    cookieListener = null;
  }
  if (storageListener) {
    try { chrome.storage.onChanged.removeListener(storageListener); } catch {}
    storageListener = null;
  }
  cookieListener = (change: unknown) => {
    const c = change as { removed?: boolean; cookie?: ReusableCookieLike } | undefined;
    if (!c || c.removed || !c.cookie) return;
    void (async () => {
      const routes = await readRoutes();
      for (const siteType of SITE_COOKIE_REUSE_TYPES) {
        if (!isReusableSessionCookie(siteType, c.cookie!)) continue;
        if (!hostMatchesSiteFamily(c.cookie!.domain, siteReuseHosts(siteType, routes))) continue;
        pending = pending.then(() => bridgeSiteSessionCookie(siteType, c.cookie!)).catch(reportError);
        return;
      }
    })().catch(reportError);
  };
  chrome.cookies.onChanged.addListener(cookieListener);
  storageListener = (changes, area) => {
    if (area !== 'local') return;
    if (changes.settings || changes[REUSE_ENABLED_KEY]) {
      pending = pending.then(reconcileSiteSessions).catch(reportError);
    }
  };
  chrome.storage.onChanged.addListener(storageListener);
  pending = pending.then(reconcileSiteSessions).catch(reportError);
}
