import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpClient, NetworkError } from './httpClient';

/**
 * S1 B2 (cycle-14)：HttpClient 重试延迟对齐 background 回传的 host 冷却
 * - 旧行为：失败后按 1s/2s/4s 指数退避立即重发，SW 侧仍需等 host 冷却到期（墙钟相同，多消息往返）
 * - 新行为：delay = max(2^n×1s, cooldownMs)；重试次数与成功路径不变
 */

function makeChromeStub(sendMessageImpl: (msg: any, cb: (resp: any) => void) => void) {
  return {
    runtime: {
      lastError: null,
      sendMessage: vi.fn(sendMessageImpl),
    },
  };
}

/** 强制走 background 代理路径（node 环境无真实 window/chrome） */
function forceBackground() {
  vi.stubGlobal('window', { location: { origin: 'https://javdb.com' } });
}

describe('HttpClient S1 B2 (cycle-14)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    forceBackground();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('重试延迟对齐 background 回传的 cooldownMs（不再 1s/2s 提前重发）', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: false, error: 'fetch failed', cooldownMs: 4000 });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    const pending = client.get('https://slow.example.com/data', { retries: 2, timeout: 1000 })
      .catch((e: unknown) => e);

    expect(sendMessage).toHaveBeenCalledTimes(1); // 首次立即发起
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendMessage).toHaveBeenCalledTimes(1); // 旧行为此处已重试
    await vi.advanceTimersByTimeAsync(3000); // t=4000 = max(1s, 4s)
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(sendMessage).toHaveBeenCalledTimes(2); // max(2s, 4s)=4s，未到期
    await vi.advanceTimersByTimeAsync(1); // t=8000
    expect(sendMessage).toHaveBeenCalledTimes(3);

    const err = await pending;
    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).message).toContain('fetch failed');
    expect(sendMessage).toHaveBeenCalledTimes(3); // retries=2 → 共 3 次，次数不变
  });

  it('background 未回传 cooldownMs：保持旧 1s/2s 指数退避', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: false, error: 'x' });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    const pending = client.get('https://slow.example.com/data', { retries: 2, timeout: 1000 })
      .catch((e: unknown) => e);

    expect(sendMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // t=1000
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000); // t=3000
    expect(sendMessage).toHaveBeenCalledTimes(3);
    const err = await pending;
    expect(err).toBeInstanceOf(NetworkError);
  });

  it('成功路径只发一次请求，数据原样返回（不重试）', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: true, data: { ok: 1 }, status: 200 });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    const data = await client.get('https://ok.example.com/data', { timeout: 1000 });
    expect(data).toEqual({ ok: 1 });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('firstByteTimeoutMs 透传到 background 代理请求（maxBodyBytes 共存）', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: true, data: '<html></html>', status: 200 });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    await client.get('https://probe.example.com/page', {
      timeout: 8000,
      retries: 0,
      responseType: 'text',
      maxBodyBytes: 32768,
      firstByteTimeoutMs: 3000,
    });
    const msg = sendMessage.mock.calls[0][0] as any;
    expect(msg.type).toBe('fetch-external-data');
    expect(msg.options.firstByteTimeoutMs).toBe(3000);
    expect(msg.options.maxBodyBytes).toBe(32768);
  });

  it('cloudflareAutoVerify=false 透传到 background 代理请求', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: true, data: '<html></html>', status: 200 });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    await client.get('https://probe.example.com/page', { timeout: 8000, retries: 0, responseType: 'text', cloudflareAutoVerify: false });
    const msg = sendMessage.mock.calls[0][0] as any;
    expect(msg.type).toBe('fetch-external-data');
    expect(msg.options.cloudflareAutoVerify).toBe(false);
  });

  it('未设 firstByteTimeoutMs 时不透传该字段', async () => {
    const sendMessage = vi.fn((_msg: any, cb: (r: any) => void) => {
      cb({ success: true, data: '<html></html>', status: 200 });
    });
    vi.stubGlobal('chrome', makeChromeStub(sendMessage));
    const client = new HttpClient();

    await client.get('https://probe.example.com/page', { timeout: 8000, responseType: 'text' });
    const msg = sendMessage.mock.calls[0][0] as any;
    expect(msg.options).not.toHaveProperty('firstByteTimeoutMs');
  });
});

