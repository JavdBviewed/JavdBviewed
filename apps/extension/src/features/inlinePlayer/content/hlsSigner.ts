/**
 * @file hlsSigner.ts
 * @description JavRate（avking/BunnyCDN）签名 URL 的逐请求 token 注入与定时刷新。
 *              包装层在挂载 MediaPlayer 前改写 hls.js 默认 xhrSetup，从而不改 MediaPlayer 现有用法；
 *              token 约 157s 有效，每 120s 重新 POST /api/bunnytoken/generate 并热更新；
 *              分片/子清单（含相对地址）同样补/换 token，对齐 javbuddy jbAvkingSignUrl。
 *              同时把 hls 请求的 401/403 通过窗口事件抛给弹层，用于区分“播放阶段被拦截”与“解析阶段无源”。
 * @module features/inlinePlayer
 */
import Hls from 'hls.js';
import type { InlineFetchText } from '../domain/types';
import { inlinePlayerFetchText } from '../application/fetchAdapter';
import { extractJavrateSignedUrl } from '../sources/extractors';

/** token 寿命约 157s：120s 刷新一次，防播放中途过期 */
export const JAVRATE_TOKEN_REFRESH_MS = 120_000;
export const JAVRATE_TOKEN_GENERATE_URL = 'https://www.javrate.com/api/bunnytoken/generate';
/** 播放阶段 401/403 事件（detail: { url, status }） */
export const INLINE_PLAYER_PLAYBACK_ERROR_EVENT = 'jdb-ip-playback-error';

interface SignState {
  token: string;
  expires: string;
  tokenPath: string;
  host: string;
  origin: string;
  originalUrl: string;
  fetchText: InlineFetchText;
  timer: ReturnType<typeof setInterval> | null;
}

export interface HlsSignerOptions {
  /** 未签名原始 m3u8（不传则从签名 URL 去掉 token/expires/token_path 还原） */
  originalUrl?: string;
  /** token 刷新请求使用的抓取实现（默认复用 background 代理） */
  fetchText?: InlineFetchText;
  /** 刷新间隔（默认 120s） */
  refreshMs?: number;
}

let state: SignState | null = null;
let originalXhrSetup: ((xhr: XMLHttpRequest, url: string) => void) | undefined;
let patched = false;
let generation = 0;
const hookedXhrs = new WeakSet<XMLHttpRequest>();

interface SignUrlInfo {
  token: string;
  expires: string;
  tokenPath: string;
  host: string;
}

function readSignStateFromUrl(url: string): SignUrlInfo | null {
  try {
    const parsed = new URL(url);
    const token = parsed.searchParams.get('token');
    if (!token) return null;
    return {
      token,
      expires: parsed.searchParams.get('expires') || '',
      tokenPath: parsed.searchParams.get('token_path') || '',
      host: parsed.hostname,
    };
  } catch {
    return null;
  }
}

/** 去掉签名参数，还原用于换 token 的原始 m3u8 地址 */
export function stripJavrateSignParams(signedUrl: string): string {
  try {
    const parsed = new URL(signedUrl);
    parsed.searchParams.delete('token');
    parsed.searchParams.delete('expires');
    parsed.searchParams.delete('token_path');
    return parsed.toString();
  } catch {
    return signedUrl;
  }
}

function isAvkingHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'avking.xyz' || host.endsWith('.avking.xyz');
}

function isSignedHost(hostname: string): boolean {
  if (!state) return false;
  const host = hostname.toLowerCase();
  if (host === state.host.toLowerCase()) return true;
  return isAvkingHost(host);
}

function setSignParams(parsed: URL): void {
  if (!state) return;
  parsed.searchParams.set('token', state.token);
  if (state.expires) parsed.searchParams.set('expires', state.expires);
  if (state.tokenPath) parsed.searchParams.set('token_path', state.tokenPath);
}

/** 相对地址（分片/子清单）沿用相对形态，仅补/换 query 参数 */
function signRelativeUrl(url: string): string {
  try {
    const hashIdx = url.indexOf('#');
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const queryIdx = withoutHash.indexOf('?');
    const pathPart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
    const parsed = new URL(withoutHash || 'x', 'https://x.invalid');
    setSignParams(parsed);
    return `${pathPart}${parsed.search}${hash}`;
  } catch {
    return url;
  }
}

