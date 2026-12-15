/**
 * @file inlinePlayerDnr.ts
 * @description 页内播放防盗链：background 侧按 m3u8 域名安装 Referer/CORS 动态规则
 *              规则段 [22000, 22031]，与封面 referer（20001）、广告拦截段（21000-21063）错开。
 *              仅用 DNR，不做 Blob 桥。
 * @module features/inlinePlayer
 */

export const INLINE_PLAYER_RULE_ID_BASE = 22000;
export const INLINE_PLAYER_RULE_ID_MAX = 22031;

export interface InlinePlayerDnrTarget {
  /** 解析出的 m3u8 地址 */
  url: string;
  /** 源站来源页地址（取其 origin 作为 Referer） */
  referer: string;
}

type DnrRule = chrome.declarativeNetRequest.Rule;

function safeOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** 生成该 m3u8 域名的请求头（Referer/Origin）与响应头（CORS）两条规则 */
export function buildInlinePlayerDnrRules(target: InlinePlayerDnrTarget | null): DnrRule[] {
  if (!target) return [];
  const origin = safeOrigin(target.url);
  const refererOrigin = safeOrigin(target.referer);
  if (!origin || !refererOrigin) return [];
  const host = new URL(origin).hostname;
  const resourceTypes = ['xmlhttprequest', 'media', 'other', 'script'] as chrome.declarativeNetRequest.ResourceType[];

  const requestRule = {
    id: INLINE_PLAYER_RULE_ID_BASE,
    priority: 2,
    action: {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders: [
        { header: 'referer', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: `${refererOrigin}/` },
        { header: 'origin', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: refererOrigin },
      ],
    },
    condition: {
      urlFilter: `||${host}^`,
      resourceTypes,
    },
  } as DnrRule;

  const corsRule = {
    id: INLINE_PLAYER_RULE_ID_BASE + 1,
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
      urlFilter: `||${host}^`,
      resourceTypes,
    },
  } as DnrRule;

  return [requestRule, corsRule];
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
}
