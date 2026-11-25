/**
 * @file cloudSettingsPageSyncObservability.dom.test.tsx
 * @description CloudSettingsPage：自动同步失败警示（A）、同步结果 per-type 零填充（B）、游标归零重拉入口（C）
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
  };
});

vi.mock('../../apps/extension/src/features/siteData/siteDataPurgeNotice', () => ({
  loadSiteDataPurgeNotice: h.loadSiteDataPurgeNotice,
  clearSiteDataPurgeNotice: h.clearSiteDataPurgeNotice,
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

const SYNC_RESULT = {
  pulled: 2,
  pushed: 1,
  localEntityCount: 3,
  pendingBefore: 0,
  enqueuedNow: 0,
  localByType: { video: 3 },
  pendingByType: {},
  downloadedByType: { video: 2, actor: 0 },
  uploadedByType: { video: 1, actor: 0 },
  stats: {
    uploaded: 1,
    downloaded: 2,
    merged: 0,
    rejected: 0,
    byType: { video: 2 },
    uploadedByType: { video: 1 },
    downloadedByType: { video: 2 },
    rejectedByType: { actor: 3 },
  },
  code: 'SYNC_OK',
  message: '同步完成',
  totalDurationMs: 1200,
  requestBytes: 100,
  uncompressedRequestBytes: 200,
  sessionDurationMs: 1000,
  averageSessionRateBytesPerSecond: 100,
};

let host: HTMLDivElement;
let root: Root;

function findButton(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) =>
    (b.textContent || '').includes(text),
  );
}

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

beforeEach(() => {
  vi.clearAllMocks();
  h.loadState.mockResolvedValue({ ...BASE_STATE });
  h.checkHealth.mockResolvedValue({ ok: true, detail: 'ok', authState: 'authenticated' });
  h.fetchCloudVersion.mockResolvedValue(null);
  h.listDevices.mockResolvedValue([]);
  h.syncNow.mockResolvedValue({ ...SYNC_RESULT });
  h.loadCloudAutoSyncFailure.mockResolvedValue(null);
  h.clearCloudSyncCursors.mockResolvedValue(undefined);
  h.showConfirm.mockResolvedValue(true);
  h.loadSiteDataPurgeNotice.mockResolvedValue(null);
  h.clearSiteDataPurgeNotice.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CloudSettingsPage 同步可观测性', () => {
  it('shows last auto-sync failure trail when present', async () => {
    h.loadCloudAutoSyncFailure.mockResolvedValue({
      at: Date.now(),
      code: 'HTTP 403',
      message: 'upload rejected for 番号',
    });
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('自动同步最近失败');
    expect(text).toContain('HTTP 403');
    expect(text).toContain('upload rejected for 番号');
  });

  it('shows site-data purge trail and dismisses it', async () => {
    h.loadSiteDataPurgeNotice.mockResolvedValue({
      at: Date.now(),
      hosts: ['old.test', 'other.test:8443'],
      endpoints: 3,
      partitions: 3,
      actions: 5,
      pending: 5,
      records: 37,
    });
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('已丢弃失效服务端的站点数据状态');
    expect(text).toContain('old.test');
    expect(text).toContain('other.test:8443');
    expect(text).toContain('待发变更 5 条（其中未发送 5 条）、缓存记录 37 条已清除');

    h.clearSiteDataPurgeNotice.mockImplementation(async () => {
      h.loadSiteDataPurgeNotice.mockResolvedValue(null);
    });
    const btn = findButton('知道了');
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
    });
    await settle(150);
    expect(h.clearSiteDataPurgeNotice).toHaveBeenCalledTimes(1);
    expect(host.textContent || '').not.toContain('已丢弃失效服务端的站点数据状态');
  });

  it('renders per-type counts including zeros after sync', async () => {
    await mount();
    const btn = findButton('立即同步');
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
    });
    await settle(150);
    expect(h.syncNow).toHaveBeenCalledTimes(1);
    const section = host.textContent || '';
    expect(section).toContain('下载类型');
    expect(section).toContain('演员 0');
    expect(section).toContain('上传类型');
    // 上行为 1（视频/番号 1），且 0 值不缺席
    expect(section).toContain('视频/番号 1');
  });

  it('resets cursors and triggers full sync after confirmation', async () => {
    await mount();
    const btn = findButton('游标归零并重拉');
    expect(btn).toBeTruthy();
    await act(async () => {
      btn!.click();
    });
    await settle(150);
    expect(h.showConfirm).toHaveBeenCalledTimes(1);
    const confirmArg = h.showConfirm.mock.calls[0][0] as { message: string };
    expect(confirmArg.message).toContain('全部历史条目');
    expect(h.clearCloudSyncCursors).toHaveBeenCalledTimes(1);
    expect(h.syncNow).toHaveBeenCalledTimes(1);
    expect(h.syncNow.mock.calls[0][0].forceFullSnapshot).toBe(true);
  });

  it('does nothing when confirmation cancelled', async () => {
    h.showConfirm.mockResolvedValue(false);
    await mount();
    const btn = findButton('游标归零并重拉');
    await act(async () => {
      btn!.click();
    });
    await settle();
    expect(h.clearCloudSyncCursors).not.toHaveBeenCalled();
    expect(h.syncNow).not.toHaveBeenCalled();
  });
});
