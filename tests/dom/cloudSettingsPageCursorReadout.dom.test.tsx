/**
 * @file cloudSettingsPageCursorReadout.dom.test.tsx
 * @description CloudSettingsPage：本机游标对账读数的四种形态展示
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
  downloadedByType: { video: 2 },
  uploadedByType: { video: 1 },
  stats: { uploaded: 1, downloaded: 2, merged: 0, rejected: 0, byType: { video: 2 } },
  code: 'SYNC_OK',
  message: '同步完成',
  totalDurationMs: 1200,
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
  h.peekCloudCursorState.mockResolvedValue({
    shape: 'absent',
    ownerUserId: null,
    sessionUserId: null,
    ownerMatchesSession: null,
    cursors: {},
    hasStrayMarker: false,
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CloudSettingsPage 本机游标对账读数', () => {
  it('按类型列出游标值（键名排序，便于与云端逐类型对账）', async () => {
    h.peekCloudCursorState.mockResolvedValue({
      shape: 'envelope',
      ownerUserId: 'u_eca85d3fdea049a6',
      sessionUserId: 'u_eca85d3fdea049a6',
      ownerMatchesSession: true,
      cursors: { video: 74, site_movie: 36, new_work: 1301 },
      hasStrayMarker: false,
    });
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('本机游标对账');
    expect(text).toContain('new_work 1301 / site_movie 36 / video 74');
    expect(text).not.toContain('游标仍是旧格式');
    expect(text).not.toContain('与当前登录账号不一致');
    // 账号 id 不得整串出现在界面上
    expect(text).not.toContain('u_eca85d3fdea049a6');
  });

  it('旧格式残留：写明是旧格式与残留标记', async () => {
    h.peekCloudCursorState.mockResolvedValue({
      shape: 'flat',
      ownerUserId: null,
      sessionUserId: null,
      ownerMatchesSession: null,
      cursors: { video: 74 },
      hasStrayMarker: true,
    });
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('游标仍是旧格式');
    expect(text).toContain('含被旧版本写回的残留标记');
  });

  it('归属账号与当前登录不符：指向「游标归零并重拉」自愈', async () => {
    h.peekCloudCursorState.mockResolvedValue({
      shape: 'envelope',
      ownerUserId: 'u_old_database',
      sessionUserId: 'u_new_database',
      ownerMatchesSession: false,
      cursors: { video: 10 },
      hasStrayMarker: false,
    });
    await mount();
    const text = host.textContent || '';
    expect(text).toContain('与当前登录账号不一致');
    expect(text).toContain('游标归零并重拉');
  });

  it('库里没有游标：说明下次同步按全量下载', async () => {
    await mount();
    expect(host.textContent || '').toContain('本机暂无游标');
  });
});
