/**
 * @file siteSessionVault.ts
 * @description feat/site-cookie-sync：三站（javdb/javbus/missav）会话 cookie 云端 vault 同步
 *
 * 泛化自 javdbSessionVault（10-19 线 2 C1 口径，javdb 上行文件零改动）：
 * - 上行：按站点 spec 采集「所需键」子集（白名单名 ∪ Discuz 后缀模式，域∈家族），
 *   PBKDF2-HMAC-SHA512/210000/32B key/16B salt（站点各异）派生 AES-256-GCM 密钥，
 *   ct=base64(nonce||ct||tag)，payload={cookies:{name:value}, obtainedAt}，
 *   vault item id/kind 各自 '<site>-session'（cloud 侧 vault 通道泛型，零改动）。
 * - 下行恢复：本地核心会话缺失时，解密云端 item 并按当前活动镜像域注入 chrome.cookies.set；
 *   cf_clearance 等 CF 绑定键永不注入（绑 IP/UA 跨机无效，注入反而干扰站点新挑战，
 *   自然回退重新登录路径——如实限制，见交付文档）。
 * - 触发口径与 javdb 一致：cloudScan 开启 + 已存云密码；watcher 命中 → scheduleEnqueue
 *   随既有同步推；手动同步成功随推 + 逐站恢复。永不自动删除 vault 项。
 *
 * 日志纪律（凭据零回显）：只记布尔/计数/原因码/域名；cookie 值与密码永不出现在日志。
 */
import type { VaultItem } from '@javdb/sync-protocol';
import { PROTOCOL_VERSION, SyncHttpError, type ApiClient, type AuthenticatedRequestOptions } from '@javdb/sync-client';
import {
  hostMatchesDomainFamily,
  originOf,
  registrableDomainOf,
  siteHostFamilyRules,
  SITE_LINE_TYPE_META,
  type SiteHostFamilyRule,
  type SiteLineType,
} from '../../shared/siteLines';
import { loadCloudSettings } from './cloudSettingsStorage';
import { createExtensionCloudClient } from './createExtensionCloudClient';
import { recordLogCenter } from '../../platform/logging/logCenter';
import { scheduleEnqueue } from './enqueueLocalChange';
import { loadCloudSession } from './chromeTokenStore';
import { recoverCloudAuthSession } from './cloudAuthRecovery';
import { isCurrentCloudVaultIdentity, type CloudVaultIdentity } from './cloudSessionIdentity';
import { siteSessionKind, siteSessionSalt } from '../../shared/protocols/siteSessionContract';
import {
  isSessionIrrelevantCookieName,
  isSiteSessionCookieName,
  isSiteSessionPolicyUsable,
  MISSAV_CORE_SESSION_COOKIE_NAMES,
  MISSAV_SESSION_COOKIE_NAMES,
  listedSessionCookieSites,
  siteSessionCookiePolicy,
  type SiteSessionCookiePolicy,
} from '../../shared/protocols/siteSessionCookies';
import {
  JAVDB_MIRROR_HOSTS,
  JAVDB_SESSION_COOKIE_WHITELIST,
  JAVDB_SESSION_SALT,
  JAVDB_SESSION_VAULT_ITEM_ID,
  JAVDB_SESSION_VAULT_KIND,
  readCloudScanConfig,
} from './javdbSessionVault';

/**
 * 会话同步站点：即线路表站点（`SITE_LINE_TYPES` 三站），不另抄一份名单。
 * 线路表加一站时这里是 Record 穷举（`SITE_SESSION_SPECS`），漏登记会话规格当场 type 红。
 */
export type SiteSessionType = SiteLineType;
/** 会话上行的站点：登记的站点都算，只有 JavDB 例外（它由 javdbSessionVault 既有路径负责）。 */
export type SiteSessionPushType = Exclude<SiteSessionType, 'javdb'>;

/**
 * 参与会话同步的站点名单：既有规格表里的站点，加上 cookie 清单里新登记的站点。
 * 新接一个站点只要在其中一处登记，这里的遍历自动带上它，不用改本文件。
 */
export function sessionSyncSiteIds(): string[] {
  const ids = new Set<string>(Object.keys(SITE_SESSION_SPECS));
  for (const siteId of listedSessionCookieSites()) ids.add(siteId);
  return Array.from(ids);
}

/** 会话上传用的站点：登记的站点都算，只有 JavDB 例外（它由自己的既有路径负责）。 */
export function sessionPushSiteIds(): string[] {
  return sessionSyncSiteIds().filter(siteId => siteId !== 'javdb');
}

/** 由站点名派生 vault 项类别与盐（契约见 shared/protocols/siteSessionContract） */
const kindOf = (siteId: SiteSessionType): string => siteSessionKind(siteId);
const saltOf = (siteId: SiteSessionType): string => siteSessionSalt(siteId);

/** C1 锁值（与 javdbSessionVault 逐字节同参数，仅 salt 参数化） */
export const SITE_SESSION_PBKDF2_ITERATIONS = 210000;
export const SITE_SESSION_KEY_LENGTH_BYTES = 32;

export interface SiteSessionSpec {
  siteType: SiteSessionType;
  itemId: string;
  kind: string;
  salt: string;
  /** 上行精确键名白名单（只采所需键，不全量搬 cookie） */
  cookieNames: readonly string[];
  /** 上行键名模式（Discuz 随机前缀登录键；考证 p2-javbus-recon.md:96-98,109，键名待实勘核实） */
  cookiePatterns: readonly RegExp[];
  /** 本地「已有会话」判定核心键：任一在家族域存在则下行恢复跳过（本机新于云端，不覆写） */
  coreCookieNames: readonly string[];
  /** 本地「已有会话」判定核心键模式（随机前缀登录键，如 JavBus 的 Discuz `_auth`） */
  coreCookiePatterns?: readonly RegExp[];
  /** 下行永不注入键：CF 挑战/传输绑定类跨机器无效率 100%，注入只会干扰新挑战 */
  neverRestoreNames: readonly string[];
  /** 域家族基线（builtin ∪ 用户配置线路 host 由 readSiteFamilyHosts 合并） */
  builtinHosts: readonly string[];
  /**
   * 这一站的域族形状规则（镜像换号靠它，不靠往 `builtinHosts` 里追加域名）。
   * 来源是站点注册表 `SITE_LINE_TYPE_META[site].hostFamilyRules`；空表 = 这一站没有可信形状，
   * 只按域名清单判定（宁缺勿编，理由逐站写在那张表的注释里）。
   */
  hostFamilyRules: readonly SiteHostFamilyRule[];
  /** 无线路配置时的活动 origin 兜底 */
  defaultOrigin: string;
}

