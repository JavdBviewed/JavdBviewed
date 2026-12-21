/**
 * @file tabFetch.ts
 * @description 页内播放解析的真实标签回退：background 开隐藏标签渲染页面并取 outerHTML
 *              （对齐 javbuddy GM_CF_FETCH，复用浏览器真实指纹过 Cloudflare），用完即关。
 * @module features/inlinePlayer
 */
import { isCloudflareChallengeResponse } from '../../../platform/network/cloudflareChallenge';

const TAB_FETCH_TIMEOUT_MS = 20_000;
const TAB_FETCH_POLL_MS = 800;

function readDocumentHtml(): string {
  return document.documentElement?.outerHTML || '';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForTabComplete(tabId: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        chrome.tabs.onUpdated.removeListener(listener);
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    const listener = (updatedTabId: number, changeInfo: { status?: string }) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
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

/** 打开隐藏标签读取渲染后的 HTML；挑战页轮询到通过，超时/失败返回 null */
export async function fetchHtmlViaTab(url: string, timeoutMs = TAB_FETCH_TIMEOUT_MS): Promise<string | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.create || !chrome.scripting?.executeScript) return null;
  let tabId: number | null = null;
  try {
    const tab = await chrome.tabs.create({ url, active: false });
    tabId = typeof tab?.id === 'number' ? tab.id : null;
    if (tabId === null) return null;
    const deadline = Date.now() + timeoutMs;
    const loaded = await waitForTabComplete(tabId, timeoutMs);
    if (!loaded) return null;

    let lastHtml: string | null = null;
    while (Date.now() < deadline) {
      try {
        const results = await chrome.scripting.executeScript({ target: { tabId }, func: readDocumentHtml });
        const html = results?.[0]?.result;
        if (typeof html === 'string' && html) {
          lastHtml = html;
          if (!isCloudflareChallengeResponse({ status: 200, text: html, contentType: 'text/html' })) {
            return html;
          }
        }
      } catch {
        /* 页面仍在导航/上下文未就绪，继续轮询 */
      }
      await delay(TAB_FETCH_POLL_MS);
    }
    return lastHtml && !isCloudflareChallengeResponse({ status: 200, text: lastHtml, contentType: 'text/html' })
      ? lastHtml
      : null;
  } catch {
    return null;
  } finally {
    if (tabId !== null) {
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        /* 标签可能已被用户关闭 */
      }
    }
  }
}

/** background 消息入口：INLINE_PLAYER:FETCH_VIA_TAB */
export function registerInlinePlayerTabFetchRouter(): void {
  try {
    chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse): boolean | void => {
      if (!message || message.type !== 'INLINE_PLAYER:FETCH_VIA_TAB') return false;
      const url = String(message?.payload?.url || '');
      if (!/^https?:\/\//i.test(url)) {
        sendResponse({ html: null });
        return false;
      }
      void fetchHtmlViaTab(url).then((html) => {
        try {
          sendResponse({ html });
        } catch {
          /* 发送方已关闭 */
        }
      });
      return true;
    });
  } catch (error) {
    try {
      console.warn('[InlinePlayer] tab fetch router register failed:', error);
    } catch {
      /* ignore */
    }
  }
}
