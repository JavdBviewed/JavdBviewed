/**
 * @file messageSources.test.ts
 * @description 消息来源请求测试：官方 Server 与我的云请求都带扩展版本号
 * @module features/messageCenter
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  buildServerApiUrlMock,
  loadCloudSettingsMock,
  loadCloudSessionMock,
  createExtensionCloudClientMock,
} = vi.hoisted(() => ({
  buildServerApiUrlMock: vi.fn(async (path: string, query?: Record<string, unknown>) => {
    const url = new URL(`https://official.test${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }),
  loadCloudSettingsMock: vi.fn(async () => ({ baseUrl: 'http://cloud.test' })),
  loadCloudSessionMock: vi.fn(async (): Promise<{ accessToken: string } | null> => ({ accessToken: 'cloud-token' })),
  createExtensionCloudClientMock: vi.fn(),
}));

vi.mock('../../../platform/network', () => ({
  buildServerApiUrl: buildServerApiUrlMock,
}));

vi.mock('../../cloudSync', () => ({
  loadCloudSettings: loadCloudSettingsMock,
  loadCloudSession: loadCloudSessionMock,
  createExtensionCloudClient: createExtensionCloudClientMock,
}));

import { createApiClient, createMemoryTokenStore } from '@javdb/sync-client';
import {
  buildCloudMessagesUrl,
  fetchAllMessageSources,
  fetchCloudMessages,
  fetchOfficialMessages,
  resolveSince,
} from './messageSources';

const MANIFEST_VERSION = '9.8.7';

let requested: string[] = [];

function stubChrome(version: string | null): void {
  vi.stubGlobal('chrome', {
    runtime: {
      getManifest: vi.fn(() => (version === null ? {} : { version })),
    },
  });
}

function stubFetch(): void {
  requested = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    requested.push(String(input));
    return {
      ok: true,
      status: 200,
      json: async () => ({ serverRevision: 1, messages: [] }),
      text: async () => JSON.stringify({ serverRevision: 1, messages: [] }),
    };
  }));
}

/** 用真实 ApiClient + 内存 token store 顶替扩展侧客户端，让 401 刷新走真实实现 */
function useRealCloudClient(): void {
  createExtensionCloudClientMock.mockImplementation(async (settings: { baseUrl: string }) => ({
    api: createApiClient({
      baseUrl: settings.baseUrl,
      tokens: createMemoryTokenStore({
        accessToken: 'cloud-token',
        refreshToken: 'refresh-token',
        userId: 'user-1',
        deviceId: 'device-1',
      }),
    }),
    settings,
  }));
}