/** 线路 URL → 主机名（解析不出来给空串）；只在站点表的出厂默认线路上用 */
function routeUrlHost(url: string): string {
  const origin = originOf(url);
  return origin ? origin.replace(/^https?:\/\//, '') : '';
}

/**
 * JavBus 的会话注入域：站点表的内置域名 ∪ 出厂默认备用线路的可注册域（裸域 + `www.` 两种写法）。
 * 域名一个都不在这里抄——三条防屏蔽地址是 `SITE_LINE_TYPE_META.javbus.defaultAlternatives`
 * 那份出厂事实，换镜像只改站点表一处（12-04 实测：派生结果与原手抄的 8 项逐位一致，注入面不变）。
 * 只取可注册域而不是线路里写的 `www.xxx`：老用户 cookie 可能落在裸域上，两种写法都要认。
 */
const JAVBUS_SESSION_HOSTS: readonly string[] = SITE_LINE_TYPE_META.javbus.builtinHosts.concat(
  SITE_LINE_TYPE_META.javbus.defaultAlternatives.flatMap((line) => {
    const registrable = registrableDomainOf(routeUrlHost(line.url));
    return registrable ? [registrable, `www.${registrable}`] : [];
  }),
);

export const SITE_SESSION_SPECS: Record<SiteSessionType, SiteSessionSpec> = {
  javdb: {
    siteType: 'javdb',
    itemId: kindOf('javdb'),
    kind: kindOf('javdb'),
    salt: saltOf('javdb'),
    cookieNames: JAVDB_SESSION_COOKIE_WHITELIST,
    cookiePatterns: [],
    coreCookieNames: ['_jdb_session'],
    neverRestoreNames: ['cf_clearance'],
    // 直接引用同一份域名表（不复制）：JavDB 的家族只在站点注册表里登记一次，
    // 与 JavDB 既有上行路径 javdbSessionVault.JAVDB_MIRROR_HOSTS 同引用（用例钉住）。
    builtinHosts: JAVDB_MIRROR_HOSTS,
    hostFamilyRules: siteHostFamilyRules('javdb'),
    // 无线路配置时的兜底 origin 也取站点表的出厂默认主线路，不再另写一份
    defaultOrigin: SITE_LINE_TYPE_META.javdb.defaultPrimary,
  },
  javbus: {
    siteType: 'javbus',
    itemId: kindOf('javbus'),
    kind: kindOf('javbus'),
    salt: saltOf('javbus'),
    cookieNames: ['PHPSESSID', 'age'],
    // Discuz 登录键 = 随机前缀 + sid/auth/saltok（前缀实例各异，后缀模式匹配；待实勘核实）
    cookiePatterns: [/_(?:sid|auth|saltok)$/],
    coreCookieNames: ['PHPSESSID'],
    // Discuz 登录会话真正的凭证是随机前缀的 `*_auth`；只有 PHPSESSID 的访客态不算登录
    coreCookiePatterns: [/_auth$/],
    neverRestoreNames: ['cf_clearance'],
    builtinHosts: JAVBUS_SESSION_HOSTS,
    hostFamilyRules: siteHostFamilyRules('javbus'),
    defaultOrigin: SITE_LINE_TYPE_META.javbus.defaultPrimary,
  },
  missav: {
    siteType: 'missav',
    itemId: kindOf('missav'),
    kind: kindOf('missav'),
    salt: saltOf('missav'),
    // Laravel 会话 + CSRF + CF 传输令牌；保留 PHPSESSID 兼容旧部署。
    // MissAV 正常登录使用 laravel_session，不能只按 PHP 默认键判断登录态。
    cookieNames: MISSAV_SESSION_COOKIE_NAMES,
    cookiePatterns: [],
    coreCookieNames: MISSAV_CORE_SESSION_COOKIE_NAMES,
    neverRestoreNames: ['cf_clearance'],
    // 注入域表派生自 SITE_LINE_TYPE_META.missav.builtinHosts（2026-11-20 定案：唯一域名表，禁止在此另写字面量族）；
    // 三分法（官方族/仿冒 farm/存疑掉线）判定注释见 shared/siteLines.ts missav 块。
    builtinHosts: SITE_LINE_TYPE_META.missav.builtinHosts,
    hostFamilyRules: siteHostFamilyRules('missav'),
    defaultOrigin: SITE_LINE_TYPE_META.missav.defaultPrimary,
  },
  avmoo: {
    siteType: 'avmoo',
    itemId: kindOf('avmoo'),
    kind: kindOf('avmoo'),
    salt: saltOf('avmoo'),
    // AVMOO 会话：年龄门 over18；CF 传输令牌跨机器无效，不注入。
    cookieNames: ['over18'],
    cookiePatterns: [],
    coreCookieNames: ['over18'],
    neverRestoreNames: ['cf_clearance'],
    builtinHosts: SITE_LINE_TYPE_META.avmoo.builtinHosts,
    hostFamilyRules: siteHostFamilyRules('avmoo'),
    defaultOrigin: SITE_LINE_TYPE_META.avmoo.defaultPrimary,
  },
  javlibrary: {
    siteType: 'javlibrary',
    itemId: kindOf('javlibrary'),
    kind: kindOf('javlibrary'),
    salt: saltOf('javlibrary'),
    // JAVLibrary 会话：年龄门 over18；CF 传输令牌跨机器无效，不注入。
    cookieNames: ['over18'],
    cookiePatterns: [],
    coreCookieNames: ['over18'],
    neverRestoreNames: ['cf_clearance'],
    builtinHosts: SITE_LINE_TYPE_META.javlibrary.builtinHosts,
    hostFamilyRules: siteHostFamilyRules('javlibrary'),
    defaultOrigin: SITE_LINE_TYPE_META.javlibrary.defaultPrimary,
  },
};

export type SiteSessionPayload = {
  cookies: Record<string, string>;
  obtainedAt: number;
};

export type SiteSessionCookieSnapshot = {
  cookies: Record<string, string>;
  host: string | null;
};

/**
 * 取某个站点的会话规格：规格表里有就用它；没有但登记了 cookie 取用清单，就用清单拼出规格
 * （kind/盐都由站点名派生，见 shared/protocols/siteSessionContract）。
 * 清单标注"待核实"的站点算不可用：采集返回空集，也就是什么都不传。
 */
/** 域家族读取用的规格：清单待核实的站点只取域名，不做采集。 */
function resolveSiteFamilySpec(siteId: string): SiteSessionSpec {
  const resolved = resolveSiteSessionSpec(siteId);
  if (resolved) return resolved;
  const policy = siteSessionCookiePolicy(siteId);
  return {
    siteType: siteId as SiteSessionType,
    itemId: siteSessionKind(siteId),
    kind: siteSessionKind(siteId),
    salt: siteSessionSalt(siteId),
    cookieNames: policy?.sessionCookieNames ?? [],
    cookiePatterns: [],
    coreCookieNames: [],
    neverRestoreNames: policy?.storeOnlyNames ?? [],
    builtinHosts: policy?.builtinHosts ?? [],
    hostFamilyRules: policy?.hostFamilyRules ?? siteHostFamilyRules(siteId),
    defaultOrigin: `https://${policy?.builtinHosts[0] ?? siteId}`,
  };
}

export function resolveSiteSessionSpec(siteId: string): SiteSessionSpec | undefined {
  const registered = SITE_SESSION_SPECS[siteId as SiteSessionType];
  if (registered) return registered;
  const policy: SiteSessionCookiePolicy | undefined = siteSessionCookiePolicy(siteId);
  if (!policy || !isSiteSessionPolicyUsable(policy)) return undefined;
  return {
    siteType: siteId as SiteSessionType,
    itemId: siteSessionKind(siteId),
    kind: siteSessionKind(siteId),
    salt: siteSessionSalt(siteId),
    cookieNames: policy.sessionCookieNames,
    cookiePatterns: policy.sessionCookieSuffixes.map(suffix => new RegExp(`${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)),
    coreCookieNames: policy.sessionCookieNames.filter(name => !policy.storeOnlyNames.includes(name)),
    neverRestoreNames: policy.storeOnlyNames,
    builtinHosts: policy.builtinHosts,
    hostFamilyRules: policy.hostFamilyRules ?? siteHostFamilyRules(siteId),
    defaultOrigin: `https://${policy.builtinHosts[0] ?? siteId}`,
  };
}

/**
 * 这一站的域族形状规则：规格表带的 ∪ cookie 清单登记的 ∪ 站点注册表登记的（按 brand+数字位+TLD 去重）。
 * 三处都读，是为了"规则登记一次、线路管理与会话采集同一族判定"——
 * 不会出现"线路页认这个域、同步页说没有登录态"的两处不一致。
 */
function siteFamilyRulesFor(siteId: string, spec: SiteSessionSpec): readonly SiteHostFamilyRule[] {
  const keyOf = (rule: SiteHostFamilyRule): string => `${rule.brand}|${rule.numbered}|${rule.tlds.join(',')}`;
  const merged = new Map<string, SiteHostFamilyRule>();
  const sources: Array<readonly SiteHostFamilyRule[]> = [
    spec.hostFamilyRules,
    siteSessionCookiePolicy(siteId)?.hostFamilyRules ?? [],
    siteHostFamilyRules(siteId),
  ];
  for (const list of sources) {
    for (const rule of list) {
      if (rule && rule.brand) merged.set(keyOf(rule), rule);
    }
  }
  return Array.from(merged.values());
}

export type SiteSessionPushFailure = 'no-credentials' | 'no-cookies' | 'push-failed' | 'session-locked' | 'session-invalid' | 'session-unavailable' | 'session-conflict' | 'identity-changed';

export type PushSiteSessionVaultResult =
  | { ok: true; host: string; cookieCount: number }
  | { ok: false; reason: SiteSessionPushFailure };

export type RestoreSiteSessionResult =
  | { ok: true; sets: number; origin: string; skipped?: 'local-present' }
  | { ok: false; reason: 'gated' | 'no-vault-item' | 'decrypt-failed' | 'restore-failed' };

type VaultApiLike = Pick<ApiClient, 'listVault' | 'putVault'>;

export type SiteSessionVaultOptions = { vaultApi?: VaultApiLike };

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

/**
 * 一个站点当前的域家族：域名清单 + 域族形状规则。
 * 清单只回答"已知哪几个域"，规则回答"这一族的域长什么样"——镜像换号不必修清单。
 */
export interface SiteHostFamily {
  hosts: readonly string[];
  rules: readonly SiteHostFamilyRule[];
}

/**
 * host 是否属于给定域家族。两条通道任一命中即算，两条都拒绝仿冒后缀：
 * 1) 域名清单：整段相等或以点分隔的后缀（cookie 的 `.javdb.com` 写法也吃）——
 *    这条口径一个字没改，`javbus.com.evil.com` 仍然进不来；
 * 2) 域族形状规则：先把 host 收敛成**可注册域**（尾两段）再整段比对，
 *    所以 `javdb.com.evil.com`（可注册域 evil.com）、`javdb568.evil.com`、`eviljavdb.com` 照样拒绝。
 *
 * 尾点写法（`javdb568.com.`）不是合法的站点主机名，两条通道都不认。
 *
 * 判定本体在 `shared/siteLines.ts` 的 `hostMatchesDomainFamily`（唯一一处），
 * 这里只是把域家族入参拆开转发；JavDB 自己的既有上行路径也走同一处，不再各写一套。
 */
export function hostMatchesSiteFamily(
  host: string,
  familyHosts: readonly string[],
  familyRules: readonly SiteHostFamilyRule[] = [],
): boolean {
  return hostMatchesDomainFamily(host, familyHosts, familyRules);
}

/** 域家族入参归一：给数组（只有清单）还是给 SiteHostFamily（清单 + 规则）都接 */
function familyArgs(family: readonly string[] | SiteHostFamily): { hosts: readonly string[]; rules: readonly SiteHostFamilyRule[] } {
  if (!family) return { hosts: [], rules: [] };
  if (!('hosts' in family)) return { hosts: family as readonly string[], rules: [] };
  return { hosts: family.hosts ?? [], rules: family.rules ?? [] };
}

function normalizeHost(rawDomain: string | undefined): string | null {
  const h = String(rawDomain || '').toLowerCase().replace(/^\./, '');
  return h || null;
}

/**
 * cookie名是否要上传：先按站点清单（精确名 ∪ 后缀模式），再挡掉与登录无关的分析/实验类。
 * 后一道是兜底：站点清单以后写错也不会把 ABTest_*、AMP_*、baseAmpl* 之类传出去。
 */
export function cookieNameMatchesSpec(name: string, spec: SiteSessionSpec): boolean {
  if (isSessionIrrelevantCookieName(name)) return false;
  if ((spec.cookieNames as readonly string[]).includes(name)) return true;
  return spec.cookiePatterns.some((re) => re.test(name));
}

/**
 * 从 cookie 全量列表裁剪站点会话子集（白名单名 ∪ 模式，且域∈家族交集）。
 * 第三个入参给域名清单（老写法，只按清单判）或整份域家族（清单 + 域族形状规则）都接。
 */
export function filterSiteSessionCookies(
  cookies: Array<{ name: string; value?: string; domain?: string; hostOnly?: boolean }>,
  spec: SiteSessionSpec,
  family: readonly string[] | SiteHostFamily,
): SiteSessionCookieSnapshot {
  const { hosts, rules } = familyArgs(family);
  const out: Record<string, string> = {};
  let host: string | null = null;
  for (const c of cookies || []) {
    if (!cookieNameMatchesSpec(c.name, spec)) continue;
    if (!hostMatchesSiteFamily(c.domain || '', hosts, rules)) continue;
    if (typeof c.value !== 'string') continue;
    out[c.name] = c.value;
    if (host === null) host = normalizeHost(c.domain);
  }
  return { cookies: out, host };
}

// ---------------------------------------------------------------------------
// storage / 域家族
// ---------------------------------------------------------------------------

function readStorageValue(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get([key], (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'storage read failed'));
        return;
      }
      resolve((res as Record<string, unknown> | undefined)?.[key]);
    });
  });
}

