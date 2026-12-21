/**
 * @file resolveSource.ts
 * @description 三源解析适配：抓源站页面（经 background 代理）→ 提取 m3u8 → 返回统一结果
 *              对照 javbuddy 补齐：MISSAV 优先 missav123.com 镜像（失败落 missav.ws）、网络失败重试一次、
 *              Cloudflare/403 复用 platform/network 过验并回退真实标签渲染；JavRate token 接口重试一次。
 * @module features/inlinePlayer
 */
import type {
  InlineFetchText,
  InlineSourceAttempt,
  InlineSourceFailure,
  InlineSourceId,
  InlineSourceSuccess,
} from '../domain/types';
import { ensureCloudflarePassed } from '../../../platform/network/cloudflareAutoVerify';
import { isCloudflareChallengeResponse } from '../../../platform/network/cloudflareChallenge';
import { inlinePlayerFetchHtmlViaTab } from '../application/fetchAdapter';
import {
  JAVRATE_REFERER,
  JPTT_REFERER,
  extractJavrateDetail,
  extractJavrateDetailHref,
  extractJavrateSignedUrl,
  extractJpttM3u8,
  extractMissavM3u8,
  javrateSearchUrl,
  jpttPageUrl,
  missavFallbackPageUrl,
  missavPageUrl,
} from './extractors';

const PAGE_TIMEOUT_MS = 8000;
const RETRY_DELAY_MS = 1500;
const HTML_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};
const JAVRATE_TOKEN_URL = 'https://www.javrate.com/api/bunnytoken/generate';

/** 单源解析可注入项（测试用；生产走默认实现） */
export interface ResolveInlineSourceOptions {
  /** 网络类失败重试延迟（默认 1500ms，对齐 javbuddy） */
  retryDelayMs?: number;
  /** 进入 Cloudflare 过验/真实标签回退时通知外层（用于放宽整体解析预算） */
  onCfFallback?: () => void;
  /** 覆盖 platform/network 后台过验（默认 ensureCloudflarePassed） */
  ensurePassed?: (url: string) => Promise<boolean>;
  /** 覆盖真实标签抓 HTML（默认经 background 消息） */
  fetchViaTab?: (url: string) => Promise<string | null>;
}

interface RawFetchResult {
  ok: boolean;
  status: number;
  text: string;
}

type Classified =
  | { ok: true }
  | { ok: false; reason: string; retryable: boolean; cfBlocked: boolean };

type PageResult = { ok: true; text: string } | { ok: false; reason: string };

function fail(sourceId: InlineSourceId, reason: string): InlineSourceFailure {
  return { ok: false, sourceId, reason };
}

function success(
  sourceId: InlineSourceId,
  url: string,
  referer: string,
  hasSub = false,
): InlineSourceSuccess {
  return { ok: true, sourceId, url, hasSub, referer };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 源站页面请求头：Referer/Origin 都按目标页 origin 带（background 代理允许 Referer） */
function pageHeadersFor(url: string, referer?: string): Record<string, string> {
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    /* ignore */
  }
  const headers: Record<string, string> = { ...HTML_HEADERS };
  if (referer) {
    headers.Referer = referer;
    try {
      headers.Origin = new URL(referer).origin;
    } catch {
      /* ignore */
    }
  } else if (origin) {
    headers.Referer = `${origin}/`;
    headers.Origin = origin;
  }
  return headers;
}

async function fetchOnce(
  fetchText: InlineFetchText,
  url: string,
  headers: Record<string, string>,
): Promise<{ raw: RawFetchResult; thrown: boolean }> {
  try {
    const res = await fetchText(url, { method: 'GET', headers, timeoutMs: PAGE_TIMEOUT_MS });
    return {
      raw: { ok: Boolean(res.ok), status: Number(res.status) || 0, text: res.text || '' },
      thrown: false,
    };
  } catch {
    return { raw: { ok: false, status: 0, text: '' }, thrown: true };
  }
}

function classifyAttempt(input: { raw: RawFetchResult; thrown: boolean }): Classified {
  const { raw, thrown } = input;
  if (thrown || raw.status === 0) {
    return { ok: false, reason: '页面不可达', retryable: true, cfBlocked: false };
  }
  const text = raw.text || '';
  // Cloudflare 挑战正文优先于状态码判断（有的挑战页回 200）
  if (isCloudflareChallengeResponse({ status: raw.status, text, contentType: 'text/html' })) {
    return { ok: false, reason: 'Cloudflare 验证拦截', retryable: false, cfBlocked: true };
  }
  if (raw.status === 403) {
    return { ok: false, reason: 'HTTP 403', retryable: false, cfBlocked: true };
  }
  if (!raw.ok) {
    return { ok: false, reason: `HTTP ${raw.status}`, retryable: true, cfBlocked: false };
  }
  if (!text) {
    return { ok: false, reason: '空响应', retryable: false, cfBlocked: false };
  }
  return { ok: true };
}

