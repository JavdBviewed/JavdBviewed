/**
 * @file cloudflareAutoVerify.ts
 * @description Cloudflare 挑战的静默过验 —— 后台开一个验证标签页，轮询目标 URL 直到挑战消失
 * @module platform/network
 *
 * 机制来自 javbuddy 的 CF_HANDLER（后台开窗 → 每秒探测 → 30s 内静默过），在扩展里落地为：
 * 1. 在后台（不激活）开目标站点根地址的标签页，让浏览器自己跑完 CF 的 JS 挑战并落下 clearance cookie；
 * 2. 每秒用带 cookie 的 fetch 探测目标 URL，正文不再是挑战页即判定通过；
 * 3. 通过后关标签页，调用方重发原请求。
 *
 * 边界：需要真人点击的 turnstile 不会被自动点，超时后按失败处理并进入 host 冷却，
 * 由原有的人工流程（records 链路的验证弹窗）接手；本模块不改变任何现有链路的判定。
 */

import { readBodyPrefix } from './bodyPrefix';
import {
  CF_CHALLENGE_SNIFF_BYTES,
  isCloudflareChallengeResponse,
} from './cloudflareChallenge';
import { DOCUMENT_ONLY_ACCEPT } from './documentRequestHeaders';

/** 单次静默过验总预算（开窗 + 轮询）；与 javbuddy 的 30s 一致 */
export const CF_VERIFY_TIMEOUT_MS = 30_000;
/** 轮询间隔 */
export const CF_VERIFY_POLL_INTERVAL_MS = 1_000;
/** 通过后的豁免窗口：同 host 内不再开窗（避免一次挑战触发一串标签页） */
export const CF_VERIFY_SUCCESS_TTL_MS = 10 * 60_000;
/** 失败后的冷却：同 host 不重复尝试，需真人验证的站点不必每次白等 30s */
export const CF_VERIFY_FAILURE_COOLDOWN_MS = 3 * 60_000;

/** 过验结果 */
export interface CloudflareAutoVerifyOutcome {
  verified: boolean;
  reason: CloudflareAutoVerifyReason;
}

export type CloudflareAutoVerifyReason =
  | 'verified'
  | 'skipped-recently-verified'
  | 'skipped-recently-failed'
  | 'unsupported-url'
  | 'tabs-unavailable'
  | 'tab-open-failed'
  | 'tab-load-failed'
  | 'timeout';

/** 探测结果（带 cookie 复探目标 URL） */
export interface CloudflareProbeResult {
  status: number;
  text?: string;
  contentType?: string | null;
}

/** 可注入依赖：单测用假实现替换 chrome/fetch，生产用默认实现 */
export interface CloudflareAutoVerifyDeps {
  createTab: (url: string) => Promise<number | null>;
  waitForTabComplete: (tabId: number, timeoutMs: number) => Promise<boolean>;
  closeTab: (tabId: number) => Promise<void>;
  probe: (url: string) => Promise<CloudflareProbeResult | null>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export interface CloudflareAutoVerifyOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  deps?: Partial<CloudflareAutoVerifyDeps>;
}

/** 已过验的 host（值＝豁免截止时刻，Unix 毫秒） */
const verifiedUntilByOrigin = new Map<string, number>();
/** 过验失败的 host（值＝冷却截止时刻，Unix 毫秒） */
const failedUntilByOrigin = new Map<string, number>();

/** 串行队列：同一时刻只允许一个验证标签页，避免挑战连锁时开一串标签页 */
let serialQueue: Promise<unknown> = Promise.resolve();

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = serialQueue.then(task, task);
  serialQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** 取可验证的 origin；非 http(s) 或解析失败返回空串 */
export function cloudflareOriginOf(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

/** 当前上下文能否直接开标签页（SW / dashboard 可以，content script 不行） */
function hasTabsApi(): boolean {
  return typeof chrome !== 'undefined'
    && Boolean(chrome.tabs)
    && typeof chrome.tabs.create === 'function';
}

function waitForTabComplete(tabId: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { chrome.tabs.onUpdated.removeListener(listener); } catch { /* 上下文已销毁 */ }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const listener = (updatedTabId: number, changeInfo: { status?: string }) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };
    try {
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) return;
        if (tab.status === 'complete') finish(true);
      });
    } catch {
      finish(false);
    }
  });
}

const defaultDeps: CloudflareAutoVerifyDeps = {
  createTab: async (url) => {
    try {
      const tab = await chrome.tabs.create({ url, active: false });
      return typeof tab?.id === 'number' ? tab.id : null;
    } catch {
      return null;
    }
  },
  waitForTabComplete,
  closeTab: async (tabId) => {
    try { await chrome.tabs.remove(tabId); } catch { /* 标签页可能已被用户关闭 */ }
  },
  probe: async (url) => {
    try {
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { Accept: DOCUMENT_ONLY_ACCEPT },
      });
      const text = await readBodyPrefix(response, CF_CHALLENGE_SNIFF_BYTES);
      return { status: response.status, text, contentType: response.headers.get('content-type') };
    } catch {
      return null;
    }
  },
  now: () => Date.now(),
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

