/**
 * @file fetchAdapter.ts
 * @description 页内播放的抓取适配：内容脚本经 background 代理发请求（规避 CORS，复用 CF 过验）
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