/**
 * 12-11 CF 泛化：直连路径（同源 fetch）命中挑战页时先静默过验再重发一次。
 * 过验不成时抛错形态与改造前一致（NetworkError + 状态码），重试预算不变。
 */
describe('HttpClient 挑战过验（12-11 CF 泛化）', () => {
  const CHALLENGE_HTML = '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>';
  const REAL_HTML = '<html><body><div class="video-meta">真实内容</div></body></html>';

  function htmlResponse(body: string, status = 200): Response {
    return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }

  function stubChromeWithCf(verified: boolean) {
    const sendMessage = vi.fn((msg: any, cb: (r: any) => void) => {
      if (msg.type === 'CF:autoVerify') {
        cb({ success: verified, verified, reason: verified ? 'verified' : 'timeout' });
        return;
      }
      cb({ success: false, error: 'unexpected message' });
    });
    vi.stubGlobal('chrome', { runtime: { lastError: null, sendMessage } });
    return sendMessage;
  }

  beforeEach(() => {
    // 同源：httpClient 走直连 fetch 路径（background 代理路径由 networkMessageHandlers 覆盖）
    vi.stubGlobal('window', { location: { origin: 'https://same-origin.example.com' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('403 挑战页：过验成功后重发，返回真实内容', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(htmlResponse(CHALLENGE_HTML, 403))
      .mockResolvedValueOnce(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);
    const sendMessage = stubChromeWithCf(true);

    const client = new HttpClient();
    const html = await client.get<string>('https://same-origin.example.com/v/abc', { retries: 0, responseType: 'text' });

    expect(html).toBe(REAL_HTML);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((sendMessage.mock.calls[0][0] as any).type).toBe('CF:autoVerify');
  });

  it('200 的 HTML 挑战页同样过验重发', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(htmlResponse(CHALLENGE_HTML, 200))
      .mockResolvedValueOnce(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);
    stubChromeWithCf(true);

    const client = new HttpClient();
    const html = await client.get<string>('https://same-origin.example.com/v/abc', { retries: 0, responseType: 'text' });

    expect(html).toBe(REAL_HTML);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('过验不成：只发一次，仍按原样抛 NetworkError(403)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(CHALLENGE_HTML, 403));
    vi.stubGlobal('fetch', fetchMock);
    stubChromeWithCf(false);

    const client = new HttpClient();
    const error = await client.get('https://same-origin.example.com/v/abc', { retries: 0, responseType: 'text' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).statusCode).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('调用方传 cloudflareAutoVerify=false：直连命中挑战也不自动过验、只发一次', async () => {
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(CHALLENGE_HTML, 403));
    vi.stubGlobal('fetch', fetchMock);
    const sendMessage = stubChromeWithCf(true);

    const client = new HttpClient();
    const error = await client.get('https://same-origin.example.com/v/abc', {
      retries: 0,
      responseType: 'text',
      cloudflareAutoVerify: false,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).statusCode).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('正常页面不触发过验', async () => {
    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);
    const sendMessage = stubChromeWithCf(true);

    const client = new HttpClient();
    await client.get<string>('https://same-origin.example.com/v/abc', { retries: 0, responseType: 'text' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('JSON 响应即使正文含提示词也不嗅探（不误伤接口）', async () => {
    const body = JSON.stringify({ note: 'Just a moment later' });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const sendMessage = stubChromeWithCf(true);

    const client = new HttpClient();
    const data = await client.getJson<{ note: string }>('https://same-origin.example.com/api/x', { retries: 0 });

    expect(data.note).toBe('Just a moment later');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