function resolveDeps(overrides?: Partial<CloudflareAutoVerifyDeps>): CloudflareAutoVerifyDeps {
  return overrides ? { ...defaultDeps, ...overrides } : defaultDeps;
}

function markVerified(origin: string, deps: CloudflareAutoVerifyDeps): void {
  verifiedUntilByOrigin.set(origin, deps.now() + CF_VERIFY_SUCCESS_TTL_MS);
  failedUntilByOrigin.delete(origin);
}

function markFailed(origin: string, deps: CloudflareAutoVerifyDeps): void {
  failedUntilByOrigin.set(origin, deps.now() + CF_VERIFY_FAILURE_COOLDOWN_MS);
}

/**
 * 静默过验：后台开窗让浏览器跑完挑战，再轮询目标 URL 直到正文不是挑战页。
 * 会为 host 记账：最近刚通过 / 刚失败都不再开窗，直接返回结论。
 */
export async function autoVerifyCloudflare(
  targetUrl: string,
  options: CloudflareAutoVerifyOptions = {},
): Promise<CloudflareAutoVerifyOutcome> {
  const origin = cloudflareOriginOf(targetUrl);
  if (!origin) return { verified: false, reason: 'unsupported-url' };

  const deps = resolveDeps(options.deps);
  if (!hasTabsApi() && !options.deps) {
    // 内容脚本没有 tabs 权限，交回给调用方走消息通道
    return { verified: false, reason: 'tabs-unavailable' };
  }

  const cached = (): CloudflareAutoVerifyOutcome | null => {
    const now = deps.now();
    if (now < (verifiedUntilByOrigin.get(origin) ?? 0)) {
      return { verified: true, reason: 'skipped-recently-verified' };
    }
    if (now < (failedUntilByOrigin.get(origin) ?? 0)) {
      return { verified: false, reason: 'skipped-recently-failed' };
    }
    return null;
  };

  const early = cached();
  if (early) return early;

  return runExclusive(async () => {
    // 排队期间别的请求可能已经验过或验败，串行段内重查一次
    const recheck = cached();
    if (recheck) return recheck;

    const timeoutMs = options.timeoutMs ?? CF_VERIFY_TIMEOUT_MS;
    const pollIntervalMs = options.pollIntervalMs ?? CF_VERIFY_POLL_INTERVAL_MS;
    const deadline = deps.now() + timeoutMs;

    const tabId = await deps.createTab(`${origin}/`);
    if (tabId === null) {
      markFailed(origin, deps);
      return { verified: false, reason: 'tab-open-failed' };
    }

    try {
      const loaded = await deps.waitForTabComplete(tabId, Math.max(0, deadline - deps.now()));
      if (!loaded) {
        markFailed(origin, deps);
        return { verified: false, reason: 'tab-load-failed' };
      }

      while (deps.now() < deadline) {
        const probe = await deps.probe(targetUrl).catch(() => null);
        const stillChallenged = probe
          ? isCloudflareChallengeResponse({
            status: probe.status,
            text: probe.text,
            contentType: probe.contentType,
          })
          : true;
        if (probe && !stillChallenged) {
          markVerified(origin, deps);
          return { verified: true, reason: 'verified' };
        }
        await deps.sleep(pollIntervalMs);
      }

      markFailed(origin, deps);
      return { verified: false, reason: 'timeout' };
    } finally {
      await deps.closeTab(tabId).catch(() => undefined);
    }
  });
}

/** 通过 background 请求静默过验（内容脚本等没有 tabs 权限的上下文用） */
export async function requestCloudflareAutoVerify(url: string): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
    return false;
  }
  try {
    const response = await new Promise<{ verified?: boolean } | null>((resolve) => {
      chrome.runtime.sendMessage({ type: 'CF:autoVerify', payload: { url } }, (resp: { verified?: boolean } | null) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(resp ?? null);
      });
    });
    return response?.verified === true;
  } catch {
    return false;
  }
}

/**
 * 出站请求的统一入口：本上下文能开标签页就地验证，否则走 background 消息。
 * 返回 true 表示「现在可以重发原请求了」，false 表示保持原样（挑战/失败响应照旧交给调用方）。
 */
export async function ensureCloudflarePassed(url: string): Promise<boolean> {
  if (!cloudflareOriginOf(url)) return false;
  if (hasTabsApi()) {
    const outcome = await autoVerifyCloudflare(url);
    return outcome.verified;
  }
  return requestCloudflareAutoVerify(url);
}