function routeBlockHosts(block: unknown): string[] {
  if (!block || typeof block !== 'object') return [];
  const b = block as Record<string, unknown>;
  const hosts: string[] = [];
  const pushUrl = (url: unknown) => {
    const origin = originOf(url);
    if (!origin) return;
    const h = normalizeHost(origin.replace(/^https?:\/\//, ''));
    if (h) hosts.push(h);
  };
  pushUrl(b.preferredUrl);
  pushUrl(b.primary);
  if (Array.isArray(b.alternatives)) {
    for (const alt of b.alternatives) pushUrl((alt as Record<string, unknown>)?.url);
  }
  return hosts;
}

async function readRoutes(): Promise<Record<string, unknown> | undefined> {
  try {
    const settings = await readStorageValue('settings');
    const routes = (settings as { routes?: Record<string, unknown> } | undefined)?.routes;
    return routes && typeof routes === 'object' ? routes : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 站点域家族 = spec 域名清单 ∪ 站点注册表的域名清单 ∪ 用户配置线路 hosts，
 * 再带上这一站在站点注册表里登记的域族形状规则（没登记就是空表，只按清单判）。
 * 采集/探针/恢复/watcher 共用这一个口径，避免"探针说有、上传传不上"这类两处不一致。
 */
export async function readSiteHostFamily(siteType: SiteSessionType | string): Promise<SiteHostFamily> {
  const spec = resolveSiteFamilySpec(siteType);
  const routes = await readRoutes();
  const configured = routeBlockHosts(routes?.[siteType]);
  const metaHosts = (SITE_LINE_TYPE_META as Record<string, { builtinHosts?: readonly string[] } | undefined>)[siteType]?.builtinHosts ?? [];
  return {
    hosts: Array.from(new Set([...spec.builtinHosts, ...metaHosts, ...configured])),
    rules: siteFamilyRulesFor(siteType, spec),
  };
}

/** 站点域家族的域名清单部分（只要清单的调用方用这个；采集/探针请改用 readSiteHostFamily） */
export async function readSiteFamilyHosts(siteType: SiteSessionType | string): Promise<string[]> {
  return Array.from((await readSiteHostFamily(siteType)).hosts);
}

function getAllCookies(): Promise<Array<chrome.cookies.Cookie | { name: string; value?: string; domain?: string }>> {
  return new Promise((resolve, reject) => {
    chrome.cookies.getAll({}, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || 'cookies.getAll failed'));
        return;
      }
      resolve(res || []);
    });
  });
}

