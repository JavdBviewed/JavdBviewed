/**
 * @file siteDataFetchTransport.test.ts
 * @description P7b 生产 fetch 传输层：URL/方法/头/信封逐字断言（对照 Go 端 site_data_planner.go /
 * site_data_bootstrap.go / site_data_streams.go handler；禁止真实网络，fetchImpl 全 mock）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSiteDataFetchTransport } from '../../apps/extension/src/features/siteData/siteDataFetchTransport';
import { buildTransactionsUrl } from '../../apps/extension/src/features/siteData/siteDataMutation';

const BASE = 'https://cloud.example.com';

type FetchCall = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string | null; signal?: AbortSignal } };

function jsonResponse(status: number, bodyText: string) {
  const bytes = new TextEncoder().encode(bodyText);
  return { status, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as Response;
}

function makeTransport(fetchMock: (url: string, init: any) => Promise<any>, token: string | null = 'tok-1') {
  return createSiteDataFetchTransport({
    getCanonicalBaseUrl: async () => BASE,
    getAccessToken: async () => token,
    fetchImpl: fetchMock as unknown as typeof fetch,
  });
}

describe('siteDataFetchTransport（4a §4.2 路由逐字）', () => {
  let calls: FetchCall[] = [];

  beforeEach(() => {
    calls = [];
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('postTransactions：POST 原文透传 + JSON 头 + Bearer，返回 status/bodyBytes', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{"schemaVersion":1}');
    });
    const transport = makeTransport(fetchMock);
    const requestJson = '{"actionId":"a","datasetEpoch":"e","operations":[],"preconditions":[],"schemaVersion":1}';
    const res = await transport.postTransactions(buildTransactionsUrl(BASE), requestJson);
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/transactions');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe(requestJson);
    expect(calls[0].init.headers['Content-Type']).toBe('application/json');
    expect(calls[0].init.headers['Accept']).toBe('application/json');
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok-1');
    expect(res.status).toBe(200);
    expect(new TextDecoder().decode(res.bodyBytes)).toBe('{"schemaVersion":1}');
    expect(res.outcomeUnknown).toBeUndefined();
  });

  it('postBootstrap：URL 逐字 + 空 body（Go 非空 body → 400 body-must-be-empty）', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{"bootstrapId":"b1"}');
    });
    const transport = makeTransport(fetchMock);
    await transport.postBootstrap();
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/bootstrap');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe('');
  });

  it('getBootstrapPage：路径 id 与 pageToken 双 encodeURIComponent（token="<page>-<digest>" 形态）', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{}');
    });
    const transport = makeTransport(fetchMock);
    await transport.getBootstrapPage('a1b2', '12-de%ad beef');
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/bootstrap/a1b2?pageToken=12-de%25ad%20beef');
    expect(calls[0].init.method).toBe('GET');
  });

  it('getChanges：cursor 缺省=不带 query（Go 空 cursor 按 0 处理）；有值逐字 ?cursor=', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{}');
    });
    const transport = makeTransport(fetchMock);
    await transport.getChanges();
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/changes');
    await transport.getChanges('42');
    expect(calls[1].url).toBe('https://cloud.example.com/v1/site-data/changes?cursor=42');
  });

  it('getCapabilities：GET 逐字 URL', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{"schemaVersion":1}');
    });
    const transport = makeTransport(fetchMock);
    const res = await transport.getCapabilities();
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/capabilities');
    expect(res.status).toBe(200);
  });

  it('registerStream：三字段闭集 + JCS 规范键序（对照 site_data_streams.go 闭集校验）', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(200, '{"status":"existing"}');
    });
    const transport = makeTransport(fetchMock);
    await transport.registerStream({ datasetEpoch: 'epoch-A', streamId: '0123456789abcdef0123456789abcdef' });
    expect(calls[0].url).toBe('https://cloud.example.com/v1/site-data/streams');
    expect(calls[0].init.method).toBe('POST');
    // JCS：键按字典序 datasetEpoch < schemaVersion < streamId；无空白。
    expect(calls[0].init.body).toBe('{"datasetEpoch":"epoch-A","schemaVersion":1,"streamId":"0123456789abcdef0123456789abcdef"}');
  });

  it('无会话 token：不携带 Authorization 头（服务端 401 → 上层 auth 分类）', async () => {
    const fetchMock = vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      return jsonResponse(401, '{"message":"site-data-auth-failed"}');
    });
    const transport = makeTransport(fetchMock, null);
    const res = await transport.getCapabilities();
    expect(calls[0].init.headers.Authorization).toBeUndefined();
    expect(res.status).toBe(401);
  });

  it('fetch 抛错（断网）→ status=0 + outcomeUnknown，绝不抛', async () => {
    const transport = makeTransport(async () => { throw new TypeError('Failed to fetch'); });
    const res = await transport.postTransactions(buildTransactionsUrl(BASE), '{}');
    expect(res).toEqual({ status: 0, bodyBytes: new Uint8Array(0), outcomeUnknown: true });
  });

  it('超时 abort → outcomeUnknown', async () => {
    vi.useFakeTimers();
    const fetchMock = (_url: string, init: any) => new Promise<any>((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const transport = createSiteDataFetchTransport({
      getCanonicalBaseUrl: async () => BASE,
      getAccessToken: async () => 't',
      fetchImpl: fetchMock as unknown as typeof fetch,
      timeoutMs: 1000,
    });
    const p = transport.getChanges('1');
    await vi.advanceTimersByTimeAsync(1000);
    const res = await p;
    expect(res.outcomeUnknown).toBe(true);
    expect(res.status).toBe(0);
  });

  it('基址未配置（空串）→ 不发请求，直接 outcomeUnknown', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, '{}'));
    const transport = createSiteDataFetchTransport({
      getCanonicalBaseUrl: async () => '',
      getAccessToken: async () => null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const res = await transport.getCapabilities();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.outcomeUnknown).toBe(true);
  });
});
