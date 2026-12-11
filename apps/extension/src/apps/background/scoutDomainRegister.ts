/**
 * @file scoutDomainRegister.ts
 * @description 全站侦察器（scout）后台接线：新域名零发版适配。
 *   内容脚本 `content/scout.ts` 在全站 document_start 认出 javdb 镜像（规则 A）/ bus·dmm 系
 *   （规则 B）域名，或从站点横幅读到新防屏蔽地址后发消息过来，这里负责三件事：
 *     ① `JAVDB_SCOUT:INJECT`：给消息来源标签页当场注入主链（js 从 manifest 里含 index 的
 *        content_script 取），并把这个域名持久注册，后续导航不再依赖手动刷新；
 *     ② `JAVDB_SCOUT:DOMAINS`：把横幅给的域名 `registerContentScripts`（persistAcrossSessions）
 *        持久注册 + 落 chrome.storage.local；
 *     ③ 启动时重注册已持久化域名（浏览器升级/脚本被清理后仍能恢复）。
 *
 *   域名一律按「可注册域」落库，注册前用 scoutRules 的纯函数复核：
 *   消息来自哪个页面就以哪个页面的主机为准，不信任消息里自报的 host。
 * @module apps/background
 */
import {
  isBusFamily,
  isBusFamilyAnyTld,
  isJavdbMirror,
  siteBaseOf,
  staticScoutHosts,
  type ScoutManifestLike,
} from '../../utils/scoutRules';
import { RouteManager, type ServiceType } from '../../features/routeManagement';
import { getValue, setValue } from '../../utils/storage';

/** 已注册域名清单的存储键（启动时据此重注册） */
export const SCOUT_DOMAINS_STORAGE_KEY = 'scout_registered_domains';

/** 动态内容脚本 id 前缀；id = 前缀 + 可注册域（同一域名只会有一条） */
const SCOUT_SCRIPT_ID_PREFIX = 'scout-domain-';

/** 主链 content_script 的识别词（src 里是 content/index.ts，构建产物同样带 index） */
const MAIN_CHAIN_JS_MARKER = 'index';

/** 单条消息最多接受的横幅域名数（站点横幅通常 3–6 条，留足余量即可） */
const MAX_DOMAINS_PER_MESSAGE = 20;

export interface ScoutDomainsState {
  domains: string[];
  /** Unix 毫秒 */
  updatedAt: number;
}

export interface ScoutInjectResponse {
  success: boolean;
  /** 本次落定的可注册域 */
  domain?: string;
  /** 已持久注册（false 表示静态清单已覆盖，无需动态注册） */
  registered?: boolean;
  /** 已追加成一条线路（false = 已经是线路 / 追加失败） */
  lineAdded?: boolean;
  skipped?: 'static-manifest' | 'not-scout-host' | 'no-tab';
  error?: string;
}

export interface ScoutDomainsResponse {
  success: boolean;
  registered: string[];
  skipped: string[];
  /** 本次新追加成线路的站点域（已是线路/静态覆盖的不在其中） */
  lineAdded?: string[];
  error?: string;
}

/** 主链脚本文件（manifest 里含 index 的那条 content_script 的 js） */
function mainChainScriptFiles(): string[] {
  try {
    const manifest = chrome.runtime.getManifest() as ScoutManifestLike;
    for (const entry of manifest.content_scripts ?? []) {
      const js = entry?.js ?? [];
      if (js.some((file) => file.includes(MAIN_CHAIN_JS_MARKER))) return js.slice();
    }
  } catch {
    /* manifest 读不到按「无主链文件」处理，调用方报错返回 */
  }
  return [];
}

/** 归一为可注册域；非法写法返回空串（只接受纯主机名，不接受协议/路径/端口） */
function normalizeScoutDomain(value: unknown): string {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw || raw.includes('://') || /[/?#@\\]/.test(raw) || raw.includes(':')) return '';
  const base = siteBaseOf(raw);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z]{2,}$/.test(base)) return '';
  return base;
}

/**
 * 允许注册的域名：规则 A/B 命中，或横幅同族（主体含 bus|dmm，如新顶级域 javbus.hair）。
 * 裸 bus.com / dmm.com 是别人的站，不算。
 */
function isScoutManagedDomain(domain: string): boolean {
  if (!domain || domain === 'bus.com' || domain === 'dmm.com') return false;
  return isJavdbMirror(domain) || isBusFamily(domain) || isBusFamilyAnyTld(domain);
}

/** 静态清单已覆盖的域名不重复动态注册 */
function staticallyCoveredDomains(): Set<string> {
  try {
    return new Set(staticScoutHosts(chrome.runtime.getManifest() as ScoutManifestLike));
  } catch {
    return new Set<string>();
  }
}

