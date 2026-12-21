/**
 * @file fetchAdapter.ts
 * @description 页内播放的抓取适配：内容脚本经 background 代理发请求（规避 CORS，复用 CF 过验）；
 *              403/挑战仍失败时，走 background 真实标签渲染抓 HTML（对齐 javbuddy jbCfFetchMsg）。
 * @module features/inlinePlayer
 */
import { bgFetchText } from '../../../platform/network';
import type { InlineFetchText } from '../domain/types';

export const inlinePlayerFetchText: InlineFetchText = async (url, init) => {
  const res = await bgFetchText({
    url,
    method: init?.method || 'GET',
    headers: init?.headers,
    body: init?.body,
    timeoutMs: init?.timeoutMs ?? 8000,
  });
  return {
    ok: res.success,
    status: res.status,
    text: res.text || '',
  };
};

/** 经 background 打开隐藏真实标签抓页面 HTML（浏览器指纹过 CF，用完即关） */
export function inlinePlayerFetchHtmlViaTab(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      chrome.runtime.sendMessage({ type: 'INLINE_PLAYER:FETCH_VIA_TAB', payload: { url } }, (resp: { html?: string } | null) => {
        void chrome.runtime.lastError;
        resolve(resp && typeof resp.html === 'string' && resp.html ? resp.html : null);
      });
    } catch {
      resolve(null);
    }
  });
}
