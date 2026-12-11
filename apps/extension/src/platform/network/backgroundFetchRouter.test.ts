/**
 * @file backgroundFetchRouter.test.ts
 * @description 代理路由（clientFetch 的 NET:fetchText / NET:fetchJSON）与 CF:autoVerify 消息测试
 * @module platform/network
 *
 * 12-11 CF 泛化：正文判定挑战 → 静默过验 → 原样重发一次；未命中或过验不成时返回结构不变。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerNetProxyRouter } from './backgroundFetchRouter';

const CHALLENGE_HTML = '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>';
const REAL_HTML = '<html><body><div class="video-meta">真实内容</div></body></html>';

type Listener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void;

let listener: Listener | null = null;

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function installChrome(extra: Record<string, unknown> = {}): void {
  vi.stubGlobal('chrome', {
    runtime: {
      lastError: null,
      onMessage: {
        addListener: (fn: Listener) => { listener = fn; },
      },
    },
    ...extra,
  });
}

function send(message: unknown): Promise<any> {
  return new Promise((resolve) => {
    const handled = listener?.(message, {}, resolve);
    if (!handled) resolve(undefined);
  });
}

beforeEach(() => {
  listener = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('registerNetProxyRouter 挑战过验', () => {
  it('NET:fetchText 命中 403 挑战页：过验后重发，返回真实内容', async () => {
    installChrome();
    const ensurePassed = vi.fn(async () => true);
    registerNetProxyRouter({ ensurePassed });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(htmlResponse(CHALLENGE_HTML, 403))
      .mockResolvedValueOnce(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);

    const response = await send({ type: 'NET:fetchText', payload: { url: 'https://proxy-cf.example.com/page' } });

    expect(ensurePassed).toHaveBeenCalledWith('https://proxy-cf.example.com/page');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(response).toMatchObject({ success: true, status: 200, text: REAL_HTML });
  });

  it('过验后的重发补带 cookie；首次请求仍保持 credentials:omit', async () => {
    installChrome();
    registerNetProxyRouter({ ensurePassed: async () => true });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(htmlResponse(CHALLENGE_HTML, 403))
      .mockResolvedValueOnce(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);

    await send({ type: 'NET:fetchText', payload: { url: 'https://proxy-cookie.example.com/page' } });

    const firstInit = fetchMock.mock.calls[0][1] as RequestInit;
    const secondInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(firstInit.credentials).toBe('omit');
    expect(secondInit.credentials).toBe('include');
  });

  it('过验不成：只发一次，挑战页原样返回', async () => {
    installChrome();
    registerNetProxyRouter({ ensurePassed: async () => false });

    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(CHALLENGE_HTML, 403));
    vi.stubGlobal('fetch', fetchMock);

    const response = await send({ type: 'NET:fetchText', payload: { url: 'https://proxy-fail.example.com/page' } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({ success: false, status: 403, text: CHALLENGE_HTML });
  });

  it('NET:fetchJSON 空正文仍是「JSON 解析失败」（行为不变）', async () => {
    installChrome();
    registerNetProxyRouter({ ensurePassed: async () => true });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('', { status: 200, headers: { 'content-type': 'application/json' } }),
    ));

    const response = await send({ type: 'NET:fetchJSON', payload: { url: 'https://proxy-json.example.com/empty' } });

    expect(response).toMatchObject({ success: false, status: 200, error: 'JSON 解析失败' });
  });

  it('正常响应不动用挑战链路', async () => {
    installChrome();
    const ensurePassed = vi.fn(async () => true);
    registerNetProxyRouter({ ensurePassed });

    const fetchMock = vi.fn().mockResolvedValue(htmlResponse(REAL_HTML, 200));
    vi.stubGlobal('fetch', fetchMock);

    const response = await send({ type: 'NET:fetchText', payload: { url: 'https://proxy-normal.example.com/page' } });

    expect(ensurePassed).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response).toMatchObject({ success: true, status: 200, text: REAL_HTML });
  });
});

describe('registerNetProxyRouter CF:autoVerify 消息', () => {
  it('内容脚本请求过验：开后台标签页、探测通过后回报 verified', async () => {
    const remove = vi.fn(async () => undefined);
    installChrome({
      tabs: {
        create: async () => ({ id: 42 }),
        get: (_tabId: number, cb: (tab: { status: string }) => void) => cb({ status: 'complete' }),
        onUpdated: { addListener: () => undefined, removeListener: () => undefined },
        remove,
      },
    });
    registerNetProxyRouter();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(htmlResponse(REAL_HTML, 200)));

    const response = await send({ type: 'CF:autoVerify', payload: { url: 'https://msg-verify.example.com/v/a' } });

    expect(response).toMatchObject({ success: true, verified: true, reason: 'verified' });
    expect(remove).toHaveBeenCalledWith(42);
  });

  it('地址不合法时不发生任何请求', async () => {
    installChrome({
      tabs: {
        create: async () => ({ id: 7 }),
        get: (_tabId: number, cb: (tab: { status: string }) => void) => cb({ status: 'complete' }),
        onUpdated: { addListener: () => undefined, removeListener: () => undefined },
        remove: async () => undefined,
      },
    });
    registerNetProxyRouter();

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await send({ type: 'CF:autoVerify', payload: { url: 'about:blank' } });

    expect(response).toMatchObject({ success: false, verified: false, reason: 'unsupported-url' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});