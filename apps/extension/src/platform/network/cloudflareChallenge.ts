/**
 * @file cloudflareChallenge.ts
 * @description Cloudflare 挑战响应识别 —— 纯函数，无浏览器 API 依赖
 * @module platform/network
 *
 * 泛化自 records 刷新链路的 isCloudflareChallenge，但判断口径分强弱两档：
 * - 强标记（只可能出现在挑战页）命中即判定挑战，不看状态码；
 * - 弱标记需要辅证：状态码在挑战常见档（403/429/503），或页面上看不到正常骨架。
 * 页面里正常引用「Just a moment」之类文案、或表单自带的 cf-turnstile 组件，不该被当成挑战。
 */

/** 只有挑战页才会出现的强标记（小写比较） */
export const CF_STRONG_CHALLENGE_MARKERS: readonly string[] = [
  '_cf_chl_opt',
  'cf-chl-opt',
  'cf_chl_prog',
  'cf-chl-prog',
  'cf-browser-verification',
  'cf-challenge-running',
  'orchestrate/chl_page',
];

/** 弱标记：正常页面也可能出现（文案、第三方表单组件），需辅证 */
export const CF_WEAK_CHALLENGE_MARKERS: readonly string[] = [
  'cf-turnstile',
  'challenge-form',
  'just a moment',
  'checking your browser',
  'verify you are human',
  'enable javascript and cookies to continue',
  '正在检查您的浏览器',
  '验证您是真人',
];

/** 正常页面骨架：命中即认为不是挑战页（弱标记的否决证据） */
export const CF_NORMAL_CONTENT_MARKERS: readonly string[] = [
  'video-meta',
  'video-detail',
  'movie-list',
  'panel-block',
  '<article',
  '<main',
];

/** 挑战常见状态码 */
export const CF_CHALLENGE_STATUSES: readonly number[] = [403, 429, 503];

/** 响应体嗅探上限：挑战页远小于此，读前缀足够判定，不下载整页 */
export const CF_CHALLENGE_SNIFF_BYTES = 8192;

/** 挑战响应嗅探入参 */
export interface CloudflareChallengeInput {
  /** HTTP 状态码（未知时不要传） */
  status?: number;
  /** 响应正文（或正文前缀） */
  text?: string | null;
  /** 响应 Content-Type（缺省按 HTML 处理） */
  contentType?: string | null;
}

/** 正文是否为 Cloudflare 挑战页 */
export function isCloudflareChallengeText(text?: string | null, status?: number): boolean {
  if (!text) return false;
  const lowered = text.toLowerCase();
  if (CF_STRONG_CHALLENGE_MARKERS.some(marker => lowered.includes(marker))) {
    return true;
  }
  if (!CF_WEAK_CHALLENGE_MARKERS.some(marker => lowered.includes(marker))) {
    return false;
  }
  if (typeof status === 'number' && CF_CHALLENGE_STATUSES.includes(status)) {
    return true;
  }
  return !CF_NORMAL_CONTENT_MARKERS.some(marker => lowered.includes(marker));
}

/** 响应是否为 Cloudflare 挑战（只在 HTML 类响应上判定，避免误伤 JSON 接口） */
export function isCloudflareChallengeResponse(input: CloudflareChallengeInput): boolean {
  const { status, text, contentType } = input;
  if (!text) return false;
  const htmlLike = !contentType || /text\/html|application\/xhtml/i.test(contentType);
  if (!htmlLike) return false;
  return isCloudflareChallengeText(text, status);
}

/** 状态码是否落在挑战常见档（供调用方决定要不要嗅探正文） */
export function isCloudflareChallengeStatus(status: number | undefined): boolean {
  return typeof status === 'number' && CF_CHALLENGE_STATUSES.includes(status);
}