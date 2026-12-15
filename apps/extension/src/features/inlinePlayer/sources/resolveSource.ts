/**
 * @file resolveSource.ts
 * @description 三源解析适配：抓源站页面（经 background 代理）→ 提取 m3u8 → 返回统一结果
 *              站点身份守卫在提取函数内完成；本层只处理网络与流程。
 * @module features/inlinePlayer
 */
import type {
  InlineFetchText,
  InlineSourceAttempt,
  InlineSourceFailure,
  InlineSourceId,
  InlineSourceSuccess,
} from '../domain/types';
import {
  JAVRATE_REFERER,
  JPTT_REFERER,
  MISSAV_REFERER,
  extractJavrateDetail,
  extractJavrateDetailHref,
  extractJavrateSignedUrl,
  extractJpttM3u8,
  extractMissavM3u8,
  javrateSearchUrl,
  jpttPageUrl,
  missavPageUrl,
} from './extractors';

const PAGE_TIMEOUT_MS = 8000;
const HTML_HEADERS: Record<string, string> = {
  Accept: 'text/html,application/xhtml+xml,*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

async function getPage(
  fetchText: InlineFetchText,
  url: string,
  headers: Record<string, string> = HTML_HEADERS,
): Promise<string | null> {
  const res = await fetchText(url, { method: 'GET', headers, timeoutMs: PAGE_TIMEOUT_MS });
  if (!res.ok || !res.text) return null;
  return res.text;
}

function fail(sourceId: InlineSourceId, reason: string): InlineSourceFailure {
  return { ok: false, sourceId, reason };
}

async function resolveMissav(code: string, fetchText: InlineFetchText): Promise<InlineSourceAttempt> {
  try {
    const first = await getPage(fetchText, missavPageUrl(code), { ...HTML_HEADERS, Referer: MISSAV_REFERER });
    if (first === null) return fail('MISSAV', '页面不可达');
    const extracted = extractMissavM3u8(first, code);
    let m3u8: string | null = null;
    if (typeof extracted === 'string') {
      m3u8 = extracted;
    } else if (extracted && typeof extracted === 'object') {
      const second = await getPage(fetchText, extracted.__next, { ...HTML_HEADERS, Referer: MISSAV_REFERER });
      if (second !== null) {
        const nextExtracted = extractMissavM3u8(second, code, true);
        m3u8 = typeof nextExtracted === 'string' ? nextExtracted : null;
      }
    }
    if (!m3u8) return fail('MISSAV', '页面无直链');
    const success: InlineSourceSuccess = {
      ok: true,
      sourceId: 'MISSAV',
      url: m3u8,
      hasSub: false,
      referer: MISSAV_REFERER,
    };
    return success;
  } catch (error) {
    return fail('MISSAV', error instanceof Error ? error.message : '网络错误');
  }
}

async function resolveJptt(code: string, fetchText: InlineFetchText): Promise<InlineSourceAttempt> {
  try {
    const page = await getPage(fetchText, jpttPageUrl(code), { ...HTML_HEADERS, Referer: JPTT_REFERER });
    if (page === null) return fail('JPTT', '页面不可达');
    const m3u8 = extractJpttM3u8(page, code);
    if (!m3u8) return fail('JPTT', '页面无直链');
    const success: InlineSourceSuccess = {
      ok: true,
      sourceId: 'JPTT',
      url: m3u8,
      hasSub: false,
      referer: JPTT_REFERER,
    };
    return success;
  } catch (error) {
    return fail('JPTT', error instanceof Error ? error.message : '网络错误');
  }
}

async function resolveJavrate(code: string, fetchText: InlineFetchText): Promise<InlineSourceAttempt> {
  try {
    const search = await getPage(fetchText, javrateSearchUrl(code), { ...HTML_HEADERS, Referer: JAVRATE_REFERER });
    if (search === null) return fail('JavRate', '搜索页不可达');
    const detailHref = extractJavrateDetailHref(search);
    if (!detailHref) return fail('JavRate', '搜索无结果');
    const detail = await getPage(fetchText, `https://www.javrate.com${detailHref}`, {
      ...HTML_HEADERS,
      Referer: JAVRATE_REFERER,
    });
    if (detail === null) return fail('JavRate', '详情页不可达');
    const info = extractJavrateDetail(detail, code);
    if (!info) return fail('JavRate', '详情页番号不匹配');
    const signRes = await fetchText('https://www.javrate.com/api/bunnytoken/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: JAVRATE_REFERER },
      body: JSON.stringify({ m3u8Url: info.contentUrl }),
      timeoutMs: PAGE_TIMEOUT_MS,
    });
    if (!signRes.ok) return fail('JavRate', 'token生成失败');
    const signedUrl = extractJavrateSignedUrl(signRes.text);
    if (!signedUrl) return fail('JavRate', 'token生成失败');
    const success: InlineSourceSuccess = {
      ok: true,
      sourceId: 'JavRate',
      url: signedUrl,
      hasSub: info.hasSub,
      referer: JAVRATE_REFERER,
    };
    return success;
  } catch (error) {
    return fail('JavRate', error instanceof Error ? error.message : '网络错误');
  }
}

/** 按源 id 执行解析；任何异常都折成失败结果，不抛出 */
export async function resolveInlineSource(
  sourceId: InlineSourceId,
  code: string,
  fetchText: InlineFetchText,
): Promise<InlineSourceAttempt> {
  if (!code) return fail(sourceId, '空番号');
  if (sourceId === 'MISSAV') return resolveMissav(code, fetchText);
  if (sourceId === 'JPTT') return resolveJptt(code, fetchText);
  return resolveJavrate(code, fetchText);
}