/** 按站点采集会话 cookie 子集；站点没登记或清单待核实 → 返回空集（什么都不上传）。 */
export async function collectSiteSessionCookies(siteType: SiteSessionPushType | string): Promise<SiteSessionCookieSnapshot> {
  const spec = resolveSiteSessionSpec(siteType);
  if (!spec) return { cookies: {}, host: null };
  const [cookies, family] = await Promise.all([getAllCookies(), readSiteHostFamily(siteType)]);
  return filterSiteSessionCookies(cookies, spec, family);
}

// ---------------------------------------------------------------------------
// C1 加密泛化（WebCrypto；密钥内存值，零日志）
// ---------------------------------------------------------------------------

/** PBKDF2-HMAC-SHA512 → 32B 原始密钥位（参数与 javdb C1 同锁，salt 参数化） */
export async function deriveSiteSessionBits(password: string, salt: string): Promise<ArrayBuffer> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: SITE_SESSION_PBKDF2_ITERATIONS, hash: 'SHA-512' },
    baseKey,
    SITE_SESSION_KEY_LENGTH_BYTES * 8,
  );
}

async function deriveSiteSessionKey(password: string, salt: string): Promise<CryptoKey> {
  const bits = await deriveSiteSessionBits(password, salt);
  return crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function bufToB64(buf: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
  return btoa(bin);
}

function b64ToBuf(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 加密：AES-256-GCM，输出 base64(nonce||ct||tag)；nonce 可注入（测试向量） */
export async function encryptSiteSessionPayload(
  payload: SiteSessionPayload,
  password: string,
  salt: string,
  nonce?: Uint8Array,
): Promise<string> {
  const key = await deriveSiteSessionKey(password, salt);
  const n = nonce && nonce.length === 12 ? new Uint8Array(nonce) : crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: n }, key, new TextEncoder().encode(JSON.stringify(payload)));
  const all = new Uint8Array(n.length + ct.byteLength);
  all.set(n, 0);
  all.set(new Uint8Array(ct), n.length);
  return bufToB64(all);
}

