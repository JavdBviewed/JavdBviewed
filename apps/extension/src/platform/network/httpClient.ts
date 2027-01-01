/**
 * @file httpClient.ts
 * @description HTTP 客户端 —— 支持重试、超时、请求去重、background 代理的 fetch 封装
 * @module platform/network
 *
 * S1 B2 (cycle-14)：
 * - 重试延迟对齐 background 回传的 host 冷却（cooldownMs），免提前入队空等
 * - 透传 firstByteTimeoutMs 到 background 代理路径（轻量探测首字节快速失败）
 */

import { FetchOptions, NetworkError } from './types';
import { DOCUMENT_ONLY_ACCEPT } from './documentRequestHeaders';
import { readBodyPrefix } from './bodyPrefix';
import {
  CF_CHALLENGE_SNIFF_BYTES,
  isCloudflareChallengeResponse,
  isCloudflareChallengeStatus,
} from './cloudflareChallenge';
import { ensureCloudflarePassed } from './cloudflareAutoVerify';

export { NetworkError } from './types';
export type { FetchOptions } from './types';

export interface RequestConfig extends FetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: string | FormData;
  responseType?: 'text' | 'json' | 'blob' | 'document';
}

export class HttpClient {
  private defaultTimeout = 10000;
  private defaultRetries = 3;
  private requestQueue: Map<string, Promise<any>> = new Map();

  constructor(
    private baseUrl: string = '',
    private defaultHeaders: Record<string, string> = {},
  ) {}

  async request<T>(url: string, config: RequestConfig = {}): Promise<T> {
    const fullUrl = this.resolveUrl(url);
    const requestKey = this.getRequestKey(fullUrl, config);

    if (this.requestQueue.has(requestKey)) {
      return this.requestQueue.get(requestKey);
    }

    const requestPromise = this.executeRequest<T>(fullUrl, config);
    this.requestQueue.set(requestKey, requestPromise);

    try {
      return await requestPromise;
    } finally {
      this.requestQueue.delete(requestKey);
    }
  }

  async get<T>(url: string, options: FetchOptions = {}): Promise<T> {
    return this.request<T>(url, { ...options, method: 'GET' });
  }

  async post<T>(url: string, body?: any, options: FetchOptions = {}): Promise<T> {
    return this.request<T>(url, {
      ...options,
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  async getDocument(url: string, options: FetchOptions = {}): Promise<Document> {
    const html = await this.get<string>(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Accept: DOCUMENT_ONLY_ACCEPT,
      },
      responseType: 'text',
    });
    const parser = new DOMParser();
    return parser.parseFromString(html, 'text/html');
  }

  async getJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
    return this.get<T>(url, { ...options, responseType: 'json' });
  }

  async batchRequest<T>(
    requests: Array<{ url: string; config?: RequestConfig }>,
    concurrency: number = 3,
  ): Promise<Array<{ success: boolean; data?: T; error?: string; url: string }>> {
    const results: Array<{ success: boolean; data?: T; error?: string; url: string }> = [];

    for (let i = 0; i < requests.length; i += concurrency) {
      const batch = requests.slice(i, i + concurrency);
      const batchPromises = batch.map(async ({ url, config }) => {
        try {
          const data = await this.request<T>(url, config);
          return { success: true, data, url };
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
            url,
          };
        }
      });

      results.push(...await Promise.all(batchPromises));
    }

