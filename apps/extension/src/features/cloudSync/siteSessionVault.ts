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
import { originOf, SITE_LINE_TYPE_META } from '../../shared/siteLines';
import { loadCloudSettings } from './cloudSettingsStorage';
import { createExtensionCloudClient } from './createExtensionCloudClient';
import { scheduleEnqueue } from './enqueueLocalChange';
import { loadCloudSession } from './chromeTokenStore';
import { recoverCloudAuthSession } from './cloudAuthRecovery';
import { isCurrentCloudVaultIdentity, type CloudVaultIdentity } from './cloudSessionIdentity';
import {
  JAVDB_MIRROR_HOSTS,
  JAVDB_SESSION_COOKIE_WHITELIST,
  JAVDB_SESSION_SALT,
  JAVDB_SESSION_VAULT_ITEM_ID,
  JAVDB_SESSION_VAULT_KIND,
  readCloudScanConfig,
} from './javdbSessionVault';

export type SiteSessionType = 'javdb' | 'javbus' | 'missav';
export type SiteSessionPushType = 'javbus' | 'missav';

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
  /** 下行永不注入键：CF 挑战/传输绑定类跨机器无效率 100%，注入只会干扰新挑战 */
  neverRestoreNames: readonly string[];
  /** 域家族基线（builtin ∪ 用户配置线路 host 由 readSiteFamilyHosts 合并） */
  builtinHosts: readonly string[];
  /** 无线路配置时的活动 origin 兜底 */
  defaultOrigin: string;
}

const JAVBUS_DEFAULT_MIRRORS = ['seejav.cyou', 'busjav.cyou', 'fanbus.cyou'] as const;

