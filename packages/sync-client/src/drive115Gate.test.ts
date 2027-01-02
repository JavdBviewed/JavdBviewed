/**
 * @file drive115Gate.test.ts
 * @description 115 账号级请求闸门 Cloud API 方法：请求路径/方法/鉴权复用/401 刷新重试/取消信号透传
 * @module @javdb/sync-client
 */
import { describe, expect, it } from 'vitest';
import { createApiClient } from './apiClient';
import { SyncHttpError } from './fetchTransport';
import { createMemoryTokenStore } from './memoryTokenStore';
import type { HttpTransport } from './types';

interface RecordedCall {
  method: string;
  path: string;
  body?: unknown;
  token?: string | null;
  hasSignal: boolean;
}

function createRecordingTransport(
  handler?: (call: RecordedCall) => unknown,
): { transport: HttpTransport; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const transport: HttpTransport = {
    async request<T>(opts: {
      method: string;
      path: string;
      body?: unknown;
      token?: string | null;
      signal?: AbortSignal;
    }): Promise<T> {
      const call: RecordedCall = {
        method: opts.method,
        path: opts.path,
        body: opts.body,
        token: opts.token,
        hasSignal: opts.signal !== undefined,
      };
      calls.push(call);
      if (handler) {
        const result = handler(call);
        return result as T;
      }
      return {} as T;
    },
  };
  return { transport, calls };
}

describe('drive115Gate API（Cloud 闸门，复用现有认证通道）', () => {
  it('reserve/report/status/merge 使用约定路径、方法和 Bearer token', async () => {
    const { transport, calls } = createRecordingTransport();
    const tokens = createMemoryTokenStore({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
    const api = createApiClient({ baseUrl: 'http://cloud.test', transport, tokens });

    await api.drive115GateReserve({ accountKey: 'appA:42', bucket: 'file-ops', client: 'extension' });
    await api.drive115GateReport({
      accountKey: 'appA:42',
      bucket: 'file-ops',
      leaseId: 'lease-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    await api.drive115GateStatus('appA:42');
    await api.drive115GateMerge({
      accountKey: 'appA:42',
      state: { cooldownUntil: 123, buckets: { 'file-ops': { retryAt: 120 } } },
    });

    expect(calls).toHaveLength(4);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/v1/drive115/gate/reserve',
      body: { accountKey: 'appA:42', bucket: 'file-ops', client: 'extension' },
      token: 'access-1',
    });
    expect(calls[1]).toMatchObject({
      method: 'POST',
      path: '/v1/drive115/gate/report',
      body: {
        accountKey: 'appA:42',
        bucket: 'file-ops',
        leaseId: 'lease-1',
        ok: false,
        httpStatus: 200,
        code: '770004',
      },
      token: 'access-1',
    });
    expect(calls[2]).toMatchObject({
      method: 'GET',
      path: '/v1/drive115/gate/status?accountKey=appA%3A42',
      token: 'access-1',
    });
    expect(calls[3]).toMatchObject({
      method: 'POST',
      path: '/v1/drive115/gate/merge',
      body: {
        accountKey: 'appA:42',
        state: { cooldownUntil: 123, buckets: { 'file-ops': { retryAt: 120 } } },
      },
      token: 'access-1',
    });
  });

  it('status 只带 accountKey 一个查询参数（C4 拒绝多余参数）', async () => {
    const { transport, calls } = createRecordingTransport();
    const tokens = createMemoryTokenStore({ accessToken: 'access-1' });
    const api = createApiClient({ baseUrl: 'http://cloud.test', transport, tokens });

    await api.drive115GateStatus('openlist:100/测试');

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/v1/drive115/gate/status?accountKey=openlist%3A100%2F%E6%B5%8B%E8%AF%95');
  });

  it('401 触发既有 refresh 并重试一次（不新建第二套认证）', async () => {
    const tokens = createMemoryTokenStore({
      accessToken: 'access-old',
      refreshToken: 'refresh-old',
    });
    let reserveAttempts = 0;
    let refreshCalls = 0;
    const transport: HttpTransport = {
      async request<T>(opts: {
        method: string;
        path: string;
        body?: unknown;
        token?: string | null;
      }): Promise<T> {
        if (opts.path === '/v1/drive115/gate/reserve') {
          reserveAttempts += 1;
          if (opts.token === 'access-old') throw new SyncHttpError(401, 'unauthorized');
          return { allowed: true, leaseId: 'lease-new', now: 5 } as T;
        }
        if (opts.path === '/v1/auth/refresh') {
          refreshCalls += 1;
          return {
            accessToken: 'access-new',
            refreshToken: 'refresh-new',
            userId: 'u1',
            deviceId: 'd1',
          } as T;
        }
        throw new Error(`unexpected path: ${opts.path}`);
      },
    };
    const api = createApiClient({ baseUrl: 'http://cloud.test', transport, tokens });

    const result = await api.drive115GateReserve({ accountKey: 'appA:42', bucket: 'file-ops' });

    expect(result.allowed).toBe(true);
    expect(result.leaseId).toBe('lease-new');
    expect(reserveAttempts).toBe(2);
    expect(refreshCalls).toBe(1);
    expect(await tokens.getAccessToken()).toBe('access-new');
  });

  it('调用方 AbortSignal 透传到 transport（闸门短超时用）', async () => {
    const { transport, calls } = createRecordingTransport();
    const api = createApiClient({
      baseUrl: 'http://cloud.test',
      transport,
      tokens: createMemoryTokenStore({ accessToken: 'access-1' }),
    });
    const controller = new AbortController();
    await api.drive115GateStatus('appA:42', { signal: controller.signal });
    await api.drive115GateReserve(
      { accountKey: 'appA:42', bucket: 'file-ops' },
      { signal: controller.signal },
    );
    expect(calls.every((call) => call.hasSignal)).toBe(true);
  });
});
