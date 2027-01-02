/**
 * @file messageCenterState.test.ts
 * @description 消息中心编排测试：双来源独立失败、缓存回退、已读/未读/删除与撤回清理
 * @module features/messageCenter
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteMessage } from '../domain/types';

const {
  buildServerApiUrlMock,
  loadCloudSettingsMock,
  loadCloudSessionMock,
  createExtensionCloudClientMock,
} = vi.hoisted(() => ({
  buildServerApiUrlMock: vi.fn(async (path: string, query?: Record<string, unknown>) => {
    const since = query && query.since !== undefined ? String(query.since) : '';
    return `https://official.test${path}?since=${since}`;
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
  deleteMessageLocally,
  loadMessageCenterSnapshot,
  markAllMessagesRead,
  markMessageRead,
  markMessageUnread,
  refreshMessageCenter,
} from './messageCenterState';

const NOW = new Date('2026-12-15T12:00:00+08:00').getTime();

function remote(overrides: Partial<RemoteMessage> = {}): RemoteMessage {
  return {
    id: 'm1',
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title: '官方公告',
    body: '正文',
    publishedAt: NOW - 60_000,
    status: 'active',
    ...overrides,
  };
}

let store: Record<string, unknown> = {};

beforeEach(() => {
  store = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        async get(keys: string[]) {
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(store, key)) out[key] = store[key];
          }
          return out;
        },
        async set(payload: Record<string, unknown>) {
          Object.assign(store, payload);
        },
        async remove(keys: string[]) {
          for (const key of keys) delete store[key];
        },
      },
    },
  });
  buildServerApiUrlMock.mockClear();
  loadCloudSettingsMock.mockResolvedValue({ baseUrl: 'http://cloud.test' });
  loadCloudSessionMock.mockResolvedValue({ accessToken: 'cloud-token' });
  createExtensionCloudClientMock.mockReset();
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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 按 URL 返回不同来源的响应；handler 返回 null 表示该请求失败 */
function stubFetch(handler: (url: string) => { ok: boolean; body?: unknown } | null): string[] {
  const requested: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    requested.push(url);
    const result = handler(url);
    if (!result) throw new Error('network down');
    return {
      ok: result.ok,
      status: result.ok ? 200 : 500,
      json: async () => result.body,
      text: async () => JSON.stringify(result.body ?? null),
    };
  }));
  return requested;
}

describe('refreshMessageCenter', () => {
  it('两个来源都成功：合并显示、未读计数按来源，请求带 since=0', async () => {
    const requested = stubFetch((url) => {
      if (url.startsWith('https://official.test')) {
        return { ok: true, body: { serverRevision: 3, messages: [remote({ id: 'a1' })] } };
      }
      if (url.startsWith('http://cloud.test')) {
        return { ok: true, body: { serverRevision: 1, messages: [remote({ id: 'c1', kind: 'cloud', title: '云消息' })] } };
      }
      return null;
    });

    const snapshot = await refreshMessageCenter({ now: NOW });

    expect(snapshot.messages.map(item => item.key)).toEqual(
      expect.arrayContaining(['official:a1', 'cloud:c1']),
    );
    expect(snapshot.unread).toEqual({ total: 2, official: 1, cloud: 1, local: 0 });
    expect(snapshot.sourceStatus).toEqual({ official: 'ok', cloud: 'ok', local: 'ok' });
    expect(snapshot.staleSources).toEqual([]);
    expect(requested.some(url => url.includes('/v1/messages?since=0'))).toBe(true);
    expect(requested.some(url => url === 'http://cloud.test/v1/messages?since=0')).toBe(true);
  });

  it('我的云没连上（无 token）：官方消息照常显示，云记失败且不阻塞', async () => {
    loadCloudSessionMock.mockResolvedValue(null);
    stubFetch(() => ({ ok: true, body: { serverRevision: 1, messages: [remote({ id: 'a1' })] } }));

    const snapshot = await refreshMessageCenter({ now: NOW });

    expect(snapshot.messages.map(item => item.key)).toEqual(['official:a1']);
    expect(snapshot.sourceStatus.official).toBe('ok');
    expect(snapshot.sourceStatus.cloud).toBe('failed');
    expect(snapshot.missingSources).toEqual(['cloud']);
    expect(snapshot.unread.total).toBe(1);
  });

  it('官方挂了、我的云正常：云消息照常显示并给出错误', async () => {
    stubFetch((url) => {
      if (url.startsWith('https://official.test')) return null;
      // 云转发也失败，官方来源才按失败处理
      if (url.includes('/v1/official-messages')) return null;
      return { ok: true, body: { serverRevision: 1, messages: [remote({ id: 'c1', kind: 'cloud' })] } };
    });

    const snapshot = await refreshMessageCenter({ now: NOW });

    expect(snapshot.messages.map(item => item.key)).toEqual(['cloud:c1']);
    expect(snapshot.sourceStatus.official).toBe('failed');
    expect(snapshot.missingSources).toEqual(['official']);
    expect(snapshot.sourceErrors.official).toBeTruthy();
  });

  it('有缓存但本次刷新失败：沿用上次结果并记为 stale', async () => {
    stubFetch((url) => {
      if (url.startsWith('http://cloud.test')) return null;
      return { ok: true, body: { serverRevision: 1, messages: [remote({ id: 'a1' })] } };
    });
    await refreshMessageCenter({ now: NOW });

    stubFetch(() => null);
    const snapshot = await refreshMessageCenter({ now: NOW + 1000 });

    expect(snapshot.messages.map(item => item.key)).toEqual(['official:a1']);
    expect(snapshot.sourceStatus.official).toBe('failed');
    expect(snapshot.staleSources).toEqual(['official']);
    expect(snapshot.hasCache).toBe(true);
  });

  it('二次刷新成功：服务端快照替换本地缓存（撤回 remove 的条目消失）', async () => {
    stubFetch((url) => {
      if (url.startsWith('http://cloud.test')) return null;
      return {
        ok: true,
        body: { serverRevision: 1, messages: [remote({ id: 'a1' }), remote({ id: 'a2', title: '待撤' })] },
      };
    });
    await refreshMessageCenter({ now: NOW });

    stubFetch((url) => {
      if (url.startsWith('http://cloud.test')) return null;
      return {
        ok: true,
        body: {
          serverRevision: 2,
          messages: [remote({ id: 'a1' }), remote({ id: 'a2', title: '待撤', status: 'recalled', recallPolicy: 'remove' })],
        },
      };
    });
    const snapshot = await refreshMessageCenter({ now: NOW + 1000 });

    expect(snapshot.messages.map(item => item.key)).toEqual(['official:a1']);
    expect(snapshot.unread.total).toBe(1);
  });
});

