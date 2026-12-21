/**
 * @vitest-environment jsdom
 *
 * @file inlinePlayerHlsSigner.test.ts
 * @description JavRate token：分片/子清单注入、120s 刷新热更新、播放阶段 403 事件
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import Hls from 'hls.js';
import {
  clearHlsSigner,
  installHlsSigner,
  INLINE_PLAYER_PLAYBACK_ERROR_EVENT,
  JAVRATE_TOKEN_REFRESH_MS,
  JAVRATE_TOKEN_GENERATE_URL,
  stripJavrateSignParams,
} from '../../apps/extension/src/features/inlinePlayer/content/hlsSigner';
import type { InlineFetchText } from '../../apps/extension/src/features/inlinePlayer/domain/types';

const SIGNED =
  'https://videocdn.avking.xyz/ssis001/master.m3u8?token=OLD&expires=111&token_path=%2Fssis001%2F';

interface FakeXhr {
  status: number;
  open: ReturnType<typeof vi.fn>;
  addEventListener: (type: string, listener: () => void) => void;
  emit: (type: string) => void;
}

function makeXhr(): FakeXhr {
  const listeners: Record<string, Array<() => void>> = {};
  const xhr: FakeXhr = {
    status: 0,
    open: vi.fn(),
    addEventListener: (type, listener) => {
      (listeners[type] ||= []).push(listener);
    },
    emit: (type) => {
      for (const listener of listeners[type] || []) listener();
    },
  };
  return xhr;
}

function xhrSetup(): (xhr: XMLHttpRequest, url: string) => void {
  const config = Hls.DefaultConfig as { xhrSetup?: (xhr: XMLHttpRequest, url: string) => void };
  if (!config.xhrSetup) throw new Error('xhrSetup not patched');
  return config.xhrSetup;
}

afterEach(() => {
  clearHlsSigner();
  vi.useRealTimers();
});

describe('JavRate hlsSigner', () => {
  it('给绝对分片 URL 与相对分片 URL 都补 token，且保留相对形态', () => {
    installHlsSigner(SIGNED, { fetchText: vi.fn() });
    const setup = xhrSetup();

    const absolute = makeXhr();
    setup(absolute as unknown as XMLHttpRequest, 'https://videocdn.avking.xyz/ssis001/seg0.ts');
    const absoluteUrl = String(absolute.open.mock.calls[0][1]);
    expect(absoluteUrl).toContain('token=OLD');
    expect(absoluteUrl).toContain('expires=111');
    expect(absoluteUrl).toContain('token_path=%2Fssis001%2F');

    const relative = makeXhr();
    setup(relative as unknown as XMLHttpRequest, 'seg1.ts');
    const relativeUrl = String(relative.open.mock.calls[0][1]);
    expect(relativeUrl.startsWith('seg1.ts?')).toBe(true);
    expect(relativeUrl).toContain('token=OLD');

    // 其它域名不注入
    const other = makeXhr();
    setup(other as unknown as XMLHttpRequest, 'https://cdn.example.com/seg0.ts');
    expect(other.open).not.toHaveBeenCalled();
  });

  it('120s 定时重新 POST /api/bunnytoken/generate，新 token 立即用于后续分片', async () => {
    vi.useFakeTimers();
    const fetchText = vi.fn<InlineFetchText>(async () => ({
      ok: true,
      status: 200,
      text: JSON.stringify({
        success: true,
        data: { signedUrl: 'https://videocdn.avking.xyz/ssis001/master.m3u8?token=NEW&expires=222&token_path=%2Fssis001%2F' },
      }),
    }));
    installHlsSigner(SIGNED, { fetchText, refreshMs: JAVRATE_TOKEN_REFRESH_MS });
    expect(fetchText).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(JAVRATE_TOKEN_REFRESH_MS);
    expect(fetchText).toHaveBeenCalledTimes(1);
    const [url, init] = fetchText.mock.calls[0];
    expect(url).toBe(JAVRATE_TOKEN_GENERATE_URL);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ m3u8Url: 'https://videocdn.avking.xyz/ssis001/master.m3u8' });

    const next = makeXhr();
    xhrSetup()(next as unknown as XMLHttpRequest, 'https://v123.avking.xyz/ssis001/seg2.ts');
    const nextUrl = String(next.open.mock.calls[0][1]);
    expect(nextUrl).toContain('token=NEW');
    expect(nextUrl).toContain('expires=222');
  });

  it('刷新失败保留旧 token；卸载/切源后停止刷新', async () => {
    vi.useFakeTimers();
    const fetchText = vi.fn<InlineFetchText>(async () => ({ ok: false, status: 500, text: '' }));
    installHlsSigner(SIGNED, { fetchText, refreshMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    const still = makeXhr();
    xhrSetup()(still as unknown as XMLHttpRequest, 'seg.ts');
    expect(String(still.open.mock.calls[0][1])).toContain('token=OLD');

    clearHlsSigner();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchText).toHaveBeenCalledTimes(1);
  });

  it('播放阶段 403 通过窗口事件抛出（供弹层区分解析失败）', () => {
    installHlsSigner(SIGNED, { fetchText: vi.fn() });
    const events: Array<{ status: number }> = [];
    const listener = (event: Event) => {
      events.push((event as CustomEvent<{ status: number }>).detail);
    };
    window.addEventListener(INLINE_PLAYER_PLAYBACK_ERROR_EVENT, listener);
    try {
      const xhr = makeXhr();
      xhr.status = 403;
      xhrSetup()(xhr as unknown as XMLHttpRequest, 'https://videocdn.avking.xyz/ssis001/seg0.ts');
      xhr.emit('loadend');
      expect(events).toEqual([expect.objectContaining({ status: 403 })]);
    } finally {
      window.removeEventListener(INLINE_PLAYER_PLAYBACK_ERROR_EVENT, listener);
    }
  });

  it('stripJavrateSignParams 只去掉签名三参数', () => {
    expect(stripJavrateSignParams(SIGNED)).toBe('https://videocdn.avking.xyz/ssis001/master.m3u8');
    expect(stripJavrateSignParams('https://x.avking.xyz/a/master.m3u8?foo=1&token=t&expires=1&token_path=%2Fa%2F')).toBe(
      'https://x.avking.xyz/a/master.m3u8?foo=1',
    );
  });
});