/**
 * Cloudflare/403 恢复：先用现有 platform/network 后台过验（复用隐藏标签 + cookie 重发），
 * 仍被拦时回退真实标签渲染抓 HTML（对齐 javbuddy GM_CF_FETCH）。
 */
async function recoverFromCf(
  fetchText: InlineFetchText,
  url: string,
  headers: Record<string, string>,
  initial: Extract<Classified, { ok: false }>,
  options: ResolveInlineSourceOptions,
): Promise<PageResult> {
  let latest = initial;
  try {
    options.onCfFallback?.();
  } catch {
    /* 回调异常不影响解析 */
  }

  const ensurePassed = options.ensurePassed ?? ensureCloudflarePassed;
  let passed = false;
  try {
    passed = await ensurePassed(url);
  } catch {
    passed = false;
  }
  if (passed) {
    const retried = await fetchOnce(fetchText, url, headers);
    const classified = classifyAttempt(retried);
    if (classified.ok) return { ok: true, text: retried.raw.text };
    latest = classified;
    // 过验后又变回普通网络/HTTP 失败：补一次普通重试
    if (!classified.cfBlocked && classified.retryable) {
      const waitMs = options.retryDelayMs ?? RETRY_DELAY_MS;
      if (waitMs > 0) await delay(waitMs);
      const again = await fetchOnce(fetchText, url, headers);
      const againClassified = classifyAttempt(again);
      if (againClassified.ok) return { ok: true, text: again.raw.text };
      latest = againClassified;
    }
  }

  const fetchViaTab = options.fetchViaTab ?? inlinePlayerFetchHtmlViaTab;
  let html: string | null = null;
  try {
    html = await fetchViaTab(url);
  } catch {
    html = null;
  }
  if (html && !isCloudflareChallengeResponse({ status: 200, text: html, contentType: 'text/html' })) {
    return { ok: true, text: html };
  }
  return { ok: false, reason: latest.reason };
}

/** 抓页面：网络/HTTP 失败重试一次；Cloudflare/403 走过验 + 真实标签回退 */
async function getPage(
  fetchText: InlineFetchText,
  url: string,
  headers: Record<string, string>,
  options: ResolveInlineSourceOptions,
): Promise<PageResult> {
  const first = await fetchOnce(fetchText, url, headers);
  let classified = classifyAttempt(first);
  if (classified.ok) return { ok: true, text: first.raw.text };
  if (classified.cfBlocked) return recoverFromCf(fetchText, url, headers, classified, options);
  if (!classified.retryable) return { ok: false, reason: classified.reason };

  const waitMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  if (waitMs > 0) await delay(waitMs);
  const retried = await fetchOnce(fetchText, url, headers);
  classified = classifyAttempt(retried);
  if (classified.ok) return { ok: true, text: retried.raw.text };
  if (classified.cfBlocked) return recoverFromCf(fetchText, url, headers, classified, options);
  return { ok: false, reason: classified.reason };
}

function combineReasons(reasons: readonly string[]): string {
  if (reasons.length === 0) return '页面无直链';
  const unique = Array.from(new Set(reasons));
  if (unique.length === 1) return unique[0];
  return unique.join('；备用 ');
}

function stageReason(prefix: string, reason: string): string {
  if (reason === '页面不可达') return `${prefix}不可达`;
  if (reason === 'Cloudflare 验证拦截') return `${prefix}被 Cloudflare 拦截`;
  if (reason.startsWith('HTTP ')) return `${prefix} ${reason}`;
  return `${prefix}${reason}`;
}

