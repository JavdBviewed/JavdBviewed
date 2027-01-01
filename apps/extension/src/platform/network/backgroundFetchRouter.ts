/**
 * @file backgroundFetchRouter.ts
 * @description Background 网络代理路由 —— 在 Service Worker 中执行 fetch，规避内容脚本的 CORS 限制
 * @module platform/network
 *
 * 消息类型：
 * - NET:fetchText  { url, method?, headers?, body?, timeoutMs? } → { success, status, text?, error? }
 * - NET:fetchJSON  { url, method?, headers?, body?, timeoutMs? } → { success, status, data?, error? }
 * - CF:autoVerify  { url } → { success, verified, reason? }（内容脚本等无 tabs 权限的上下文请求静默过验）
 *
 * 12-11 CF 泛化：NET:fetch 的响应正文判定为 Cloudflare 挑战时，静默过验后原样重发一次；
 * 未命中挑战或过验不成时，返回结构与改造前完全一致。
 */

import { isCloudflareChallengeResponse } from './cloudflareChallenge';
import { autoVerifyCloudflare } from './cloudflareAutoVerify';
import { retryOnCloudflareChallenge, type CloudflareAttempt, type CloudflareAttemptContext } from './cloudflareGuard';

/** 代理请求负载结构 */
interface NetFetchPayload {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** 随请求带上该 host 的浏览器 cookie（登录态接口用）。 */
  withCookies?: boolean;
}

/** 代理响应（文本 / JSON 两种形态合并） */
type NetProxyResponse =
  | { success: boolean; status: number; text?: string; error?: string }
  | { success: boolean; status: number; data?: unknown; error?: string };

/** 路由依赖（测试替换过验实现） */
export interface NetProxyRouterDeps {
  ensurePassed?: (url: string) => Promise<boolean>;
}

function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return headers;
  const blocked = new Set([
    'origin', 'host', 'cookie',
    // 允许 referer 和 user-agent，用于绕过反爬虫
    // 允许自定义签名头等，其余危险头部默认拦截
  ]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!blocked.has(k.toLowerCase())) {
      out[k] = v;
    }
  }
  return out;
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit & { timeoutMs?: number } = {}) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), init.timeoutMs || 30000);
  try {
    // 默认保持 mode/cors + credentials:omit；挑战过验后的重发要能覆盖 credentials，
    // 所以默认值放在展开之前（调用方不传时结果与改造前完全一致）
    const res = await fetch(input, {
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-cache',
      ...init,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(id);
  }
}

export function registerNetProxyRouter(deps: NetProxyRouterDeps = {}): void {
  try {
    chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse): boolean | void => {
      if (!message || typeof message !== 'object') return false;
      const type = message.type as string;

      if (type === 'CF:autoVerify') {
        const targetUrl = String(message?.payload?.url ?? '');
        (async () => {
          try {
            const outcome = await autoVerifyCloudflare(targetUrl);
            sendResponse({ success: outcome.verified, verified: outcome.verified, reason: outcome.reason });
          } catch (error: any) {
            sendResponse({ success: false, verified: false, error: error?.message || String(error) });
          }
        })();
        return true;
      }

      if (type === 'NET:fetchText' || type === 'NET:fetchJSON') {
        const payload: NetFetchPayload = message.payload || {};
        const { url, method = 'GET', headers, body, timeoutMs, withCookies } = payload;

        (async () => {
          try {
            // 单次尝试：过验后的重发补带该 host 的 cookie，否则 cf_clearance 不随请求发出、过验无效
            const attempt = async ({ retry }: CloudflareAttemptContext): Promise<CloudflareAttempt<NetProxyResponse>> => {
              const res = await fetchWithTimeout(url, {
                method,
                headers: sanitizeHeaders(headers),
                body,
                // mode/cors 在 SW 中默认可跨域，保持默认
                ...(retry || withCookies ? { credentials: 'include' as RequestCredentials } : {}),
                // @ts-ignore
                timeoutMs,
              });

              const status = res.status;
              const text = await res.text().catch(() => '');
              const challenge = isCloudflareChallengeResponse({
                status,
                text,
                contentType: res.headers.get('content-type'),
              });

              if (type === 'NET:fetchText') {
                return {
                  value: { success: res.ok, status, text, error: res.ok ? undefined : `HTTP ${status}` },
                  challenge,
                };
              }

              let data: unknown = null;
              let error: string | undefined;
              try {
                // 空正文按解析失败处理，与改造前 res.json() 抛错的结果一致
                if (!text) throw new Error('empty body');
                data = JSON.parse(text);
              } catch {
                error = 'JSON 解析失败';
              }
              return {
                value: { success: res.ok && !error, status, data, error: res.ok ? error : `HTTP ${status}` },
                challenge,
              };
            };

            const outcome = await retryOnCloudflareChallenge(attempt, {
              url,
              ...(deps.ensurePassed ? { deps: { ensurePassed: deps.ensurePassed } } : {}),
            });
            sendResponse(outcome.value);
          } catch (e: any) {
            sendResponse({ success: false, status: 0, error: e?.message || String(e) });
          }
        })();
        return true; // 异步响应
      }

      return false;
    });
  } catch {}
}