/** 消息里的原始域名 → 去重、过滤后的可注册域清单（保序） */
function pickManagedDomains(values: unknown): { domains: string[]; skipped: string[] } {
  const domains: string[] = [];
  const skipped: string[] = [];
  const covered = staticallyCoveredDomains();
  const seen = new Set<string>();
  for (const value of Array.isArray(values) ? values.slice(0, MAX_DOMAINS_PER_MESSAGE) : []) {
    const domain = normalizeScoutDomain(value);
    if (!domain) {
      skipped.push(String(value ?? ''));
      continue;
    }
    if (seen.has(domain)) continue;
    seen.add(domain);
    if (!isScoutManagedDomain(domain) || covered.has(domain)) {
      skipped.push(domain);
      continue;
    }
    domains.push(domain);
  }
  return { domains, skipped };
}

/** 已持久化的域名清单（坏数据按空表处理） */
export async function readPersistedScoutDomains(): Promise<string[]> {
  try {
    const state = await getValue<ScoutDomainsState | undefined>(SCOUT_DOMAINS_STORAGE_KEY, undefined);
    if (!state || !Array.isArray(state.domains)) return [];
    return state.domains
      .map((domain) => normalizeScoutDomain(domain))
      .filter((domain): domain is string => Boolean(domain));
  } catch {
    return [];
  }
}

/** 落库（与已有清单合并，Unix 毫秒时间戳） */
async function persistScoutDomains(domains: string[]): Promise<void> {
  const merged = new Set([...(await readPersistedScoutDomains()), ...domains]);
  const state: ScoutDomainsState = {
    domains: Array.from(merged).sort(),
    updatedAt: Date.now(),
  };
  await setValue(SCOUT_DOMAINS_STORAGE_KEY, state);
}

/**
 * 持久注册主链（同一域名已注册则就地更新，避免 id 冲突）。
 * runAt 与静态主链一致（document_end），persistAcrossSessions 保证浏览器重启后仍在。
 */
async function ensureScoutContentScripts(domains: string[]): Promise<string[]> {
  if (domains.length === 0) return [];
  const files = mainChainScriptFiles();
  if (files.length === 0) throw new Error('未找到主链 content script 文件');
  const registered = (await chrome.scripting.getRegisteredContentScripts()) ?? [];
  const existingIds = new Set(registered.map((script) => script.id));
  const toRegister: chrome.scripting.RegisteredContentScript[] = [];
  const toUpdate: chrome.scripting.RegisteredContentScript[] = [];
  for (const domain of domains) {
    const script: chrome.scripting.RegisteredContentScript = {
      id: `${SCOUT_SCRIPT_ID_PREFIX}${domain}`,
      matches: [`*://${domain}/*`, `*://*.${domain}/*`],
      js: files,
      runAt: 'document_end',
      allFrames: false,
      persistAcrossSessions: true,
    };
    (existingIds.has(script.id) ? toUpdate : toRegister).push(script);
  }
  if (toRegister.length > 0) await chrome.scripting.registerContentScripts(toRegister);
  if (toUpdate.length > 0) await chrome.scripting.updateContentScripts(toUpdate);
  return domains;
}

/** 注册 + 落库串行执行：横幅扫描与 INJECT 可能并发进来，避免同一条脚本被注册两次 */
let scoutWriteChain: Promise<void> = Promise.resolve();

function enqueueScoutWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = scoutWriteChain.then(task, task);
  scoutWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

async function registerAndPersist(domains: string[]): Promise<string[]> {
  return enqueueScoutWrite(async () => {
    const registered = await ensureScoutContentScripts(domains);
    await persistScoutDomains(registered);
    return registered;
  });
}

/** 域名归属的站点类型：javdb 规律镜像归 javdb，bus·dmm 系（含新后缀）归 javbus */
function siteTypeForDomain(domain: string): ServiceType | null {
  if (isJavdbMirror(domain)) return 'javdb';
  if (isBusFamily(domain) || isBusFamilyAnyTld(domain)) return 'javbus';
  return null;
}

/**
 * 把发现的域名追加成一条线路（RouteManager 是 settings.routes 的唯一写入口，
 * 这里不开第二条写路）。附不上去不影响注入本身：页面功能先跑，线路下一轮再补。
 * 已是线路、或静态清单已覆盖的域名由 RouteManager / 调用方各自跳过。
 */
async function appendScoutLine(siteType: ServiceType | null, origin: string): Promise<boolean> {
  if (!siteType) return false;
  try {
    return await RouteManager.getInstance().appendDiscoveredLine(siteType, { url: origin });
  } catch (error) {
    console.warn('[Background] scout 线路追加失败（注入不受影响）:', errorText(error));
    return false;
  }
}

/** 来源页面的 http(s) origin（仅在页面本身真是 http/https 时给值） */
function senderOriginOf(sender: chrome.runtime.MessageSender | undefined): string {
  try {
    const url = new URL(sender?.tab?.url ?? '');
    return /^https?:$/.test(url.protocol) ? url.origin : '';
  } catch {
    return '';
  }
}

