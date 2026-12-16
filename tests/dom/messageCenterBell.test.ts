/**
 * @file messageCenterBell.test.ts
 * @description 消息中心铃铛 DOM 测试：跨标签页 storage 变更后角标更新、无关键不触发重绘、销毁摘监听
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createExtensionCloudClientMock } = vi.hoisted(() => ({
  createExtensionCloudClientMock: vi.fn(),
}));

vi.mock('../../apps/extension/src/features/cloudSync', () => ({
  loadCloudSettings: vi.fn(async () => ({ baseUrl: 'http://cloud.test' })),
  loadCloudSession: vi.fn(async () => ({ accessToken: 'cloud-token' })),
  createExtensionCloudClient: createExtensionCloudClientMock,
}));
vi.mock('../../apps/extension/src/platform/network', () => ({
  buildServerApiUrl: vi.fn(async (path: string, query?: Record<string, unknown>) => {
    const since = query && query.since !== undefined ? String(query.since) : '0';
    return `https://official.test${path}?since=${since}`;
  }),
}));

import { createApiClient, createMemoryTokenStore } from '@javdb/sync-client';
import { saveReadKeys } from '../../apps/extension/src/features/messageCenter/application/messageCenterStorage';
import {
  mountMessageCenterBell,
  type MessageCenterBellHandle,
} from '../../apps/extension/src/features/messageCenter/ui/messageCenterBell';

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();

type StorageChange = Record<string, { oldValue?: unknown; newValue?: unknown }>;
type StorageListener = (changes: StorageChange, areaName: string) => void;

const listeners = new Set<StorageListener>();
const store: Record<string, unknown> = {};
let getCalls = 0;

function remoteMessage(id: string, title: string): Record<string, unknown> {
  return {
    id,
    revision: 1,
    kind: 'announcement',
    severity: 'normal',
    title,
    body: `${title} 正文`,
    publishedAt: NOW - 60_000,
    status: 'active',
  };
}

function stubChrome(): void {
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test-runtime',
      getManifest: vi.fn(() => ({ version: '9.8.7' })),
      getURL: vi.fn((path: string) => `chrome-extension://test-runtime/${path}`),
    },
    storage: {
      onChanged: {
        addListener: vi.fn((listener: StorageListener) => {
          listeners.add(listener);
        }),
        removeListener: vi.fn((listener: StorageListener) => {
          listeners.delete(listener);
        }),
      },
      local: {
        get: vi.fn(async (keys: string[]) => {
          getCalls += 1;
          const out: Record<string, unknown> = {};
          for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(store, key)) out[key] = store[key];
          }
          return out;
        }),
        set: vi.fn(async (payload: Record<string, unknown>) => {
          Object.assign(store, payload);
        }),
        remove: vi.fn(async (keys: string[]) => {
          for (const key of keys) delete store[key];
        }),
      },
    },
  });
}

function stubFetch(): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    const payload = url.startsWith('http://cloud.test')
      ? { serverRevision: 1, messages: [remoteMessage('c1', '云消息')] }
      : {
          serverRevision: 2,
          messages: [remoteMessage('m1', '官方公告一'), remoteMessage('m2', '官方公告二')],
        };
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  }));
}

/** 模拟另一个标签页写存储：先写值再派发 chrome.storage.onChanged */
function emitStorageChange(
  values: Record<string, unknown>,
  areaName = 'local',
): void {
  const changes: StorageChange = {};
  for (const [key, value] of Object.entries(values)) {
    changes[key] = { oldValue: store[key], newValue: value };
    store[key] = value;
  }
  for (const listener of listeners) listener(changes, areaName);
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

let handle: MessageCenterBellHandle | null = null;

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  listeners.clear();
  getCalls = 0;
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  const host = document.createElement('div');
  host.className = 'topbar-right';
  document.body.appendChild(host);
  stubChrome();
  stubFetch();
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
  handle?.destroy();
  handle = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const bellEl = (): HTMLButtonElement => {
  const bell = document.querySelector<HTMLButtonElement>('#jdb-msgc-bell');
  if (!bell) throw new Error('铃铛没挂上');
  return bell;
};

const badgeEl = (): HTMLElement => {
  const badge = bellEl().querySelector<HTMLElement>('[data-msgc-badge]');
  if (!badge) throw new Error('角标没挂上');
  return badge;
};

const panelEl = (): HTMLElement => {
  const panel = document.querySelector<HTMLElement>('[data-msgc-panel]');
  if (!panel) throw new Error('面板没渲染');
  return panel;
};

describe('消息中心铃铛跨标签页同步', () => {
  it('其他标签页改了已读记录后角标数字更新', async () => {
    handle = await mountMessageCenterBell();
    await flush();

    expect(badgeEl().textContent).toBe('3');
    expect(bellEl().getAttribute('data-msgc-unread-count')).toBe('3');

    emitStorageChange({ message_center_read_v1: { 'official:m1': NOW } });
    await flush();

    expect(badgeEl().textContent).toBe('2');
    expect(bellEl().getAttribute('data-msgc-unread-count')).toBe('2');
  });

  it('本页自己写存储的回响不触发重读，其他上下文写入仍会触发', async () => {
    handle = await mountMessageCenterBell();
    await flush();

    const callsAfterMount = getCalls;
    const value = { 'official:m1': NOW };
    await saveReadKeys(value);
    emitStorageChange({ message_center_read_v1: value });
    await flush();
    expect(getCalls).toBe(callsAfterMount);

    emitStorageChange({ message_center_read_v1: { 'official:m2': NOW } });
    await flush();
    expect(getCalls).toBe(callsAfterMount + 1);
  });

  it('面板打开时相关变更原地重绘，无关键与其它 area 不触发重读', async () => {
    handle = await mountMessageCenterBell();
    await flush();

    bellEl().click();
    await flush();
    expect(document.querySelectorAll('[data-msgc-key]')).toHaveLength(3);

    const firstItem = panelEl().querySelector<HTMLElement>('[data-msgc-key="official:m1"]');
    expect(firstItem).toBeTruthy();
    const callsBeforeUnrelated = getCalls;

    emitStorageChange({ some_unrelated_key: 'x' });
    await flush();
    expect(getCalls).toBe(callsBeforeUnrelated);
    expect(document.querySelector('[data-msgc-key="official:m1"]')).toBe(firstItem);

    emitStorageChange({ message_center_read_v1: { 'official:m1': NOW } }, 'sync');
    await flush();
    expect(getCalls).toBe(callsBeforeUnrelated);

    // 另一标签页删掉一条：重读本地快照并原地重绘
    emitStorageChange({ message_center_hidden_v1: { 'official:m1': NOW } });
    await flush();

    expect(document.querySelector('[data-msgc-key="official:m1"]')).toBeNull();
    expect(document.querySelectorAll('[data-msgc-key]')).toHaveLength(2);
    // 面板仍开着，没有因外部变更被关掉
    expect(panelEl().closest<HTMLElement>('#jdb-msgc-overlay')?.hidden).toBe(false);
    expect(bellEl().getAttribute('data-msgc-unread-count')).toBe('2');
  });

  it('销毁后摘掉 storage 监听，不再更新角标', async () => {
    const mounted = await mountMessageCenterBell();
    handle = mounted;
    await flush();

    expect(badgeEl().textContent).toBe('3');

    const addListener = vi.mocked(chrome.storage.onChanged.addListener);
    const removeListener = vi.mocked(chrome.storage.onChanged.removeListener);
    expect(addListener).toHaveBeenCalledTimes(1);

    mounted.destroy();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);

    const callsBefore = getCalls;
    emitStorageChange({ message_center_read_v1: {} });
    await flush();
    expect(getCalls).toBe(callsBefore);
  });
});