function signRequestUrl(url: string): string {
  if (!state || !state.token) return url;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(url);
  const protocolRelative = !hasScheme && url.startsWith('//');
  if (hasScheme || protocolRelative) {
    try {
      const parsed = new URL(url, protocolRelative ? state.origin : undefined);
      if (!isSignedHost(parsed.hostname)) return url;
      setSignParams(parsed);
      if (hasScheme) return parsed.toString();
      return `//${parsed.host}${parsed.pathname}${parsed.search}`;
    } catch {
      return url;
    }
  }
  // 相对分片/子清单：与当前签名清单同源，直接补/换 token（解决“只给签约 URL 注入、分片漏 token”）
  return signRelativeUrl(url);
}

function readSignState(signedUrl: string, options: HlsSignerOptions): SignState | null {
  const info = readSignStateFromUrl(signedUrl);
  if (!info) return null;
  try {
    const parsed = new URL(signedUrl);
    return {
      ...info,
      origin: parsed.origin,
      originalUrl: options.originalUrl || stripJavrateSignParams(signedUrl),
      fetchText: options.fetchText || inlinePlayerFetchText,
      timer: null,
    };
  } catch {
    return null;
  }
}

async function refreshToken(gen: number, current: SignState): Promise<void> {
  try {
    const res = await current.fetchText(JAVRATE_TOKEN_GENERATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Referer: 'https://www.javrate.com/',
        Origin: 'https://www.javrate.com',
      },
      body: JSON.stringify({ m3u8Url: current.originalUrl }),
      timeoutMs: 8000,
    });
    if (!state || generation !== gen || state !== current) return;
    if (!res.ok) return;
    const signed = extractJavrateSignedUrl(res.text);
    if (!signed) return;
    const parsed = new URL(signed);
    const token = parsed.searchParams.get('token');
    if (!token) return;
    // 热更新：后续 xhrSetup 直接读取最新 token（保留旧值兜底）
    state.token = token;
    state.expires = parsed.searchParams.get('expires') || state.expires;
    state.tokenPath = parsed.searchParams.get('token_path') || state.tokenPath;
  } catch {
    /* generate 失败保留旧 token 到下次 tick */
  }
}

function scheduleRefresh(gen: number, current: SignState, refreshMs: number): void {
  // 只有 JavRate 的 avking/BunnyCDN 签名才走 bunnytoken 刷新，避免误刷其它源的 token 参数
  if (!current.token || refreshMs <= 0 || !isAvkingHost(current.host)) return;
  current.timer = setInterval(() => {
    if (!state || generation !== gen || state !== current) return;
    void refreshToken(gen, current);
  }, refreshMs);
}

function clearStateTimer(): void {
  if (state?.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

function hookPlaybackError(xhr: XMLHttpRequest, url: string): void {
  if (hookedXhrs.has(xhr)) return;
  hookedXhrs.add(xhr);
  xhr.addEventListener('loadend', () => {
    const status = xhr.status || 0;
    if (status !== 401 && status !== 403) return;
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(INLINE_PLAYER_PLAYBACK_ERROR_EVENT, { detail: { url, status } }));
      }
    } catch {
      /* ignore */
    }
  });
}

function ensureXhrSetupPatched(): void {
  if (patched) return;
  const config = Hls.DefaultConfig as { xhrSetup?: (xhr: XMLHttpRequest, url: string) => void };
  originalXhrSetup = config.xhrSetup;
  config.xhrSetup = (xhr, url) => {
    const signed = signRequestUrl(url);
    if (signed !== url) {
      xhr.open('GET', signed, true);
    }
    hookPlaybackError(xhr, signed);
    if (originalXhrSetup) originalXhrSetup(xhr, url);
  };
  patched = true;
}

/** 从签名 m3u8 解析 token，给 hls.js 装逐请求注入（分片也带），并启动 120s 刷新 */
export function installHlsSigner(signedUrl: string, options: HlsSignerOptions = {}): void {
  generation += 1;
  clearStateTimer();
  state = readSignState(signedUrl, options);
  const gen = generation;
  if (state) {
    scheduleRefresh(gen, state, options.refreshMs ?? JAVRATE_TOKEN_REFRESH_MS);
  }
  ensureXhrSetupPatched();
}

/** 关闭播放器/切换源时清 token、停刷新并还原默认配置 */
export function clearHlsSigner(): void {
  generation += 1;
  clearStateTimer();
  state = null;
  if (!patched) return;
  const config = Hls.DefaultConfig as { xhrSetup?: (xhr: XMLHttpRequest, url: string) => void };
  config.xhrSetup = originalXhrSetup;
  originalXhrSetup = undefined;
  patched = false;
}