beforeEach(() => {
  stubChrome(MANIFEST_VERSION);
  stubFetch();
  createExtensionCloudClientMock.mockReset();
  useRealCloudClient();
  buildServerApiUrlMock.mockClear();
  loadCloudSettingsMock.mockClear();
  loadCloudSessionMock.mockClear();
  loadCloudSettingsMock.mockResolvedValue({ baseUrl: 'http://cloud.test' });
  loadCloudSessionMock.mockResolvedValue({ accessToken: 'cloud-token' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('messageSources 版本号参数', () => {
  it('官方来源请求带当前 manifest 版本号', async () => {
    await fetchOfficialMessages();

    expect(requested).toHaveLength(1);
    const url = new URL(requested[0]);
    expect(url.pathname).toBe('/v1/messages');
    expect(url.searchParams.get('since')).toBe('0');
    expect(url.searchParams.get('version')).toBe(MANIFEST_VERSION);
    expect(buildServerApiUrlMock).toHaveBeenCalledWith(
      '/v1/messages',
      expect.objectContaining({ since: 0, version: MANIFEST_VERSION }),
    );
  });

  it('我的云来源请求带当前 manifest 版本号', async () => {
    await fetchCloudMessages();

    expect(requested).toHaveLength(1);
    const url = new URL(requested[0]);
    expect(`${url.origin}${url.pathname}`).toBe('http://cloud.test/v1/messages');
    expect(url.searchParams.get('since')).toBe('0');
    expect(url.searchParams.get('version')).toBe(MANIFEST_VERSION);
  });

  it('buildCloudMessagesUrl 使用显式版本号拼参数', () => {
    expect(buildCloudMessagesUrl('http://cloud.test/', '1.2.3')).toBe(
      'http://cloud.test/v1/messages?since=0&version=1.2.3',
    );
  });

  it('manifest 未提供版本号时不带 version 参数', async () => {
    stubChrome(null);

    await fetchOfficialMessages();
    await fetchCloudMessages();

    expect(requested).toHaveLength(2);
    for (const item of requested) {
      expect(new URL(item).searchParams.get('version')).toBeNull();
    }
  });
});

interface StubResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

function jsonResponse(body: unknown, status = 200): StubResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function remoteMessage(id: string): Record<string, unknown> {
  return {
    id,
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title: `标题-${id}`,
    body: '正文',
    publishedAt: 1_700_000_000_000,
    status: 'active',
  };
}

function stubFetchWith(
  handler: (url: string, init?: RequestInit) => StubResponse,
): void {
  requested = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    requested.push(url);
    return handler(url, init);
  }));
}

describe('messageSources 官方云转发回退', () => {
  it('直连成功时不调用云转发', async () => {
    stubFetchWith(url => {
      if (url.startsWith('https://official.test')) {
        return jsonResponse({ serverRevision: 2, messages: [remoteMessage('o1')] });
      }
      return jsonResponse({}, 500);
    });

    const payload = await fetchOfficialMessages();

    expect(payload.serverRevision).toBe(2);
    expect(requested).toHaveLength(1);
    expect(requested[0]).toContain('https://official.test/v1/messages');
    expect(requested.some(url => url.includes('/v1/official-messages'))).toBe(false);
    expect(loadCloudSettingsMock).not.toHaveBeenCalled();
    expect(loadCloudSessionMock).not.toHaveBeenCalled();
  });

  it('直连异常时走云转发：URL 带 since/version、Bearer 用 cloud token', async () => {
    let relayInit: RequestInit | undefined;
    stubFetchWith((url, init) => {
      if (url.startsWith('https://official.test')) throw new Error('network down');
      if (url.startsWith('http://cloud.test/v1/official-messages')) {
        relayInit = init;
        return jsonResponse({ serverRevision: 5, messages: [remoteMessage('o-relay')] });
      }
      return jsonResponse({}, 500);
    });

    const payload = await fetchOfficialMessages();

    expect(payload.serverRevision).toBe(5);
    expect(payload.messages.map(message => message.id)).toEqual(['o-relay']);
    expect(requested).toHaveLength(2);
    const relayUrl = new URL(requested[1]);
    expect(`${relayUrl.origin}${relayUrl.pathname}`).toBe('http://cloud.test/v1/official-messages');
    expect(relayUrl.searchParams.get('since')).toBe('0');
    expect(relayUrl.searchParams.get('version')).toBe(MANIFEST_VERSION);
    const headers = relayInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer cloud-token');
  });

  it('转发拿到的消息来源仍标 official，不混进我的云', async () => {
    stubFetchWith(url => {
      if (url.startsWith('https://official.test')) return jsonResponse({}, 503);
      if (url.startsWith('http://cloud.test/v1/official-messages')) {
        return jsonResponse({ serverRevision: 6, messages: [remoteMessage('o-relay')] });
      }
      if (url.startsWith('http://cloud.test/v1/messages')) {
        return jsonResponse({ serverRevision: 9, messages: [remoteMessage('c1')] });
      }
      return jsonResponse({}, 404);
    });

    const result = await fetchAllMessageSources();

    expect(result.official.source).toBe('official');
    expect(result.official.status).toBe('ok');
    expect(result.official.payload?.messages.map(message => message.id)).toEqual(['o-relay']);
    expect(result.cloud.source).toBe('cloud');
    expect(result.cloud.status).toBe('ok');
    expect(result.cloud.payload?.messages.map(message => message.id)).toEqual(['c1']);
    expect(requested.some(url => url.includes('/v1/official-messages'))).toBe(true);
  });

  it('直连与转发都失败时官方失败，我的云不受影响', async () => {
    stubFetchWith(url => {
      if (url.startsWith('https://official.test')) return jsonResponse({}, 503);
      if (url.startsWith('http://cloud.test/v1/official-messages')) return jsonResponse({}, 502);
      if (url.startsWith('http://cloud.test/v1/messages')) {
        return jsonResponse({ serverRevision: 9, messages: [remoteMessage('c1')] });
      }
      return jsonResponse({}, 404);
    });

    const result = await fetchAllMessageSources();

    expect(result.official.source).toBe('official');
    expect(result.official.status).toBe('failed');
    expect(result.official.error).toContain('HTTP 503');
    expect(result.cloud.status).toBe('ok');
    expect(result.cloud.payload?.messages.map(message => message.id)).toEqual(['c1']);
    expect(requested.some(url => url.includes('/v1/official-messages'))).toBe(true);
  });
});

describe('resolveSince（增量游标判定）', () => {
  const NOW = new Date('2026-12-16T12:00:00+08:00').getTime();

  it('无游标 / 版本变了 / 距上次全量超 24h / 增量满 20 次 → 走全量', () => {
    expect(resolveSince(undefined, NOW)).toBe(0);
    expect(resolveSince({ revision: 5, version: 'x', lastFullAt: NOW - 1000, incrementalCount: 0 }, NOW)).toBe(0);
    expect(resolveSince({ revision: 5, version: MANIFEST_VERSION, lastFullAt: NOW - 25 * 3600 * 1000, incrementalCount: 1 }, NOW)).toBe(0);
    expect(resolveSince({ revision: 5, version: MANIFEST_VERSION, lastFullAt: NOW - 1000, incrementalCount: 20 }, NOW)).toBe(0);
  });

  it('版本一致且未到对账阈值 → 用上次 revision 做增量', () => {
    expect(resolveSince({ revision: 5, version: MANIFEST_VERSION, lastFullAt: NOW - 1000, incrementalCount: 3 }, NOW)).toBe(5);
  });
});

interface AuthRequestRecord {
  url: string;
  method: string;
  auth?: string;
}

function stubAuthAwareFetch(
  handler: (record: AuthRequestRecord) => StubResponse,
): AuthRequestRecord[] {
  const calls: AuthRequestRecord[] = [];
  requested = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const record: AuthRequestRecord = {
      url,
      method: init?.method ?? 'GET',
      auth: headers.Authorization,
    };
    calls.push(record);
    requested.push(url);
    return handler(record);
  }));
  return calls;
}