export async function decryptSiteSessionCiphertext(b64: string, password: string, salt: string): Promise<SiteSessionPayload> {
  const key = await deriveSiteSessionKey(password, salt);
  const all = b64ToBuf(b64);
  if (all.length < 13) throw new Error('ciphertext too short');
  const iv = all.slice(0, 12);
  const ct = all.slice(12);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(pt)) as SiteSessionPayload;
}

// ---------------------------------------------------------------------------
// 上行
// ---------------------------------------------------------------------------

class SessionIdentityChanged extends Error {}

function siteSessionPushFailure(error: unknown): SiteSessionPushFailure {
  if (error instanceof SessionIdentityChanged) return 'identity-changed';
  if (error instanceof SyncHttpError) {
    if (error.status === 409 && error.message === 'vault-session-locked') return 'session-locked';
    if (error.status === 422 && error.message === 'vault-session-invalid') return 'session-invalid';
    if (error.status === 503 && error.message === 'vault-session-unavailable') return 'session-unavailable';
  }
  return 'push-failed';
}

/** 密文可能被 Cloud 转为 v2，只核对本次写入的元数据（与 javdb acceptedSessionWrite 同语义）。 */
function acceptedSiteSessionWrite(actual: VaultItem, expected: VaultItem): boolean {
  return Boolean(actual && actual.id === expected.id && actual.kind === expected.kind &&
    actual.revision === expected.revision && actual.updatedAt === expected.updatedAt &&
    actual.updatedByDeviceId === expected.updatedByDeviceId && !actual.deletedAt && actual.ciphertext);
}

/** 采集并上传一次（javbus/missav）；Cloud 未解锁时同账号重新认证，重读 revision 后最多重试一次。 */
export async function pushSiteSessionVault(
  siteType: SiteSessionPushType | string,
  reason: string,
  options: SiteSessionVaultOptions = {},
): Promise<PushSiteSessionVaultResult> {
  const spec = resolveSiteSessionSpec(siteType);
  // 没登记或清单待核实：什么都不采集、什么都不上传
  if (!spec) return { ok: false, reason: 'no-cookies' };
  const [settings, session] = await Promise.all([loadCloudSettings(), loadCloudSession()]);
  if (!settings.accountPassword || !session?.accessToken || !session.userId) {
    return { ok: false, reason: 'no-credentials' };
  }
  const identity: CloudVaultIdentity = { ...settings, userId: session.userId };
  const assertCurrent = async () => {
    if (!await isCurrentCloudVaultIdentity(identity)) throw new SessionIdentityChanged();
  };
  const requestOptions: AuthenticatedRequestOptions = { auth: { baseUrl: settings.baseUrl, assertCurrent } };
  try {
    await assertCurrent();
    const snapshot = await collectSiteSessionCookies(siteType);
    const cookieCount = Object.keys(snapshot.cookies).length;
    if (cookieCount === 0) return { ok: false, reason: 'no-cookies' };
    const api = options.vaultApi ?? (await createExtensionCloudClient(settings)).api;
    const payload: SiteSessionPayload = { cookies: snapshot.cookies, obtainedAt: Date.now() };
    const ciphertext = await encryptSiteSessionPayload(payload, settings.accountPassword, spec.salt);
    let previousTimestamp = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await assertCurrent();
      const list = await api.listVault(requestOptions);
      await assertCurrent();
      const existing = (list.items || []).find((item) => item.id === spec.itemId);
      const revision = existing && Number.isSafeInteger(existing.revision) && existing.revision > 0 ? existing.revision + 1 : 1;
      const latestTimestamp = existing && Number.isSafeInteger(existing.updatedAt) ? existing.updatedAt : 0;
      const updatedAt = Math.max(Date.now(), previousTimestamp + 1, latestTimestamp + 1);
      previousTimestamp = updatedAt;
      const item: VaultItem = {
        id: spec.itemId, kind: spec.kind,
        label: snapshot.host ?? undefined, ciphertext, revision, updatedAt, updatedByDeviceId: settings.deviceId,
      };
      try {
        const saved = await api.putVault(spec.itemId, { protocolVersion: PROTOCOL_VERSION, item }, requestOptions);
        await assertCurrent();
        if (!acceptedSiteSessionWrite(saved, item)) return { ok: false, reason: 'session-conflict' };
        recordLogCenter('INFO', '[SYNC] 站点登录态已上传', {
          site: siteType,
          reason,
          host: snapshot.host ?? '',
          cookies: cookieCount,
          revision,
        });
        return { ok: true, host: snapshot.host ?? '', cookieCount };
      } catch (error) {
        await assertCurrent();
        const failure = siteSessionPushFailure(error);
        if (failure !== 'session-locked' || attempt > 0) return { ok: false, reason: failure };
        const recovery = await recoverCloudAuthSession('vault-locked', { vaultIdentity: identity });
        await assertCurrent();
        if (recovery.outcome !== 'recovered') return { ok: false, reason: 'session-locked' };
      }
    }
    return { ok: false, reason: 'session-locked' };
  } catch (error) {
    const failure = siteSessionPushFailure(error);
    return { ok: false, reason: failure };
  }
}