describe('本地已读 / 未读 / 删除', () => {
  beforeEach(async () => {
    stubFetch((url) => {
      if (url.startsWith('http://cloud.test')) return null;
      return {
        ok: true,
        body: {
          serverRevision: 1,
          messages: [remote({ id: 'a1' }), remote({ id: 'a2', title: '第二条' })],
        },
      };
    });
    await refreshMessageCenter({ now: NOW });
  });

  it('标记已读减少未读，标记未读恢复', async () => {
    const read = await markMessageRead('official:a1', NOW);
    expect(read.unread.total).toBe(1);
    expect(read.unread.official).toBe(1);

    const unreadAgain = await markMessageUnread('official:a1', NOW);
    expect(unreadAgain.unread.total).toBe(2);
  });

  it('全部已读清零', async () => {
    const snapshot = await markAllMessagesRead(NOW);
    expect(snapshot.unread).toEqual({ total: 0, official: 0, cloud: 0, local: 0 });
  });

  it('删除本地：条目从列表消失并重算未读', async () => {
    const snapshot = await deleteMessageLocally('official:a1', NOW);
    expect(snapshot.messages.map(item => item.key)).toEqual(['official:a2']);
    expect(snapshot.unread.total).toBe(1);
  });

  it('撤回 remove 时会清掉本地已读记录', async () => {
    await markMessageRead('official:a2', NOW);

    stubFetch((url) => {
      if (url.startsWith('http://cloud.test')) return null;
      return {
        ok: true,
        body: {
          serverRevision: 2,
          messages: [
            remote({ id: 'a1' }),
            remote({ id: 'a2', title: '第二条', status: 'recalled', recallPolicy: 'remove' }),
          ],
        },
      };
    });
    const snapshot = await refreshMessageCenter({ now: NOW + 1000 });

    expect(snapshot.messages.map(item => item.key)).toEqual(['official:a1']);
    expect(Object.prototype.hasOwnProperty.call(snapshot.readKeys, 'official:a2')).toBe(false);
  });

  it('只读本地快照（不联网）仍按缓存与已读记录出数', async () => {
    await markMessageRead('official:a1', NOW);
    vi.stubGlobal('fetch', vi.fn(() => {
      throw new Error('不应联网');
    }));
    const snapshot = await loadMessageCenterSnapshot(NOW);
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.unread.total).toBe(1);
    expect(snapshot.sourceStatus).toEqual({ official: 'unknown', cloud: 'unknown', local: 'ok' });
  });
});

describe('refreshMessageCenter（增量拉取与全量对账）', () => {
  it('首次全量写游标；第二次带 since=上次 revision 且合并缓存不丢旧条目', async () => {
    let call = 0;
    const requested = stubFetch((url) => {
      call += 1;
      if (url.startsWith('https://official.test')) {
        return {
          ok: true,
          body: {
            serverRevision: call === 1 ? 3 : 5,
            messages: call === 1
              ? [remote({ id: 'a1' })]
              : [remote({ id: 'a2', revision: 5 })],
          },
        };
      }
      return { ok: true, body: { serverRevision: 1, messages: [] } };
    });

    await refreshMessageCenter({ now: NOW });
    const snapshot = await refreshMessageCenter({ now: NOW + 1000 });

    expect(requested[0]).toContain('since=0');
    expect(requested.some(url => url.includes('since=3'))).toBe(true);
    expect(snapshot.messages.map(item => item.id)).toEqual(expect.arrayContaining(['a1', 'a2']));
  });

  it('增量满 20 次后触发一次全量对账（since=0），并清掉服务端已硬删的残留', async () => {
    store['message_center_cursor_v1'] = {
      official: { revision: 9, version: '', lastFullAt: NOW - 1000, incrementalCount: 20 },
      cloud: { revision: 1, version: '', lastFullAt: NOW - 1000, incrementalCount: 0 },
    };
    store['message_center_cache_v1'] = {
      official: { revision: 9, messages: [remote({ id: 'stale' })], fetchedAt: NOW - 1000 },
    };
    const requested = stubFetch((url) => {
      if (url.startsWith('https://official.test')) {
        return { ok: true, body: { serverRevision: 10, messages: [remote({ id: 'fresh', revision: 10 })] } };
      }
      return { ok: true, body: { serverRevision: 1, messages: [] } };
    });

    const snapshot = await refreshMessageCenter({ now: NOW });

    expect(requested.some(url => url.includes('since=0'))).toBe(true);
    expect(snapshot.messages.map(item => item.id)).toEqual(['fresh']);
    const cursors = store['message_center_cursor_v1'] as Record<string, { incrementalCount: number }>;
    expect(cursors.official.incrementalCount).toBe(0);
  });
});