/** 消息来源页面的主机名（优先信 sender，消息自报的 host 只作兜底） */
function senderHostOf(sender: chrome.runtime.MessageSender | undefined, fallback: unknown): string {
  try {
    const url = sender?.tab?.url;
    if (url) return new URL(url).hostname.toLowerCase();
  } catch {
    /* 非 http(s) 页面（扩展页等）没有主机名，走兜底 */
  }
  return String(fallback ?? '').trim().toLowerCase();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `JAVDB_SCOUT:INJECT`：给来源标签页注入主链 + 持久注册该域名。
 * 静态清单已覆盖、或主机不符合规则 A/B 时不动手（防伪造消息把主链注进任意站点）。
 */
export function handleScoutInject(
  message: { host?: unknown } | null,
  sender: chrome.runtime.MessageSender | undefined,
  sendResponse: (response: ScoutInjectResponse) => void,
): boolean {
  void (async () => {
    try {
      const host = senderHostOf(sender, message?.host);
      const base = siteBaseOf(host);
      if (!base || !(isJavdbMirror(host) || isBusFamily(host))) {
        sendResponse({ success: false, skipped: 'not-scout-host' });
        return;
      }
      if (staticallyCoveredDomains().has(base)) {
        sendResponse({ success: true, domain: base, registered: false, skipped: 'static-manifest' });
        return;
      }
      const tabId = sender?.tab?.id;
      if (typeof tabId !== 'number') {
        sendResponse({ success: false, domain: base, skipped: 'no-tab' });
        return;
      }
      const files = mainChainScriptFiles();
      if (files.length === 0) throw new Error('未找到主链 content script 文件');
      // 顺序：先把它登记成一条线路，再注入——主链一进去就要按线路认站点，
      // 反过来先注入会让这一页读到「未注册 origin」而什么都不做。
      const origin = senderOriginOf(sender) || `https://${base}`;
      const lineAdded = await appendScoutLine(siteTypeForDomain(base), origin);
      await chrome.scripting.executeScript({ target: { tabId }, files });
      const registered = await registerAndPersist([base]);
      console.info('[Background] scout 新域名已适配', {
        domain: base, tabId, lineAdded, registered: registered.length > 0,
      });
      sendResponse({ success: true, domain: base, registered: registered.length > 0, lineAdded });
    } catch (error) {
      sendResponse({ success: false, error: errorText(error) });
    }
  })();
  return true;
}

/** `JAVDB_SCOUT:DOMAINS`：横幅发现的新防屏蔽地址 → 持久注册 + 落库 */
export function handleScoutDomains(
  message: { domains?: unknown } | null,
  sendResponse: (response: ScoutDomainsResponse) => void,
): boolean {
  void (async () => {
    try {
      const { domains, skipped } = pickManagedDomains(message?.domains);
      if (domains.length === 0) {
        sendResponse({ success: true, registered: [], skipped });
        return;
      }
      const registered = await registerAndPersist(domains);
      const lineAdded: string[] = [];
      for (const domain of registered) {
        // 横幅只给域名、不给协议：按站点惯例先登记 https 线路（静态注入面本身两种协议都覆盖）
        if (await appendScoutLine(siteTypeForDomain(domain), `https://${domain}`)) lineAdded.push(domain);
      }
      console.info('[Background] scout 横幅域名已注册', { registered, lineAdded, skipped });
      sendResponse({ success: true, registered, skipped, lineAdded });
    } catch (error) {
      sendResponse({ success: false, registered: [], skipped: [], error: errorText(error) });
    }
  })();
  return true;
}

/**
 * 启动重注册：把已持久化域名重新注册一遍。
 * persistAcrossSessions 正常情况下已经生效，这里兜住两个窗口：
 *   ① 脚本被浏览器清理；
 *   ② **扩展版本升级**——持久注册里存的还是上一版构建的文件名（带 hash），必须按当前 manifest 更新。
 * 顺手把已被静态清单覆盖的域名从清单里摘掉（manifest 追上镜像后不再需要动态注册）。
 */
export async function registerScoutDomainsOnStartup(): Promise<void> {
  try {
    const persisted = await readPersistedScoutDomains();
    if (persisted.length === 0) return;
    const covered = staticallyCoveredDomains();
    const managed = persisted.filter((domain) => isScoutManagedDomain(domain) && !covered.has(domain));
    if (managed.length > 0) {
      const registered = await enqueueScoutWrite(() => ensureScoutContentScripts(managed));
      console.info('[Background] scout 已持久化域名重注册完成', { count: registered.length });
    }
    if (managed.length !== persisted.length) {
      await setValue<ScoutDomainsState>(SCOUT_DOMAINS_STORAGE_KEY, { domains: managed, updatedAt: Date.now() });
    }
  } catch (error) {
    console.warn('[Background] scout 域名重注册失败:', errorText(error));
  }
}