/** 门控包装：未开启云扫描零动作；对 javbus/missav 各推一次；失败仅 warn（fire-and-forget 安全）。
 *  javdb 上行仍由 pushJavdbSessionVaultIfEnabled 负责（既有接线不动）。 */
export async function pushSiteSessionsIfEnabled(reason: string, options: SiteSessionVaultOptions = {}): Promise<void> {
  try {
    const cfg = await readCloudScanConfig();
    if (!cfg.enabled) return;
    for (const siteType of sessionPushSiteIds()) {
      const result = await pushSiteSessionVault(siteType, reason, options);
      if (!result.ok && result.reason !== 'no-cookies') {
        recordLogCenter('WARN', '[SYNC] 站点登录态上传未成功', {
          site: siteType,
          reason: result.reason,
          trigger: reason,
        });
      }
    }
  } catch (err) {
    recordLogCenter('WARN', '[SYNC] 站点登录态上传异常', { error: siteSessionPushFailure(err) });
  }
}

// ---------------------------------------------------------------------------
// 手动获取（数据同步页「获取登录态」/「全部获取」按钮）
// ---------------------------------------------------------------------------

/**
 * 手动获取一次的结果。四种状态各说各话，不合并：
 * - `fetched`：本机读到了、也传上云端了（带条数与命中域）；
 * - `absent`：本机浏览器里没有这一站登记的那几个名字（要用户先去站点登录）；
 * - `unlisted`：这一站还没登记要取哪些名字（没清单，或清单标着待实勘核实）——
 *   这一种**不能**说成"没有登录态"，因为我们压根没去查名字；
 * - `failed`：本机读到了，但云端这次没收下（带原因码，界面翻成人话）。
 * 任何一路都不带 cookie 名与值，只带条数、域名与原因码。
 */
export type SiteSessionFetchResult =
  | { outcome: 'fetched'; siteId: string; cookieCount: number; host: string }
  | { outcome: 'absent'; siteId: string }
  | { outcome: 'unlisted'; siteId: string; reconQuestions: readonly string[] }
  | { outcome: 'failed'; siteId: string; reason: SiteSessionPushFailure };

/**
 * 点一次取一次：读本机浏览器里这一站的登录态 → 走既有通道传云端。
 *
 * 复用现成通道 `pushSiteSessionVault`（采集 → 加密 → 写 vault 项），不新造上传路径；
 * 本机那份登录态就是浏览器自己的存储，仓里没有第二处"本地会话库"可写。
 * javdb 也走这一路：它的规格（vault 项 id/类别/派生盐/名字表）与既有 JavDB 上行路径同值，
 * 写的本来就是同一枚 vault 项，不存在第二条通道。
 *
 * 只由人点击发起：本函数不排定时器、不做自动重试、也不在打开页面时自己跑。
 */
export async function fetchSiteSessionOnDemand(
  siteId: string,
  options: SiteSessionVaultOptions = {},
): Promise<SiteSessionFetchResult> {
  // 先分清"没登记要取哪些名字"与"登记了但浏览器里没有"——这两种必须说不同的话
  const spec = resolveSiteSessionSpec(siteId);
  if (!spec) {
    return { siteId, outcome: 'unlisted', reconQuestions: siteSessionCookiePolicy(siteId)?.reconQuestions ?? [] };
  }
  // 只有年龄门、CF 通行证这类辅助 cookie 时不算"有登录态"：不把这类 cookie 当成功上传，
  // 否则界面会一边提示"已获取 N 项登录态"一边又说"本地没有该站登录态"。
  const presence = await readLocalSiteSessionPresence(siteId);
  if (!presence.checkable) {
    return { siteId, outcome: 'unlisted', reconQuestions: siteSessionCookiePolicy(siteId)?.reconQuestions ?? [] };
  }
  if (!presence.present) {
    return { siteId, outcome: 'absent' };
  }
  const result = await pushSiteSessionVault(siteId, 'manual-fetch', options);
  if (result.ok) {
    recordLogCenter('INFO', '[SYNC] 手动获取站点登录态成功', { site: siteId, cookies: result.cookieCount });
    return { siteId, outcome: 'fetched', cookieCount: result.cookieCount, host: result.host };
  }
  // 清单已确认登记，所以这一路只会是"浏览器里没有这些名字"
  if (result.reason === 'no-cookies') return { siteId, outcome: 'absent' };
  recordLogCenter('WARN', '[SYNC] 手动获取站点登录态未成功', { site: siteId, reason: result.reason });
  return { siteId, outcome: 'failed', reason: result.reason };
}

// ---------------------------------------------------------------------------
// 下行恢复
// ---------------------------------------------------------------------------

function cookiesSet(details: chrome.cookies.SetDetails): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.cookies.set(details, (result) => {
      resolve(Boolean(result) && !chrome.runtime.lastError);
    });
  });
}

/** 活动 origin：preferredUrl > primary > spec.defaultOrigin（均为 http(s) origin，非法回退） */
function activeOriginFor(siteType: SiteSessionType, routes: Record<string, unknown> | undefined, spec: SiteSessionSpec): string {
  const block = routes?.[siteType] as Record<string, unknown> | undefined;
  const candidates = [block?.preferredUrl, block?.primary, spec.defaultOrigin];
  for (const url of candidates) {
    const origin = originOf(url);
    if (origin) return origin;
  }
  return spec.defaultOrigin;
}

