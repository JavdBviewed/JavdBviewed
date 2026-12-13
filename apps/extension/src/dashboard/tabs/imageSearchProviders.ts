/**
 * @file imageSearchProviders.ts
 * @description 识图的三个来源：站内（本地番号）、Google Lens、Yandex。
 * @module dashboard/tabs
 *
 * Google Lens / Yandex 的接法照参考项目（Tampermonkey `ImageRecognitionPlugin`）的逻辑：
 * 先把图片变成**可公网访问的 URL**（本地文件先传 Imgur，参考项就是这条链路），
 * 再拼到各站点固定的识图入口上，由浏览器在新标签页打开。
 * 参考实现的两个入口：
 * - `https://lens.google.com/uploadbyurl?url={图片URL}`
 * - `https://yandex.ru/images/search?rpt=imageview&url={图片URL}`
 */

/** 参考项目使用的 Imgur 匿名客户端 ID（只用于图片中转，不带用户身份） */
export const IMGUR_CLIENT_ID = 'd70305e7c3ac5c6';

const LENS_ENDPOINT = 'https://lens.google.com/uploadbyurl';
const YANDEX_ENDPOINT = 'https://yandex.ru/images/search';

export type RemoteSource = 'lens' | 'yandex';

/** 把图片公网地址拼成对应站点的识图入口（与参考项目逐字一致） */
export function buildRemoteSearchUrl(source: RemoteSource, imageUrl: string): string {
  const encoded = encodeURIComponent(imageUrl);
  if (source === 'lens') return `${LENS_ENDPOINT}?url=${encoded}`;
  return `${YANDEX_ENDPOINT}?rpt=imageview&url=${encoded}`;
}

/** dataURL → Blob（上传前要还原二进制） */
export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) throw new Error('无效的 base64 图片数据');
  const mimeType = match[1];
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

export interface UploadResult {
  ok: boolean;
  url?: string;
  error?: string;
}

/**
 * 把图片传到 Imgur 换公网地址；失败返回 ok:false 与原因（调用方据此落「失败」记录，不伪造链接）。
 * `fetchImpl` 可注入，便于单测。
 */
export async function uploadImageForSearch(
  dataUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadResult> {
  try {
    const blob = dataUrlToBlob(dataUrl);
    const form = new FormData();
    form.append('image', blob);
    const response = await fetchImpl('https://api.imgur.com/3/image', {
      method: 'POST',
      headers: { Authorization: `Client-ID ${IMGUR_CLIENT_ID}` },
      body: form,
    });
    const payload = (await response.json()) as {
      success?: boolean;
      data?: { link?: string; error?: string | { message?: string } };
    };
    const link = payload?.data?.link;
    if (payload?.success && typeof link === 'string' && link.length > 0) {
      return { ok: true, url: link };
    }
    const rawError = payload?.data?.error;
    const message = typeof rawError === 'string' ? rawError : rawError?.message;
    return { ok: false, error: message || `上传失败（HTTP ${response.status}）` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '上传失败' };
  }
}