const REFRESH_PAIR = {
  accessToken: 'new-token',
  refreshToken: 'new-refresh',
  userId: 'user-1',
  deviceId: 'device-1',
  expiresIn: 3600,
};

describe('messageSources 我的云 401 自动刷新', () => {
  it('401 → 用 refreshToken 换新 accessToken → 用新 token 重试成功', async () => {
    const calls = stubAuthAwareFetch(({ url, auth }) => {
      if (url.includes('/v1/auth/refresh')) return jsonResponse(REFRESH_PAIR);
      if (url.startsWith('http://cloud.test/v1/messages')) {
        if (auth === 'Bearer cloud-token') return jsonResponse({ message: 'token expired' }, 401);
        if (auth === 'Bearer new-token') {
          return jsonResponse({ serverRevision: 7, messages: [remoteMessage('c1')] });
        }
        return jsonResponse({ message: 'unexpected token' }, 403);
      }
      return jsonResponse({}, 404);
    });

    const payload = await fetchCloudMessages();

    expect(payload.serverRevision).toBe(7);
    expect(payload.messages.map(message => message.id)).toEqual(['c1']);
    expect(calls.filter(call => call.url.includes('/v1/auth/refresh'))).toHaveLength(1);
    const messageCalls = calls.filter(call => call.url.startsWith('http://cloud.test/v1/messages'));
    expect(messageCalls.map(call => call.auth)).toEqual(['Bearer cloud-token', 'Bearer new-token']);
  });

  it('刷新失败：不无限重试，直接按来源失败处理', async () => {
    const calls = stubAuthAwareFetch(({ url, auth }) => {
      if (url.includes('/v1/auth/refresh')) return jsonResponse({ message: 'refresh revoked' }, 401);
      if (url.startsWith('http://cloud.test/v1/messages')) {
        return auth === 'Bearer cloud-token'
          ? jsonResponse({ message: 'token expired' }, 401)
          : jsonResponse({ serverRevision: 1, messages: [] });
      }
      return jsonResponse({}, 404);
    });

    await expect(fetchCloudMessages()).rejects.toThrow(/refresh revoked/);
    expect(calls.filter(call => call.url.includes('/v1/auth/refresh'))).toHaveLength(1);
    // 刷新失败后没有拿旧 token 再打一次消息接口
    expect(calls.filter(call => call.url.startsWith('http://cloud.test/v1/messages'))).toHaveLength(1);
  });

  it('非 401 不刷新：直接失败', async () => {
    const calls = stubAuthAwareFetch(({ url }) => {
      if (url.startsWith('http://cloud.test/v1/messages')) return jsonResponse({}, 503);
      return jsonResponse(REFRESH_PAIR);
    });

    await expect(fetchCloudMessages()).rejects.toThrow(/503/);
    expect(calls.some(call => call.url.includes('/v1/auth/refresh'))).toBe(false);
  });

  it('官方云转发 401 → 刷新后重试成功，消息仍归官方来源', async () => {
    const calls = stubAuthAwareFetch(({ url, auth }) => {
      if (url.startsWith('https://official.test')) return jsonResponse({}, 503);
      if (url.includes('/v1/auth/refresh')) return jsonResponse(REFRESH_PAIR);
      if (url.startsWith('http://cloud.test/v1/official-messages')) {
        if (auth === 'Bearer cloud-token') return jsonResponse({ message: 'token expired' }, 401);
        return jsonResponse({ serverRevision: 8, messages: [remoteMessage('o-relay')] });
      }
      return jsonResponse({}, 404);
    });

    const payload = await fetchOfficialMessages();

    expect(payload.serverRevision).toBe(8);
    expect(payload.messages.map(message => message.id)).toEqual(['o-relay']);
    expect(calls.filter(call => call.url.includes('/v1/auth/refresh'))).toHaveLength(1);
  });

  it('一个来源刷新失败不拖累另一个来源', async () => {
    stubAuthAwareFetch(({ url, auth }) => {
      if (url.startsWith('https://official.test')) {
        return jsonResponse({ serverRevision: 3, messages: [remoteMessage('a1')] });
      }
      if (url.includes('/v1/auth/refresh')) return jsonResponse({}, 500);
      if (url.startsWith('http://cloud.test/v1/messages')) {
        return auth === 'Bearer cloud-token'
          ? jsonResponse({ message: 'token expired' }, 401)
          : jsonResponse({ serverRevision: 1, messages: [] });
      }
      return jsonResponse({}, 404);
    });

    const result = await fetchAllMessageSources();

    expect(result.official.status).toBe('ok');
    expect(result.official.payload?.messages.map(message => message.id)).toEqual(['a1']);
    expect(result.cloud.status).toBe('failed');
    expect(result.cloud.error).toContain('500');
  });
});