/**
 * 本机家族域里有没有这一站的核心会话键（纯判定，值不出门、不注入、不写任何东西）。
 *
 * 两个用途共用这一份口径：
 * - 下行恢复（`restoreSiteSessionVaultCookies`）：`requireUnexpired: true`，本机已有没过期的核心键就不覆写；
 * - 数据同步页的只读探针（`readLocalSiteSessionPresence`）：同样要求未过期，另外把最晚的过期时刻带回去。
 *
 * `expiresAt` 取匹配键里最晚的过期时间（Unix 毫秒）；全是浏览器会话键（没有过期时间）时为 null。
 */
export function pickLocalCoreSessionCookies(
  cookies: ReadonlyArray<{ name?: string; value?: string; domain?: string; expirationDate?: number }>,
  coreCookieNames: readonly string[],
  family: readonly string[] | SiteHostFamily,
  options: { requireUnexpired?: boolean; now?: number; coreCookiePatterns?: readonly RegExp[] } = {},
): { present: boolean; expiresAt: number | null } {
  const nowMs = options.now ?? Date.now();
  const { hosts, rules } = familyArgs(family);
  let present = false;
  let expiresAt: number | null = null;
  for (const cookie of cookies || []) {
    const name = cookie.name || '';
    const matchesCore = coreCookieNames.includes(name)
      || (options.coreCookiePatterns ?? []).some((re) => re.test(name));
    if (!matchesCore) continue;
    if (!cookie.value) continue;
    if (!hostMatchesSiteFamily(cookie.domain || '', hosts, rules)) continue;
    const expiry = typeof cookie.expirationDate === 'number' && cookie.expirationDate > 0
      ? cookie.expirationDate * 1000
      : null;
    if (options.requireUnexpired && expiry !== null && expiry <= nowMs) continue;
    present = true;
    if (expiry !== null && (expiresAt === null || expiry > expiresAt)) expiresAt = expiry;
  }
  return { present, expiresAt };
}

/**
 * 数据同步页的只读探针：这一站的登录态在不在本机、什么时候过期。
 * 站点没有可用的会话规格（没登记，或清单标注待核实）时返回 `checkable: false`，
 * 界面据此说"登录态不上传"，不去断言有没有登录态。
 * 返回值只有布尔与时刻，任何 cookie 名与值都不出门。
 */
export async function readLocalSiteSessionPresence(
  siteId: string,
): Promise<{ siteId: string; checkable: boolean; present: boolean; expiresAt: number | null }> {
  const spec = resolveSiteSessionSpec(siteId);
  if (!spec || (spec.coreCookieNames.length === 0 && (spec.coreCookiePatterns?.length ?? 0) === 0)) {
    return { siteId, checkable: false, present: false, expiresAt: null };
  }
  try {
    const [cookies, family] = await Promise.all([getAllCookies(), readSiteHostFamily(siteId)]);
    const found = pickLocalCoreSessionCookies(
      cookies as Array<{ name?: string; value?: string; domain?: string; expirationDate?: number }>,
      spec.coreCookieNames,
      family,
      { coreCookiePatterns: spec.coreCookiePatterns },
    );
    return { siteId, checkable: true, present: found.present, expiresAt: found.expiresAt };
  } catch {
    return { siteId, checkable: true, present: false, expiresAt: null };
  }
}

/** 实勘清单里的一条：只有名字与属性，**没有值**。 */
export interface SiteSessionCookieNameEntry {
  name: string;
  domain: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
  /** Unix 毫秒；浏览器会话键没有过期时间，为 null */
  expiresAt: number | null;
}

/** 一站的 cookie 名实勘结果（全部是本机查得到的事实，不上传任何东西）。 */
export interface SiteSessionCookieNamesProbe {
  siteId: string;
  /** 取用清单是否已核实、可直接用 */
  verified: boolean;
  /** 已登记要取的名字；待核实的站点这里是空集 */
  registeredNames: readonly string[];
  /** 本机这一站域族下真实存着的 cookie 名（值一律不返回） */
  items: SiteSessionCookieNameEntry[];
  /** 与登录无关的分析/实验类名字，单独列出，免得实勘时误当成会话项 */
  irrelevantNames: readonly string[];
}

/**
 * 只读实勘：这一站的域族下，本机浏览器到底存着哪些 cookie 名。
 *
 * 为什么要它：登记要的是名字，凭猜写名单才是不该做的事。这个函数把"看本机有哪些名字"
 * 与"取哪些名字上传"分开：**不受清单是否可用影响**，**只返回名字与属性**——
 * 不读值、不写库、不发请求。名字核清了，名单照实填即可；填错也不会把无关项传上去
 * （上传路径仍按 `sessionCookieNames` 白名单裁剪）。
 */
export async function readSiteSessionCookieNames(siteId: string): Promise<SiteSessionCookieNamesProbe> {
  const policy = siteSessionCookiePolicy(siteId);
  const [cookies, family] = await Promise.all([getAllCookies(), readSiteHostFamily(siteId)]);
  const { hosts, rules } = familyArgs(family);
  const items: SiteSessionCookieNameEntry[] = [];
  const irrelevant: string[] = [];
  for (const cookie of (cookies as chrome.cookies.Cookie[]) || []) {
    const name = cookie && cookie.name ? cookie.name : '';
    if (!name) continue;
    if (!hostMatchesSiteFamily(cookie.domain || '', hosts, rules)) continue;
    if (isSessionIrrelevantCookieName(name)) {
      irrelevant.push(name);
      continue;
    }
    items.push({
      name,
      domain: cookie.domain || '',
      path: cookie.path || '/',
      httpOnly: Boolean(cookie.httpOnly),
      secure: Boolean(cookie.secure),
      sameSite: String(cookie.sameSite || 'unspecified'),
      expiresAt: typeof cookie.expirationDate === 'number' && cookie.expirationDate > 0
        ? cookie.expirationDate * 1000
        : null,
    });
  }
  items.sort((a, b) => (a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain)));
  return {
    siteId,
    verified: isSiteSessionPolicyUsable(policy),
    registeredNames: policy ? [...policy.sessionCookieNames] : [],
    items,
    irrelevantNames: Array.from(new Set(irrelevant)).sort(),
  };
}

