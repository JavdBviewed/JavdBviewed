/**
 * @file inlinePlayerDnr.ts
 * @description 页内播放防盗链：background 侧按 m3u8 域名安装 Referer/CORS 动态规则
 *              规则段 [22000, 22031]，与封面 referer（20001）、广告拦截段（21000-21063）错开。
 *              仅用 DNR，不做 Blob 桥。
 * @module features/inlinePlayer
 */
import { registerInlinePlayerTabFetchRouter } from './tabFetch';

export const INLINE_PLAYER_RULE_ID_BASE = 22000;
export const INLINE_PLAYER_RULE_ID_MAX = 22031;

export interface InlinePlayerDnrTarget {
  /** 解析出的 m3u8 地址 */
  url: string;
  /** 源站来源页地址（取其 origin 作为 Referer） */
  referer: string;
  /** 额外发现的分片/子清单域名（如跨域 CDN），一并覆盖 */
  extraHosts?: readonly string[];
}

type DnrRule = chrome.declarativeNetRequest.Rule;

/** 常见二级后缀：避免把 com.cn 之类误当成可注册域 */
const MULTI_PART_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'co.uk', 'org.uk', 'ac.uk', 'co.jp', 'ne.jp', 'or.jp',
  'com.au', 'net.au', 'org.au', 'com.br', 'com.hk', 'com.tw',
  'co.kr', 'com.sg', 'com.my', 'com.tr', 'com.mx', 'co.id',
]);

function isIpHost(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

/** 取可注册域（eTLD+1），用于覆盖 CDN 同族子域上的子清单/分片 */
export function registrableDomainOf(host: string): string {
  const normalized = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized || normalized === 'localhost' || isIpHost(normalized)) return normalized;
  const parts = normalized.split('.').filter(Boolean);
  if (parts.length <= 2) return normalized;
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_SUFFIXES.has(lastTwo)) return parts.slice(-3).join('.');
  return lastTwo;
}

function safeOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function normalizeHost(value: string): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw) : new URL(`https://${raw}`);
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** 生成覆盖域：m3u8 所在 host + 可注册域（覆盖子清单/分片子域）+ 额外发现域名 */
function collectCoveredDomains(url: string, extraHosts?: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (host: string | null) => {
    const value = String(host || '').toLowerCase();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  try {
    const host = new URL(url).hostname.toLowerCase();
    push(host);
    const base = registrableDomainOf(host);
    if (base && base !== host) push(base);
  } catch {
    return [];
  }
  for (const extra of extraHosts || []) {
    const host = normalizeHost(extra);
    if (!host) continue;
    push(host);
    const base = registrableDomainOf(host);
    if (base && base !== host) push(base);
  }
  return out;
}

/** 生成覆盖域的请求头（Referer/Origin）与响应头（CORS）规则；规则号落在 [22000, 22031] */
export function buildInlinePlayerDnrRules(target: InlinePlayerDnrTarget | null): DnrRule[] {
  if (!target) return [];
  const refererOrigin = safeOrigin(target.referer);
  if (!refererOrigin) return [];
  const domains = collectCoveredDomains(target.url, target.extraHosts);
  if (domains.length === 0) return [];
  const resourceTypes = ['xmlhttprequest', 'media', 'other', 'script'] as chrome.declarativeNetRequest.ResourceType[];

  const rules: DnrRule[] = [];
  for (const domain of domains) {
    const requestId = INLINE_PLAYER_RULE_ID_BASE + rules.length;
    const corsId = requestId + 1;
    if (corsId > INLINE_PLAYER_RULE_ID_MAX) break;

    const requestRule = {
      id: requestId,
      priority: 2,
      action: {
        type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
        requestHeaders: [
          { header: 'referer', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: `${refererOrigin}/` },
          { header: 'origin', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: refererOrigin },
        ],
      },
      condition: {
        urlFilter: `||${domain}^`,
        resourceTypes,
      },
    } as DnrRule;

    const corsRule = {
      id: corsId,
      priority: 2,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'access-control-allow-origin', operation: 'set', value: '*' },
          { header: 'access-control-allow-headers', operation: 'set', value: '*' },
          { header: 'access-control-allow-methods', operation: 'set', value: 'GET, HEAD, OPTIONS' },
        ],
      },
      condition: {
        urlFilter: `||${domain}^`,
        resourceTypes,
      },
    } as DnrRule;
    rules.push(requestRule, corsRule);
  }
  return rules;
}

function dnrAvailable(): typeof chrome.declarativeNetRequest | null {
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest) return null;
  const dnr = chrome.declarativeNetRequest;
  if (!dnr.updateDynamicRules || !dnr.getDynamicRules) return null;
  return dnr;
}

function readDynamicRules(dnr: typeof chrome.declarativeNetRequest): Promise<chrome.declarativeNetRequest.Rule[]> {
  return new Promise((resolve) => {
    try {
      dnr.getDynamicRules((rules) => resolve(rules || []));
    } catch {
      resolve([]);
    }
  });
}

function updateDynamicRules(
  dnr: typeof chrome.declarativeNetRequest,
  removeRuleIds: number[],
  addRules: DnrRule[],
): Promise<void> {
  return new Promise((resolve) => {
    try {
      dnr.updateDynamicRules({ removeRuleIds, addRules }, () => resolve());
    } catch {
      resolve();
    }
  });
}

/** 用目标替换整个播放规则段；target=null 表示清空规则 */
export async function syncInlinePlayerDnr(target: InlinePlayerDnrTarget | null): Promise<void> {
  const dnr = dnrAvailable();
  if (!dnr) return;
  const existing = await readDynamicRules(dnr);
  const removeRuleIds = existing
    .map((rule) => rule.id)
    .filter((id) => id >= INLINE_PLAYER_RULE_ID_BASE && id <= INLINE_PLAYER_RULE_ID_MAX);
  removeRuleIds.push(INLINE_PLAYER_RULE_ID_BASE, INLINE_PLAYER_RULE_ID_BASE + 1);
  await updateDynamicRules(dnr, Array.from(new Set(removeRuleIds)), buildInlinePlayerDnrRules(target));
}

/** background 消息入口：INLINE_PLAYER:SET_REFERER / INLINE_PLAYER:CLEAR_REFERER */
export function registerInlinePlayerDnrRouter(): void {
  try {
    chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse): boolean | void => {
      const type = message && message.type;
      if (type !== 'INLINE_PLAYER:SET_REFERER' && type !== 'INLINE_PLAYER:CLEAR_REFERER') return false;
      const payload = (message && message.payload) || {};
      const target: InlinePlayerDnrTarget | null = type === 'INLINE_PLAYER:SET_REFERER' && payload.url && payload.referer
        ? { url: String(payload.url), referer: String(payload.referer) }
        : null;
      void syncInlinePlayerDnr(target).then(() => {
        try {
          sendResponse({ success: true });
        } catch {
          /* 发送方已关闭 */
        }
      });
      return true;
    });
  } catch (error) {
    try {
      console.warn('[InlinePlayer] DNR router register failed:', error);
    } catch {
      /* ignore */
    }
  }
  registerInlinePlayerTabFetchRouter();
}
