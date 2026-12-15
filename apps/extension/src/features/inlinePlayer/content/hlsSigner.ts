/**
 * @file hlsSigner.ts
 * @description JavRate（avking/BunnyCDN）签名 URL 的逐请求 token 注入。
 *              包装层在挂载 MediaPlayer 前改写 hls.js 默认 xhrSetup，从而不改 MediaPlayer 现有用法。
 * @module features/inlinePlayer
 */
import Hls from 'hls.js';

interface SignState {
  token: string;
  expires: string;
  tokenPath: string;
  host: string;
}

let state: SignState | null = null;
let originalXhrSetup: ((xhr: XMLHttpRequest, url: string) => void) | undefined;
let patched = false;

function readSignStateFromUrl(url: string): SignState | null {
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

function signRequestUrl(url: string): string {
  if (!state) return url;
  try {
    const parsed = new URL(url, 'https://x.invalid');
    if (parsed.hostname !== state.host && parsed.hostname.indexOf('avking.xyz') === -1) return url;
  } catch {
    return url;
  }
  try {
    const parsed = new URL(url, 'https://x.invalid');
    parsed.searchParams.set('token', state.token);
    if (state.expires) parsed.searchParams.set('expires', state.expires);
    if (state.tokenPath) parsed.searchParams.set('token_path', state.tokenPath);
    // 相对 URL（分片）保持相对形态，避免把基址写死进请求
    if (/^[a-z]+:\/\//i.test(url)) return parsed.toString();
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

/** 从签名 m3u8 解析 token，并给 hls.js 装逐请求注入 */
export function installHlsSigner(signedUrl: string): void {
  state = readSignStateFromUrl(signedUrl);
  if (!state || patched) return;
  const config = Hls.DefaultConfig as { xhrSetup?: (xhr: XMLHttpRequest, url: string) => void };
  originalXhrSetup = config.xhrSetup;
  config.xhrSetup = (xhr, url) => {
    const signed = signRequestUrl(url);
    if (signed !== url) {
      xhr.open('GET', signed, true);
    }
    if (originalXhrSetup) originalXhrSetup(xhr, url);
  };
  patched = true;
}

/** 关闭播放器/切换源时还原默认配置 */
export function clearHlsSigner(): void {
  state = null;
  if (!patched) return;
  const config = Hls.DefaultConfig as { xhrSetup?: (xhr: XMLHttpRequest, url: string) => void };
  config.xhrSetup = originalXhrSetup;
  originalXhrSetup = undefined;
  patched = false;
}
