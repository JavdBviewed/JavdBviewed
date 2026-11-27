/**
 * @file cloudSettingsPageSiteDataQueue.dom.test.tsx
 * @description CloudSettingsPage：站点数据待发队列概览的展示形态与隐私口径
 * @module tests/dom
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  loadState: vi.fn(),
  checkHealth: vi.fn(),
  fetchCloudVersion: vi.fn(),
  listDevices: vi.fn(),
  syncNow: vi.fn(),
  loadCloudAutoSyncFailure: vi.fn(),
  clearCloudSyncCursors: vi.fn(),
  showConfirm: vi.fn(),
  loadSiteDataPurgeNotice: vi.fn(),
  clearSiteDataPurgeNotice: vi.fn(),
  peekCloudCursorState: vi.fn(),
  loadSiteDataQueueSummary: vi.fn(),
}));

vi.mock('../../apps/extension/src/features/cloudSync', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createExtensionCloudFacade: () => ({
      loadState: h.loadState,
      checkHealth: h.checkHealth,
      fetchCloudVersion: h.fetchCloudVersion,
      listDevices: h.listDevices,
      syncNow: h.syncNow,
      saveConnection: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
      revokeDevice: vi.fn(),
      probeAuthState: vi.fn(),
    }),
    loadCloudAutoSyncFailure: h.loadCloudAutoSyncFailure,
    clearCloudSyncCursors: h.clearCloudSyncCursors,
    peekCloudCursorState: h.peekCloudCursorState,
  };
});

vi.mock('../../apps/extension/src/features/siteData/siteDataPurgeNotice', () => ({
  loadSiteDataPurgeNotice: h.loadSiteDataPurgeNotice,
  clearSiteDataPurgeNotice: h.clearSiteDataPurgeNotice,
}));

vi.mock('../../apps/extension/src/features/siteData/siteDataStatusSummary', () => ({
  loadSiteDataQueueSummary: h.loadSiteDataQueueSummary,
}));

vi.mock('../../apps/extension/src/dashboard/components/confirmModal', () => ({
  showConfirm: h.showConfirm,
}));

import { CloudSettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/cloud/CloudSettingsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_STATE = {
  settings: {
    baseUrl: 'http://127.0.0.1:18080',
    deviceLabel: '本机',
    deviceId: 'device-1',
    accountIdentifier: 'admin',
    accountPassword: 'pw',
    updatedAt: 1,
  },
  autoSync: { enabled: true, intervalMinutes: 30, updatedAt: 0 },
  session: { accessToken: 'token', refreshToken: 'refresh', deviceId: 'device-1', userId: 'user-1', expiresAt: Date.now() + 3_600_000 },
  loggedIn: true,
  devices: [],
};

const CURSOR_ABSENT = {
  shape: 'absent',
  ownerUserId: null,
  sessionUserId: null,
  ownerMatchesSession: null,
  cursors: {},
  hasStrayMarker: false,
};

const TWO_ROWS = {
  source: 'background' as const,
  runtimeReady: true,
  endpoints: [
    {
      host: 'cloud.example.com',
      instanceId: '1',
      accountIdTail: '332211',
      deviceIdTail: 'ff0000',
      datasetEpoch: 'epoch-1',
      isCurrent: true,
      epochMatchesRuntime: true,
      totals: { partitions: 1, records: 7, opaque: 0, outboxPending: 3, outboxIsolated: 0 },
      partitions: [{ partitionRef: 'abc', status: 'active', datasetEpoch: 'epoch-1', records: 7, opaque: 0, outboxPending: 3, outboxIsolated: 0, hasTransportCursor: true }],
    },
    {
      host: 'old.example.net',
      instanceId: '9',
      accountIdTail: '009911',
      deviceIdTail: '11aa22',
      datasetEpoch: 'epoch-0',
      isCurrent: false,
      epochMatchesRuntime: null,
      totals: { partitions: 1, records: 0, opaque: 0, outboxPending: 0, outboxIsolated: 1 },
      partitions: [{ partitionRef: 'xyz', status: 'isolated', datasetEpoch: 'epoch-0', records: 0, opaque: 0, outboxPending: 0, outboxIsolated: 1, hasTransportCursor: false }],
    },
  ],
};

let host: HTMLDivElement;
let root: Root;

async function settle(ms = 80) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(CloudSettingsPage));
  });
  await settle();
}

function findButton(label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => (b.textContent || '').includes(label));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.loadState.mockResolvedValue({ ...BASE_STATE });
  h.checkHealth.mockResolvedValue({ ok: true, detail: 'ok', authState: 'authenticated' });
  h.fetchCloudVersion.mockResolvedValue(null);
  h.listDevices.mockResolvedValue([]);
  h.syncNow.mockResolvedValue({ pulled: 0, pushed: 0, localEntityCount: 0, pendingBefore: 0, enqueuedNow: 0, localByType: {}, pendingByType: {}, downloadedByType: {}, uploadedByType: {}, stats: {}, code: 'SYNC_EMPTY', message: '', totalDurationMs: 10 });
  h.loadCloudAutoSyncFailure.mockResolvedValue(null);
  h.clearCloudSyncCursors.mockResolvedValue(undefined);
  h.showConfirm.mockResolvedValue(true);
  h.loadSiteDataPurgeNotice.mockResolvedValue(null);
  h.clearSiteDataPurgeNotice.mockResolvedValue(undefined);
  h.peekCloudCursorState.mockResolvedValue({ ...CURSOR_ABSENT });
  h.loadSiteDataQueueSummary.mockResolvedValue({ source: 'local', runtimeReady: false, endpoints: [] });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CloudSettingsPage 站点数据待发队列概览', () => {
  it('逐行列出身份与计数，并标出哪一路在用', async () => {
    h.loadSiteDataQueueSummary.mockResolvedValue(TWO_ROWS);
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('站点数据待发队列');
    expect(text).toContain('2 路服务端身份，合计待发 3 条 / 隔离 1 条');
    expect(text).toContain('cloud.example.com · 实例 1 · 账号 …332211（当前在用）：待发 3 / 隔离 0 · 记录 7');
    expect(text).toContain('old.example.net · 实例 9 · 账号 …009911（已失效，下个同步周期会清）：待发 0 / 隔离 1 · 记录 0');
    // 完整账号 id 不得出现在界面上
    expect(text).not.toContain('u_8877665544332211');
  });

  it('空队列给明确空态，不是沉默', async () => {
    h.loadSiteDataQueueSummary.mockResolvedValue({ source: 'background', runtimeReady: false, endpoints: [] });
    await mount();
    expect(host.textContent || '').toContain('本机没有站点数据队列');
  });

  it('后台问不到时说明是本地直读（哪一路在用未知）', async () => {
    h.loadSiteDataQueueSummary.mockResolvedValue({ ...TWO_ROWS, source: 'local', runtimeReady: false });
    await mount();
    expect(host.textContent || '').toContain('（本地直读，未能确认哪一路在用）');
  });

  it('点「刷新队列概览」会重新读一次', async () => {
    h.loadSiteDataQueueSummary.mockResolvedValue({ source: 'background', runtimeReady: true, endpoints: [] });
    await mount();
    expect(h.loadSiteDataQueueSummary).toHaveBeenCalledTimes(1);
    const btn = findButton('刷新队列概览');
    expect(btn).toBeTruthy();
    await act(async () => {
      btn?.click();
    });
    await settle();
    expect(h.loadSiteDataQueueSummary).toHaveBeenCalledTimes(2);
  });

  it('读取失败给一句实话，不假装队列为空', async () => {
    h.loadSiteDataQueueSummary.mockRejectedValueOnce(new Error('idb down'));
    await mount();
    expect(host.textContent || '').toContain('读取失败（本机站点数据数据库不可用）');
    expect(host.textContent || '').not.toContain('本机没有站点数据队列');
  });
});