/**
 * 单站下行恢复：云扫描关闭/无密码 → gated；本地家族域已有核心会话 → local-present
 * 跳过（本机新于云端，不覆写）；否则解密云端 item，按活动镜像域注入（cf_clearance 等
 * CF 绑定键永不注入——跨机器绑 IP/UA 必无效，注入只会干扰站点新挑战）。
 */
export async function restoreSiteSessionVaultCookies(
  siteType: SiteSessionType,
  options: SiteSessionVaultOptions = {},
): Promise<RestoreSiteSessionResult> {
  const spec = SITE_SESSION_SPECS[siteType];
  try {
    const cfg = await readCloudScanConfig();
    if (!cfg.enabled) return { ok: false, reason: 'gated' };
    const [settings, session] = await Promise.all([loadCloudSettings(), loadCloudSession()]);
    if (!settings.accountPassword || !session?.accessToken || !session.userId) return { ok: false, reason: 'gated' };
    const [cookies, family, routes] = await Promise.all([getAllCookies(), readSiteHostFamily(siteType), readRoutes()]);
    const hasLocalCore = pickLocalCoreSessionCookies(
      cookies as Array<{ name?: string; value?: string; domain?: string; expirationDate?: number }>,
      spec.coreCookieNames,
      family,
      { requireUnexpired: true, coreCookiePatterns: spec.coreCookiePatterns },
    ).present;
    if (hasLocalCore) return { ok: true, sets: 0, origin: activeOriginFor(siteType, routes, spec), skipped: 'local-present' };
    const api = options.vaultApi ?? (await createExtensionCloudClient(settings)).api;
    const list = await api.listVault();
    const item = (list.items || []).find((i) => i.id === spec.itemId && !i.deletedAt);
    if (!item?.ciphertext) return { ok: false, reason: 'no-vault-item' };
    let payload: SiteSessionPayload;
    try {
      payload = await decryptSiteSessionCiphertext(item.ciphertext, settings.accountPassword, spec.salt);
    } catch {
      // 换账号密码后旧密文不可解；不重试，等待下次登录自然覆盖
      return { ok: false, reason: 'decrypt-failed' };
    }
    const origin = activeOriginFor(siteType, routes, spec);
    const host = normalizeHost(origin.replace(/^https?:\/\//, '')) ?? '';
    const secure = origin.startsWith('https:');
    let sets = 0;
    let failed = false;
    for (const [name, value] of Object.entries(payload.cookies || {})) {
      if (spec.neverRestoreNames.includes(name)) continue;
      if (typeof value !== 'string' || !value) continue;
      const ok = await cookiesSet({ url: `${origin}/`, domain: host, name, value, path: '/', secure });
      if (ok) sets += 1;
      else failed = true;
    }
    if (failed && sets === 0) return { ok: false, reason: 'restore-failed' };
    recordLogCenter('INFO', '[SYNC] 站点登录态已恢复', { site: siteType, origin, sets });
    return { ok: true, sets, origin };
  } catch (err) {
    return { ok: false, reason: 'restore-failed' };
  }
}

/** 手动同步成功并列入口：三站逐一尝试恢复（各自门控内聚；关闭态零 vault 读，返回空数组）。 */
export async function restoreSiteSessionsIfEnabled(
  reason: string,
  options: SiteSessionVaultOptions = {},
): Promise<Array<{ siteType: SiteSessionType; result: RestoreSiteSessionResult }>> {
  const out: Array<{ siteType: SiteSessionType; result: RestoreSiteSessionResult }> = [];
  try {
    const cfg = await readCloudScanConfig();
    if (!cfg.enabled) return out;
    for (const siteType of sessionSyncSiteIds() as SiteSessionType[]) {
      const result = await restoreSiteSessionVaultCookies(siteType, options);
      if (!result.ok && result.reason !== 'gated' && result.reason !== 'no-vault-item') {
        recordLogCenter('WARN', '[SYNC] 站点登录态恢复未成功', {
          site: siteType,
          reason: result.reason,
          trigger: reason,
        });
      }
      out.push({ siteType, result });
    }
  } catch (err) {
    recordLogCenter('WARN', '[SYNC] 站点登录态恢复异常', { error: siteSessionPushFailure(err) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// background watcher（javbus/missav 会话键变更 → 随既有同步推更新）
// ---------------------------------------------------------------------------

let watcherListener: ((change: unknown) => void) | null = null;

/**
 * 注册 javbus/missav 会话 cookie 变更监听（幂等；同上下文重复调用不产生重复监听）。
 * 门控三层：变更命中站点键名（白名单 ∪ 模式）× 域∈家族 × 未移除；
 * 再看云扫描已开启 + 已存云密码。命中 → scheduleEnqueue 随既有同步推送（javdb 由既有 watcher 负责）。
 */
export function initSiteSessionCookieWatcher(): void {
  if (typeof chrome === 'undefined' || !chrome.cookies?.onChanged) return;
  if (watcherListener) {
    try {
      chrome.cookies.onChanged.removeListener(watcherListener);
    } catch {}
    watcherListener = null;
  }
  const listener = (change: unknown) => {
    void (async () => {
      const c = change as { cookie?: { name?: string; domain?: string }; removed?: boolean } | undefined;
      const cookie = c?.cookie;
      if (!cookie || c?.removed) return;
      let hit: string | null = null;
      for (const siteType of sessionPushSiteIds()) {
        const spec = resolveSiteSessionSpec(siteType);
        if (!spec) continue;
        if (!cookieNameMatchesSpec(cookie.name || '', spec)) continue;
        const family = await readSiteHostFamily(siteType);
        if (hostMatchesSiteFamily(cookie.domain || '', family.hosts, family.rules)) {
          hit = siteType;
          break;
        }
      }
      if (!hit) return;
      try {
        const [cfg, settings] = await Promise.all([readCloudScanConfig(), loadCloudSettings()]);
        if (!cfg.enabled || !settings.accountPassword) return;
      } catch {
        return;
      }
      scheduleEnqueue(() => pushSiteSessionsIfEnabled('cookie-change'));
    })();
  };
  watcherListener = listener;
  chrome.cookies.onChanged.addListener(listener);
}