async function resolveMissav(
  code: string,
  fetchText: InlineFetchText,
  options: ResolveInlineSourceOptions,
): Promise<InlineSourceAttempt> {
  try {
    const candidates = [
      { pageUrl: missavPageUrl(code), failReason: '' },
      { pageUrl: missavFallbackPageUrl(code), failReason: '' },
    ];
    for (const candidate of candidates) {
      const headers = pageHeadersFor(candidate.pageUrl);
      const first = await getPage(fetchText, candidate.pageUrl, headers, options);
      if (!first.ok) {
        candidate.failReason = first.reason;
        continue;
      }
      const extracted = extractMissavM3u8(first.text, code);
      let m3u8: string | null = null;
      let reason = '页面无直链';
      let refererOrigin = new URL(candidate.pageUrl).origin;
      if (typeof extracted === 'string') {
        m3u8 = extracted;
      } else if (extracted && typeof extracted === 'object') {
        // FC2 两跳：搜索页 → 详情页（跨 missav.ws / missav123.com 时按目标 origin 重新带 Referer）
        const nextUrl = extracted.__next;
        const second = await getPage(fetchText, nextUrl, pageHeadersFor(nextUrl), options);
        if (!second.ok) {
          reason = second.reason;
        } else {
          const nextExtracted = extractMissavM3u8(second.text, code, true);
          m3u8 = typeof nextExtracted === 'string' ? nextExtracted : null;
          if (m3u8) refererOrigin = new URL(nextUrl).origin;
        }
      }
      if (m3u8) {
        return success('MISSAV', m3u8, `${refererOrigin}/`);
      }
      candidate.failReason = reason;
    }
    return fail('MISSAV', combineReasons(candidates.map((c) => c.failReason || '页面无直链')));
  } catch (error) {
    return fail('MISSAV', error instanceof Error ? error.message : '网络错误');
  }
}

async function resolveJptt(
  code: string,
  fetchText: InlineFetchText,
  options: ResolveInlineSourceOptions,
): Promise<InlineSourceAttempt> {
  try {
    const pageUrl = jpttPageUrl(code);
    const page = await getPage(fetchText, pageUrl, pageHeadersFor(pageUrl, JPTT_REFERER), options);
    if (!page.ok) return fail('JPTT', page.reason);
    const m3u8 = extractJpttM3u8(page.text, code);
    if (!m3u8) return fail('JPTT', '页面无直链');
    return success('JPTT', m3u8, JPTT_REFERER);
  } catch (error) {
    return fail('JPTT', error instanceof Error ? error.message : '网络错误');
  }
}

async function generateJavrateSignedUrl(
  fetchText: InlineFetchText,
  contentUrl: string,
  options: ResolveInlineSourceOptions,
): Promise<string | null> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Referer: JAVRATE_REFERER,
    Origin: 'https://www.javrate.com',
  };
  const body = JSON.stringify({ m3u8Url: contentUrl });
  const attempt = async (): Promise<string | null> => {
    try {
      const res = await fetchText(JAVRATE_TOKEN_URL, {
        method: 'POST',
        headers,
        body,
        timeoutMs: PAGE_TIMEOUT_MS,
      });
      if (!res.ok) return null;
      return extractJavrateSignedUrl(res.text);
    } catch {
      return null;
    }
  };
  const first = await attempt();
  if (first) return first;
  const waitMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  if (waitMs > 0) await delay(waitMs);
  return attempt();
}

async function resolveJavrate(
  code: string,
  fetchText: InlineFetchText,
  options: ResolveInlineSourceOptions,
): Promise<InlineSourceAttempt> {
  try {
    const searchUrl = javrateSearchUrl(code);
    const search = await getPage(fetchText, searchUrl, pageHeadersFor(searchUrl, JAVRATE_REFERER), options);
    if (!search.ok) return fail('JavRate', stageReason('搜索页', search.reason));
    const detailHref = extractJavrateDetailHref(search.text);
    if (!detailHref) return fail('JavRate', '搜索无结果');
    const detailUrl = `https://www.javrate.com${detailHref}`;
    const detail = await getPage(fetchText, detailUrl, pageHeadersFor(detailUrl, JAVRATE_REFERER), options);
    if (!detail.ok) return fail('JavRate', stageReason('详情页', detail.reason));
    const info = extractJavrateDetail(detail.text, code);
    if (!info) return fail('JavRate', '详情页番号不匹配');
    const signedUrl = await generateJavrateSignedUrl(fetchText, info.contentUrl, options);
    if (!signedUrl) return fail('JavRate', 'token生成失败');
    return {
      ...success('JavRate', signedUrl, JAVRATE_REFERER, info.hasSub),
      signSourceUrl: info.contentUrl,
    };
  } catch (error) {
    return fail('JavRate', error instanceof Error ? error.message : '网络错误');
  }
}

/** 按源 id 执行解析；任何异常都折成失败结果，不抛出 */
export async function resolveInlineSource(
  sourceId: InlineSourceId,
  code: string,
  fetchText: InlineFetchText,
  options: ResolveInlineSourceOptions = {},
): Promise<InlineSourceAttempt> {
  if (!code) return fail(sourceId, '空番号');
  if (sourceId === 'MISSAV') return resolveMissav(code, fetchText, options);
  if (sourceId === 'JPTT') return resolveJptt(code, fetchText, options);
  return resolveJavrate(code, fetchText, options);
}
