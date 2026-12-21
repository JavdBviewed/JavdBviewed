/**
 * @file extractors.ts
 * @description 三源页面 → m3u8 的纯解析函数与站点 URL 模板（无网络依赖，便于单测）
 *              移植自 javbuddy：jbMissavExtractM3u8 / jbMissavExtractM3u8Fc2 / jptt 提取 / JavRate JSON-LD
 * @module features/inlinePlayer
 */
import { pageCodeOk } from '../domain/pageGuard';

/** MISSAV 镜像域：GM/后台直连不吃 CF 盾且快一个量级，优先使用 */
export const MISSAV_MIRROR_ORIGIN = 'https://missav123.com';
/** MISSAV 本域：镜像失败后的回落地址 */
export const MISSAV_FALLBACK_ORIGIN = 'https://missav.ws';

function missavFc2SearchUrl(origin: string, code: string): string {
  return `${origin}/cn/search/${encodeURIComponent(
    code.toUpperCase().replace(/^FC2[-_]?(PPV[-_]?)?/i, 'FC2-PPV-'),
  )}`;
}

/** MISSAV 详情页地址（优先 missav123.com 镜像；标准番号直链，FC2 走站内搜索两跳） */
export function missavPageUrl(code: string): string {
  if (/^FC2[-_]?/i.test(code)) return missavFc2SearchUrl(MISSAV_MIRROR_ORIGIN, code);
  return `${MISSAV_MIRROR_ORIGIN}/cn/${String(code).toLowerCase()}/`;
}

/** MISSAV 本域兜底地址（镜像失败后使用） */
export function missavFallbackPageUrl(code: string): string {
  if (/^FC2[-_]?/i.test(code)) return missavFc2SearchUrl(MISSAV_FALLBACK_ORIGIN, code);
  return `${MISSAV_FALLBACK_ORIGIN}/${code}/`;
}

/** 按优先级返回 MISSAV 页面地址：镜像在前，本域在后 */
export function missavPageUrls(code: string): string[] {
  return [missavPageUrl(code), missavFallbackPageUrl(code)];
}

/** 兼容旧导出：MISSAV 本域 Referer */
export const MISSAV_REFERER = 'https://missav.ws/';
/** MISSAV 镜像域 Referer */
export const MISSAV_MIRROR_REFERER = 'https://missav123.com/';

/**
 * 从 MISSAV 页面提取 m3u8；FC2 首跳（搜索页）返回 `{ __next }` 指向详情页，
 * 由调用方补跳一次后以 isNext=true 再提取。
 */
export function extractMissavM3u8(
  html: string,
  code: string,
  isNext = false,
): string | { __next: string } | null {
  const text = String(html || '');
  if (isNext) {
    return extractMissavDetail(text, code);
  }
  if (!/^FC2[-_]?/i.test(code)) {
    return extractMissavDetail(text, code);
  }
  const digits = code.toUpperCase().match(/(\d{4,10})\s*$/);
  if (!digits) return null;
  const re = /href="https?:\/\/(missav\.ws|missav123\.com)\/((?:dm\d+\/)?(?:cn\/)?fc2-ppv-(\d+))"/gi;
  let match: RegExpExecArray | null = re.exec(text);
  while (match) {
    if (parseInt(match[3], 10) === parseInt(digits[1], 10)) {
      return { __next: `https://${match[1]}/${match[2]}` };
    }
    match = re.exec(text);
  }
  return null;
}

function extractMissavDetail(html: string, code: string): string | null {
  // 下架片页面带「库存不足」却挂替代视频 m3u8 → 直接判无资源，落到下一个源
  if (/<title>[^<]{0,160}(库存不足|在庫切れ|out\s*of\s*stock)/i.test(html)) return null;
  if (code && !pageCodeOk(html, code, true)) return null;
  const surrit = html.match(/https?:\/\/[a-z0-9-]+\.surrit\.com\/[a-z0-9-]+\/playlist\.m3u8/);
  if (surrit) return surrit[0];
  const generic = html.match(/https?:\/\/[^\s'"\\]+\.m3u8[^\s'"\\]*/);
  if (generic) return generic[0];
  // eval(function(p,a,c,k,e,d){...}) packer 解码
  const evalPattern = /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('((?:\\.|[^'])+)',\s*(\d+),\s*(\d+),\s*'([^']+)'\.split\('\|'\)/;
  const pack = html.match(evalPattern);
  if (pack) {
    const encoded = pack[1].replace(/\\'/g, "'");
    const base = parseInt(pack[2], 10);
    const keys = pack[4].split('|');
    let decoded = encoded;
    for (let i = keys.length - 1; i >= 0; i--) {
      decoded = decoded.replace(new RegExp(`\\b${i.toString(base)}\\b`, 'g'), keys[i] || i.toString(base));
    }
    const hit = decoded.match(/https?:\/\/[^\s'"\\]+\.m3u8/);
    if (hit) return hit[0];
  }
  return null;
}

/** JPTT 详情页地址 */
export function jpttPageUrl(code: string): string {
  return `https://jptt.tv/video/${code}/`;
}

export const JPTT_REFERER = 'https://jptt.tv/';

/** JPTT 详情页 `<source src="//cdn...index.m3u8">` 明文直链提取 */
export function extractJpttM3u8(html: string, code: string): string | null {
  const text = String(html || '');
  if (code && !pageCodeOk(text, code, true)) return null;
  const match = text.match(/<source[^>]+src="((?:https?:)?\/\/[^"\s]+\.m3u8[^"\s]*)"/i);
  if (!match) return null;
  const url = match[1];
  return url.startsWith('//') ? `https:${url}` : url;
}

/** JavRate 搜索页 / 详情页地址 */
export function javrateSearchUrl(code: string): string {
  return `https://www.javrate.com/search/${encodeURIComponent(code.toLowerCase())}`;
}

export const JAVRATE_REFERER = 'https://www.javrate.com/';

export function extractJavrateDetailHref(html: string): string | null {
  const match = String(html || '').match(/href="(\/movie\/detail\/[a-z0-9-]+\.html)"/i);
  return match ? match[1] : null;
}

export interface JavrateDetailInfo {
  /** 明文 m3u8（尚未签名） */
  contentUrl: string;
  hasSub: boolean;
}

/** JavRate 详情页 JSON-LD：contentUrl + subtitleLanguage（番号不匹配直接判否防错片） */
export function extractJavrateDetail(html: string, code: string): JavrateDetailInfo | null {
  const text = String(html || '');
  const titleMatch = text.match(/<title>([^<]*)<\/title>/i);
  if (!titleMatch || titleMatch[1].toUpperCase().indexOf(String(code).toUpperCase()) === -1) {
    return null;
  }
  const urlMatch = text.match(/"contentUrl":\s*"([^"]+?\.m3u8[^"]*)"/);
  if (!urlMatch) return null;
  const subMatch = text.match(/"subtitleLanguage":\s*"([^"]*)"/);
  return {
    contentUrl: urlMatch[1],
    hasSub: Boolean(subMatch && /zh/i.test(subMatch[1])),
  };
}

/** 从签名接口返回体取 signedUrl（契约：{ success, data: { signedUrl } }） */
export function extractJavrateSignedUrl(body: string): string | null {
  try {
    const json = JSON.parse(body);
    if (json && json.success && json.data && json.data.signedUrl) {
      return String(json.data.signedUrl);
    }
  } catch {
    /* ignore */
  }
  return null;
}
