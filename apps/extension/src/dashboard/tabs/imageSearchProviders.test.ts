import { describe, expect, it, vi } from 'vitest';
import { buildRemoteSearchUrl, dataUrlToBlob, uploadImageForSearch } from './imageSearchProviders';

describe('buildRemoteSearchUrl', () => {
  it('Lens 走 uploadbyurl，图片地址要 encode', () => {
    expect(buildRemoteSearchUrl('lens', 'https://i.imgur.com/a b.png')).toBe(
      'https://lens.google.com/uploadbyurl?url=https%3A%2F%2Fi.imgur.com%2Fa%20b.png',
    );
  });

  it('Yandex 走 imageview 入口', () => {
    expect(buildRemoteSearchUrl('yandex', 'https://i.imgur.com/x.png')).toBe(
      'https://yandex.ru/images/search?rpt=imageview&url=https%3A%2F%2Fi.imgur.com%2Fx.png',
    );
  });
});

describe('dataUrlToBlob', () => {
  it('还原 mime 与内容', () => {
    const blob = dataUrlToBlob('data:image/png;base64,aGVsbG8=');
    expect(blob.type).toBe('image/png');
  });

  it('非法输入抛错', () => {
    expect(() => dataUrlToBlob('not-a-data-url')).toThrow();
  });
});

describe('uploadImageForSearch', () => {
  it('成功时返回链接', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { link: 'https://i.imgur.com/ok.png' } }), { status: 200 }));
    const result = await uploadImageForSearch('data:image/png;base64,aGVsbG8=', fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({ ok: true, url: 'https://i.imgur.com/ok.png' });
  });

  it('失败时返回原因，不伪造链接', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: false, data: { error: 'rate limited' } }), { status: 429 }));
    const result = await uploadImageForSearch('data:image/png;base64,aGVsbG8=', fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(result.url).toBeUndefined();
    expect(result.error).toBe('rate limited');
  });
});
