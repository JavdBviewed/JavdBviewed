/**
 * @file errorClassifier.ts
 * @description 预览抓取错误分类器 —— 纯函数，无浏览器 API 依赖
 * @module platform/network
 *
 * 统一 magnets 源退避、onlineAvailability 验证页判定、fc2Breaker 失败分支
 * 原先各自判断的错误口径，业务侧不再自行判定验证页或超时。
 *
 * 判据按顺序检查，先命中先返回：
 * 1. challenge：验证页/盾特征 —— 强标记（只可能出现在挑战页，如 _cf_chl_opt、
 *    cf_chl_prog、cf-browser-verification、orchestrate/chl_page，复用 cloudflareChallenge.ts）
 *    与站点适配侧既有标记（attention required、access denied、forbidden、captcha、
 *    人机验证、验证码、cloudflare）命中即判定；弱标记（just a moment、checking your browser 等）
 *    需辅证：状态码在 403/429/503 档，或正文里没有正常页骨架；状态码 403/429 单独出现也按盾档处理。
 * 2. timeout：HTTP 408/504、AbortError（fetch 超时中断）、或错误文本含 timeout / timed out / 超时。
 * 3. notfound：HTTP 404、或文本含 not found / 404 / no videos found / no results /
 *    nothing found / 没有找到 / 找不到 / 暂无 / 无结果 / 未找到。
 * 4. server：HTTP 5xx（503 仅在正文带盾特征时才算挑战，否则按服务端错误）、
 *    或错误文本含 internal server error / bad gateway / gateway timeout / service unavailable。
 * 5. structure：文本形似 JSON 但解析失败；Content-Type 声明 JSON 但正文是 HTML 形（接口回了错误页）；
 *    或错误文本含 error 字样（错误页兜底）。
 * 6. unknown：其余。
 */

import {
  CF_NORMAL_CONTENT_MARKERS,
  CF_STRONG_CHALLENGE_MARKERS,
  CF_WEAK_CHALLENGE_MARKERS,
} from './cloudflareChallenge';

/** 分类结果：验证页 / 超时 / 无结果 / 服务端错误 / 结构异常 / 未知 */
export type PreviewFetchErrorKind =
  | 'challenge'
  | 'timeout'
  | 'notfound'
  | 'server'
  | 'structure'
  | 'unknown';

/** 分类器输入：错误对象、响应对象或错误文本均可归一为此形状 */
export interface PreviewFetchErrorInput {
  /** HTTP 状态码（未知时不传） */
  status?: number;
  /** 响应正文或正文前缀 */
  text?: string | null;
  /** 响应 Content-Type */
  contentType?: string | null;
  /** 错误文本（Error.message / bgFetchJSON.error） */
  message?: string;
  /** 错误名（AbortError、NetworkError 等） */
  name?: string;
}

/** 站点适配侧既有的验证页标记（u9a9 / sokitty / onlineAvailability 原先各自内联） */
const SITE_CHALLENGE_MARKERS: readonly string[] = [
  'attention required',
  'access denied',
  'forbidden',
  'captcha',
  '人机验证',
  '验证码',
  'cloudflare',
];

/** 超时文本特征 */
const TIMEOUT_PATTERN = /timeout|timed?\s?out|超时/i;

/** 无结果文本特征（与 u9a9 / sokitty / onlineAvailability 既有判定取并集） */
const NOT_FOUND_PATTERN =
  /not\s*found|404|no\s+videos?\s+found|no\s+results?|nothing\s+found|没有找到|找不到|暂无|无结果|未找到/i;

/** 服务端错误文本特征 */
const SERVER_PATTERN = /internal\s+server\s+error|bad\s+gateway|gateway\s+time-?out|service\s+unavailable/i;

/** 各分类的用户可见标签（fc2Breaker 等失败分支在错误文本缺失时使用） */
const KIND_LABELS: Readonly<Record<PreviewFetchErrorKind, string>> = {
  challenge: '访问被拦截（验证页）',
  timeout: '请求超时',
  notfound: '内容不存在',
  server: '服务器错误',
  structure: '响应结构异常',
  unknown: '请求失败',
};

