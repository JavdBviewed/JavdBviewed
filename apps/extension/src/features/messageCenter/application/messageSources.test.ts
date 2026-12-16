/**
 * @file messageSources.test.ts
 * @description 消息来源请求测试：官方 Server 与我的云请求都带扩展版本号
 * @module features/messageCenter
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { buildServerApiUrlMock, loadCloudSettingsMock, loadCloudSessionMock } = vi.hoisted(() => ({
  buildServerApiUrlMock: vi.fn(async (path: string, query?: Record<string, unknown>) => {
    const url = new URL(`https://official.test${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }),
  loadCloudSettingsMock: vi.fn(async () => ({ baseUrl: 'http://cloud.test' })),
  loadCloudSessionMock: vi.fn(async (): Promise<{ accessToken: string } | null> => ({ accessToken: 'cloud-token' })),
}));

vi.mock('../../../platform/network', () => ({
  buildServerApiUrl: buildServerApiUrlMock,
}));

vi.mock('../../cloudSync', () => ({
  loadCloudSettings: loadCloudSettingsMock,
  loadCloudSession: loadCloudSessionMock,
}));

import { buildCloudMessagesUrl, fetchCloudMessages, fetchOfficialMessages } from './messageSources';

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
    };
  }));
}

beforeEach(() => {
  stubChrome(MANIFEST_VERSION);
  stubFetch();
  buildServerApiUrlMock.mockClear();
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
