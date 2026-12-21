/**
 * @file source.ts
 * @description BTSearch 磁力来源适配器：签名 API 请求构造与 JSON 解析
 * @module features/magnets
 *
 * 注意：btsearch.love 当前域名解析异常/返回 502，适配器完整保留但配置默认关闭，
 * 待域名恢复（或替换 BTSEARCH_BASE_URL）后再在设置中开启。
 */
import type { MagnetResult } from '../../domain/types';
import { detectMagnetQuality, detectMagnetSubtitle } from '../../application/resultMetadata';
import { md5Hex } from '../../../../shared/utils/md5';

export const BTSEARCH_BASE_URL = 'https://btsearch.love';
export const BTSEARCH_SIGN_KEY = 'long2ice';

export type BtsearchSearchParams = {
  keyword: string;
  limit: string;
  offset: string;
  mode: string;
  time: string;
  sort: string;
  sort_type: string;
  size: string;
};

export interface BtsearchApiRequest {
  url: string;
  searchUrl: string;
  headers: Record<string, string>;
}

export function buildBtsearchSearchPageUrl(code: string): string {
  return `${BTSEARCH_BASE_URL}/search?keyword=${encodeURIComponent(code)}`;
}

export function createBtsearchSearchParams(code: string): BtsearchSearchParams {
  return {
    keyword: code,
    limit: '10',
    offset: '0',
    mode: '',
    time: '',
    sort: 'size',
    sort_type: 'desc',
    size: '',
  };
}

export function createBtsearchNonce(random: () => number = Math.random): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let i = 0; i < 8; i += 1) {
    nonce += chars.charAt(Math.floor(random() * chars.length));
  }
  return nonce;
}

/** 签名：timestamp、nonce 与全部查询参数按键名排序后拼接，末尾加 &key=long2ice，再 MD5 转大写 */
export function signBtsearch(
  params: Record<string, string | number>,
  timestamp: string,
  nonce: string,
): string {
  const parts = [
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    ...Object.keys(params).map(key => `${key}=${params[key]}`),
  ];
  return md5Hex(`${parts.sort().join('&')}&key=${BTSEARCH_SIGN_KEY}`).toUpperCase();
}

export function buildBtsearchApiRequest(
  code: string,
  now: number = Date.now(),
  nonce: string = createBtsearchNonce(),
): BtsearchApiRequest {
  const timestamp = Math.floor(now / 1000).toString();
  const params = createBtsearchSearchParams(code);
  const searchUrl = buildBtsearchSearchPageUrl(code);
  const query = new URLSearchParams(params).toString();
  const sign = signBtsearch(params, timestamp, nonce);

  return {
    url: `${BTSEARCH_BASE_URL}/api/search?${query}`,
    searchUrl,
    headers: {
      Accept: 'application/json, text/plain, */*',
      Referer: searchUrl,
      'x-timestamp': timestamp,
      'x-nonce': nonce,
      'x-sign': sign,
    },
  };
}

/** 字节数格式化（B/KB/MB/GB/TB），与参考实现一致 */
export function formatBtsearchSize(bytes: unknown): string {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  const formatted = unitIndex === 0 ? size : size.toFixed(size >= 100 ? 0 : 1);
  return `${formatted} ${units[unitIndex]}`;
}

export function parseBtsearchResponse(text: string, _code?: string): MagnetResult[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('BTSearch 响应不是有效 JSON');
  }
  if (!json || typeof json !== 'object') {
    throw new Error('BTSearch 响应格式异常');
  }

  const payload = json as { data?: unknown };
  const nested = payload.data && typeof payload.data === 'object'
    ? (payload.data as { data?: unknown }).data
    : undefined;
  const rawItems = Array.isArray(payload.data) ? payload.data : (Array.isArray(nested) ? nested : null);
  if (!rawItems) {
    throw new Error('BTSearch 响应缺少结果列表');
  }

  const results: MagnetResult[] = [];
  const seenHashes = new Set<string>();

  rawItems.forEach((raw) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
    const hash = String(item.hash || '')
      .replace(/^magnet:\?xt=urn:btih:/i, '')
      .replace(/[^a-z0-9]/gi, '');
    if (!/^(?:[a-f0-9]{32}|[a-f0-9]{40})$/i.test(hash)) return;
    const normalizedHash = hash.toLowerCase();
    if (seenHashes.has(normalizedHash)) return;
    seenHashes.add(normalizedHash);

    const magnet = `magnet:?xt=urn:btih:${normalizedHash}`;
    const name = cleanBtsearchName(item.name) || magnet;
    const rawSize = Number(item.size);
    const sizeBytes = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0;
    const size = formatBtsearchSize(rawSize);
    const date = String(item.created_at || item.created_time || item.create_time || '')
      .replace('T', ' ')
      .slice(0, 16);

    results.push({
      name,
      magnet,
      size,
      sizeBytes,
      date,
      source: 'BTSearch',
      hasSubtitle: detectMagnetSubtitle(name),
      quality: detectMagnetQuality(name),
    });
  });

  return results;
}

function cleanBtsearchName(value: unknown): string {
  return String(value || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}