/**
 * 按统一判据分类一次抓取失败的错误来源。
 * @param errOrResp Error / DOMException / NetworkError / 含 status|text|contentType 的对象 / 错误文本字符串
 * @returns 分类结果，调用方按分类决定退避文案或用户可见标签
 */
export function classifyPreviewFetchError(errOrResp: unknown): PreviewFetchErrorKind {
  const input = toInput(errOrResp);
  const { status, text, contentType, message, name } = input;
  const probe = text ?? message ?? '';
  const lowered = probe.toLowerCase();

  // 1. challenge：强标记命中即判定；弱标记需状态码或骨架缺失辅证
  if (SITE_CHALLENGE_MARKERS.some((marker) => lowered.includes(marker))) return 'challenge';
  if (CF_STRONG_CHALLENGE_MARKERS.some((marker) => lowered.includes(marker))) return 'challenge';
  if (CF_WEAK_CHALLENGE_MARKERS.some((marker) => lowered.includes(marker))) {
    const statusBacked = status === 403 || status === 429 || status === 503;
    const lacksSkeleton = !CF_NORMAL_CONTENT_MARKERS.some((marker) => lowered.includes(marker));
    if (statusBacked || lacksSkeleton) return 'challenge';
  }
  if (status === 403 || status === 429) return 'challenge';

  // 2. timeout：状态码档、AbortError 或超时文案
  if (status === 408 || status === 504) return 'timeout';
  if (name === 'AbortError') return 'timeout';
  if (TIMEOUT_PATTERN.test(message ?? '') || TIMEOUT_PATTERN.test(text ?? '')) return 'timeout';

  // 3. notfound：404 或无结果文案
  if (status === 404) return 'notfound';
  if (NOT_FOUND_PATTERN.test(probe)) return 'notfound';

  // 4. server：5xx 或服务端错误文案
  if (typeof status === 'number' && status >= 500) return 'server';
  if (SERVER_PATTERN.test(probe)) return 'server';

  // 5. structure：JSON 形但解析失败、JSON 声明但 HTML 正文、或 error 字样兜底
  if (looksLikeJsonButBroken(probe)) return 'structure';
  if (declaresJsonButHtml(probe, contentType)) return 'structure';
  if (lowered.includes('error')) return 'structure';

  // 6. unknown：其余
  return 'unknown';
}

/** 分类对应的用户可见标签 */
export function describePreviewFetchErrorKind(kind: PreviewFetchErrorKind): string {
  return KIND_LABELS[kind];
}

/** 归一错误对象 / 响应对象 / 字符串为分类输入 */
function toInput(errOrResp: unknown): PreviewFetchErrorInput {
  if (errOrResp === null || errOrResp === undefined) return {};
  if (typeof errOrResp === 'string') return { message: errOrResp };
  if (typeof errOrResp !== 'object') return {};
  const candidate = errOrResp as {
    status?: unknown;
    statusCode?: unknown;
    text?: unknown;
    body?: unknown;
    contentType?: unknown;
    message?: unknown;
    name?: unknown;
  };
  const input: PreviewFetchErrorInput = {};
  const status = pickNumber(candidate.status, candidate.statusCode);
  if (status !== undefined) input.status = status;
  const text = pickString(candidate.text, candidate.body);
  if (text !== undefined) input.text = text;
  const contentType = pickString(candidate.contentType);
  if (contentType !== undefined) input.contentType = contentType;
  const message = pickString(candidate.message);
  if (message !== undefined) input.message = message;
  const name = pickString(candidate.name);
  if (name !== undefined) input.name = name;
  return input;
}

/** 取第一个有限数值 */
function pickNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** 取第一个字符串 */
function pickString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/** 文本以 { 或 [ 开头但无法解析为 JSON */
function looksLikeJsonButBroken(probe: string): boolean {
  const trimmed = probe.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  try {
    JSON.parse(trimmed);
    return false;
  } catch {
    return true;
  }
}

/** Content-Type 声明 JSON 但正文以 < 开头（接口回了 HTML 错误页） */
function declaresJsonButHtml(probe: string, contentType?: string | null): boolean {
  if (!contentType || !/application\/json/i.test(contentType)) return false;
  return probe.trim().startsWith('<');
}