    return results;
  }

  clearQueue(): void {
    this.requestQueue.clear();
  }

  getQueueStatus(): { pending: number; urls: string[] } {
    const urls = Array.from(this.requestQueue.keys()).map(key => key.split(':')[1]);
    return {
      pending: this.requestQueue.size,
      urls,
    };
  }

  private async executeRequest<T>(url: string, config: RequestConfig, cfDepth = 0): Promise<T> {
    const {
      method = 'GET',
      headers = {},
      body,
      timeout = this.defaultTimeout,
      retries = this.defaultRetries,
      responseType = 'json',
      referrer,
      maxBodyBytes,
      firstByteTimeoutMs,
      cloudflareAutoVerify,
    } = config;

    const requestHeaders = {
      ...this.defaultHeaders,
      ...headers,
    };

    if (method === 'POST' && body && typeof body === 'string' && !requestHeaders['Content-Type']) {
      requestHeaders['Content-Type'] = 'application/json';
    }

    let lastError: Error = new Error('Request failed');

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        if (this.needsBackgroundFetch(url)) {
          return await this.fetchViaBackground<T>(url, {
            method,
            headers: requestHeaders,
            body,
            timeout,
            responseType,
            referrer,
            ...(typeof maxBodyBytes === 'number' && maxBodyBytes > 0 ? { maxBodyBytes } : {}),
            ...(typeof firstByteTimeoutMs === 'number' && firstByteTimeoutMs > 0 ? { firstByteTimeoutMs } : {}),
            ...(cloudflareAutoVerify === false ? { cloudflareAutoVerify: false } : {}),
          });
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        const response = await fetch(url, {
          method,
          headers: requestHeaders,
          body,
          signal: controller.signal,
          ...(referrer ? { referrer } : {}),
        });

        clearTimeout(timeoutId);

        // 12-11 CF 泛化：挑战页（403/429/503 或 200 的 HTML 挑战页）先静默过验再重发一次；
        // 过验不成时走原有分支，抛什么错、重试几次都与改造前一致
        if (!response.ok) {
          if (cfDepth === 0 && cloudflareAutoVerify !== false && isCloudflareChallengeStatus(response.status)
            && await this.passCloudflareChallenge(response, url)) {
            return await this.executeRequest<T>(url, config, 1);
          }
          throw new NetworkError(
            `HTTP ${response.status}: ${response.statusText}`,
            url,
            response.status,
          );
        }

        if (cfDepth === 0 && cloudflareAutoVerify !== false && responseType !== 'json' && responseType !== 'blob'
          && await this.passCloudflareChallenge(response, url)) {
          return await this.executeRequest<T>(url, config, 1);
        }

        return await this.parseResponse<T>(response, responseType, maxBodyBytes);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('Unknown error');

        if (attempt === retries) {
          break;
        }

        // S1 B2 (cycle-14)：重试延迟对齐 background 侧 host 冷却——旧行为快重试后
        // 仍要入队等冷却到期，墙钟等价但多一次消息往返；重试次数与成功路径不变
        const backoffMs = Math.pow(2, attempt) * 1000;
        const cooldownMs = isNetworkError(lastError) && typeof lastError.cooldownMs === 'number'
          ? lastError.cooldownMs
          : 0;
        await this.delay(Math.max(backoffMs, cooldownMs));
      }
    }

    throw lastError;
  }

  /**
   * 挑战嗅探 + 静默过验。
   * 返回 true 表示「确实是 CF 挑战，且已过验」，调用方应立即重发一次。
   * 只在 HTML 类响应上嗅探（挑战页一定是 HTML），读前 N 字节即取消，不下载整页。
   */
  private async passCloudflareChallenge(response: Response, url: string): Promise<boolean> {
    const contentType = response.headers.get('content-type');
    if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) {
      return false;
    }
    let text: string | null = null;
    try {
      text = await readBodyPrefix(response.clone(), CF_CHALLENGE_SNIFF_BYTES);
    } catch {
      return false;
    }
    if (!isCloudflareChallengeResponse({ status: response.status, text, contentType })) {
      return false;
    }
    try {
      return await ensureCloudflarePassed(url);
    } catch {
      return false;
    }
  }

  private async parseResponse<T>(response: Response, responseType: string, maxBodyBytes = 0): Promise<T> {
    const hasPrefix = typeof maxBodyBytes === 'number' && maxBodyBytes > 0;
    switch (responseType) {
      case 'json':
        return await response.json();
      case 'text':
        return (hasPrefix ? await readBodyPrefix(response, maxBodyBytes) : await response.text()) as unknown as T;
      case 'blob':
        return (await response.blob()) as unknown as T;
      case 'document': {
        const html = hasPrefix ? await readBodyPrefix(response, maxBodyBytes) : await response.text();
        const parser = new DOMParser();
        return parser.parseFromString(html, 'text/html') as unknown as T;
      }
      default:
        return await response.json();
    }
  }

  private resolveUrl(url: string): string {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }
    return `${this.baseUrl.replace(/\/$/, '')}/${url.replace(/^\//, '')}`;
  }

  private getRequestKey(url: string, config: RequestConfig): string {
    const { method = 'GET', body } = config;
    return `${method}:${url}:${body || ''}`;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  private needsBackgroundFetch(url: string): boolean {
    if (typeof chrome === 'undefined' || !chrome.runtime) {
      return false;
    }

    try {
      const urlObj = new URL(url);
      const currentOrigin = window.location.origin;
      return urlObj.origin !== currentOrigin;
    } catch {
      return false;
    }
  }

  private async fetchViaBackground<T>(url: string, options: any): Promise<T> {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        type: 'fetch-external-data',
        url,
        options,
      }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        if (!response) {
          reject(new Error('No response from background script'));
          return;
        }

        if (!response.success) {
          // S1 B2 (cycle-14)：透传 background 侧 host 剩余冷却，供重试延迟对齐
          const cooldownMs = typeof response.cooldownMs === 'number' ? response.cooldownMs : undefined;
          reject(new NetworkError(response.error, url, undefined, cooldownMs));
          return;
        }

        if (typeof response.status === 'number' && response.status >= 400) {
          reject(new NetworkError(`HTTP ${response.status}`, url, response.status));
          return;
        }

        try {
          let data = response.data;

          if (options.responseType === 'document' && typeof data === 'string') {
            const parser = new DOMParser();
            data = parser.parseFromString(data, 'text/html');
          }

          resolve(data as T);
        } catch (error) {
          reject(new Error(`Failed to parse response: ${error instanceof Error ? error.message : 'Unknown error'}`));
        }
      });
    });
  }
}

export const defaultHttpClient = new HttpClient('', {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.5',
  'Accept-Encoding': 'gzip, deflate',
  'DNT': '1',
  'Connection': 'keep-alive',
  'Upgrade-Insecure-Requests': '1',
});

export function createHttpClient(baseUrl: string, headers: Record<string, string> = {}): HttpClient {
  return new HttpClient(baseUrl, headers);
}

export function isNetworkError(error: any): error is NetworkError {
  return error instanceof NetworkError;
}

export function getErrorMessage(error: any): string {
  if (error instanceof NetworkError) {
    return `Network error (${error.statusCode}): ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Unknown error occurred';
}