export const SITE_SESSION_SPECS: Record<SiteSessionType, SiteSessionSpec> = {
  javdb: {
    siteType: 'javdb',
    itemId: JAVDB_SESSION_VAULT_ITEM_ID,
    kind: JAVDB_SESSION_VAULT_KIND,
    salt: JAVDB_SESSION_SALT,
    cookieNames: JAVDB_SESSION_COOKIE_WHITELIST,
    cookiePatterns: [],
    coreCookieNames: ['_jdb_session'],
    neverRestoreNames: ['cf_clearance'],
    builtinHosts: [...JAVDB_MIRROR_HOSTS],
    defaultOrigin: 'https://javdb.com',
  },
  javbus: {
    siteType: 'javbus',
    itemId: 'javbus-session',
    kind: 'javbus-session',
    salt: 'javbus-session-v1',
    cookieNames: ['PHPSESSID', 'age'],
    // Discuz 登录键 = 随机前缀 + sid/auth/saltok（前缀实例各异，后缀模式匹配；待实勘核实）
    cookiePatterns: [/_(?:sid|auth|saltok)$/],
    coreCookieNames: ['PHPSESSID'],
    neverRestoreNames: ['cf_clearance'],
    builtinHosts: ['javbus.com', 'www.javbus.com',
      ...JAVBUS_DEFAULT_MIRRORS.flatMap((d) => [d, `www.${d}`])],
    defaultOrigin: 'https://www.javbus.com',
  },
  missav: {
    siteType: 'missav',
    itemId: 'missav-session',
    kind: 'missav-session',
    salt: 'missav-session-v1',
    // Laravel 会话 + CSRF + CF 传输令牌；MissAV 键名无 repo 实勘证据，按站点栈常识设计（待实勘核实）
    cookieNames: ['PHPSESSID', 'XSRF-TOKEN', 'cf_clearance'],
    cookiePatterns: [],
    coreCookieNames: ['PHPSESSID'],
    neverRestoreNames: ['cf_clearance'],
    // 注入域表派生自 SITE_LINE_TYPE_META.missav.builtinHosts（2026-11-20 定案：唯一域名表，禁止在此另写字面量族）；
    // 三分法（官方族/仿冒 farm/存疑掉线）判定注释见 shared/siteLines.ts missav 块。
    builtinHosts: SITE_LINE_TYPE_META.missav.builtinHosts,
    defaultOrigin: 'https://missav.ws',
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

/** host 是否属于给定域家族（后缀匹配含裸域；javbus.com.evil.com 类仿冒后缀拒绝） */
export function hostMatchesSiteFamily(host: string, familyHosts: readonly string[]): boolean {
  const h = String(host || '').toLowerCase().replace(/^\./, '');
  if (!h) return false;
  return familyHosts.some((d) => h === d || h.endsWith(`.${d}`));
}

function normalizeHost(rawDomain: string | undefined): string | null {
  const h = String(rawDomain || '').toLowerCase().replace(/^\./, '');
  return h || null;
}

export function cookieNameMatchesSpec(name: string, spec: SiteSessionSpec): boolean {
  if ((spec.cookieNames as readonly string[]).includes(name)) return true;
  return spec.cookiePatterns.some((re) => re.test(name));
}

/** 从 cookie 全量列表裁剪站点会话子集（白名单名 ∪ 模式，且域∈家族交集） */
export function filterSiteSessionCookies(
  cookies: Array<{ name: string; value?: string; domain?: string; hostOnly?: boolean }>,
  spec: SiteSessionSpec,
  familyHosts: readonly string[],
): SiteSessionCookieSnapshot {
  const out: Record<string, string> = {};
  let host: string | null = null;
  for (const c of cookies || []) {
    if (!cookieNameMatchesSpec(c.name, spec)) continue;
    if (!hostMatchesSiteFamily(c.domain || '', familyHosts)) continue;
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

/** 站点域家族 = spec builtinHosts ∪ 用户配置线路 hosts（采集/恢复共用口径） */
export async function readSiteFamilyHosts(siteType: SiteSessionType): Promise<string[]> {
  const spec = SITE_SESSION_SPECS[siteType];
  const routes = await readRoutes();
  const configured = routeBlockHosts(routes?.[siteType]);
  return Array.from(new Set([...spec.builtinHosts, ...configured]));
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

export async function collectSiteSessionCookies(siteType: SiteSessionPushType): Promise<SiteSessionCookieSnapshot> {
  const [cookies, hosts] = await Promise.all([getAllCookies(), readSiteFamilyHosts(siteType)]);
  return filterSiteSessionCookies(cookies, SITE_SESSION_SPECS[siteType], hosts);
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
  siteType: SiteSessionPushType,
  reason: string,
  options: SiteSessionVaultOptions = {},
): Promise<PushSiteSessionVaultResult> {
  const spec = SITE_SESSION_SPECS[siteType];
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
        console.info(`[cloudSync] ${siteType} 会话 vault 推送成功 reason=${reason} host=${snapshot.host || '-'} cookies=${cookieCount} rev=${revision}`);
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
    console.warn(`[cloudSync] ${siteType} 会话推送未完成 reason:`, failure);
    return { ok: false, reason: failure };
  }
}

/** 门控包装：未开启云扫描零动作；对 javbus/missav 各推一次；失败仅 warn（fire-and-forget 安全）。
 *  javdb 上行仍由 pushJavdbSessionVaultIfEnabled 负责（既有接线不动）。 */
export async function pushSiteSessionsIfEnabled(reason: string, options: SiteSessionVaultOptions = {}): Promise<void> {
  try {
    const cfg = await readCloudScanConfig();
    if (!cfg.enabled) return;
    for (const siteType of ['javbus', 'missav'] as const) {
      const result = await pushSiteSessionVault(siteType, reason, options);
      if (!result.ok && result.reason !== 'no-cookies') {
        console.warn(`[cloudSync] ${siteType} 会话 vault 推送未成功 reason 码:`, result.reason);
      }
    }
  } catch (err) {
    console.warn('[cloudSync] 站点会话 vault 推送异常:', siteSessionPushFailure(err));
  }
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
    const [cookies, hosts, routes] = await Promise.all([getAllCookies(), readSiteFamilyHosts(siteType), readRoutes()]);
    const hasLocalCore = (cookies as Array<{ name?: string; value?: string; domain?: string; expirationDate?: number }>).some((c) =>
      spec.coreCookieNames.includes(c.name || '') && !!c.value && hostMatchesSiteFamily(c.domain || '', hosts) &&
      (!c.expirationDate || c.expirationDate > Date.now() / 1000));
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
    console.info(`[cloudSync] ${siteType} 会话下行恢复 origin=${origin} sets=${sets}`);
    return { ok: true, sets, origin };
  } catch (err) {
    console.warn(`[cloudSync] ${siteType} 会话恢复异常 reason:`, siteSessionPushFailure(err));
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
    for (const siteType of ['javdb', 'javbus', 'missav'] as const) {
      const result = await restoreSiteSessionVaultCookies(siteType, options);
      if (!result.ok && result.reason !== 'gated' && result.reason !== 'no-vault-item') {
        console.warn(`[cloudSync] ${siteType} 会话恢复未成功 reason 码:`, result.reason, `trigger=${reason}`);
      }
      out.push({ siteType, result });
    }
  } catch (err) {
    console.warn('[cloudSync] 站点会话恢复异常:', siteSessionPushFailure(err));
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
      let hit: SiteSessionPushType | null = null;
      for (const siteType of ['javbus', 'missav'] as const) {
        const spec = SITE_SESSION_SPECS[siteType];
        if (!cookieNameMatchesSpec(cookie.name || '', spec)) continue;
        if (hostMatchesSiteFamily(cookie.domain || '', await readSiteFamilyHosts(siteType))) {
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
