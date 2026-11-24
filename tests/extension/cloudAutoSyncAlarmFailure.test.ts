/**
 * @file cloudAutoSyncAlarmFailure.test.ts
 * @description 自动同步闹钟失败留痕接线：失败才写、成功清除、凭据无效记 AUTH 且不执行同步
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock, setChromeStorage } from '../setup/chrome';

const deps = vi.hoisted(() => ({
  loadCloudAutoSyncSettings: vi.fn(),
  recoverCloudAuthSession: vi.fn(),
  runCloudSyncExclusive: vi.fn(),
  pushSiteSessionsIfEnabled: vi.fn(),
  restoreSiteSessionsIfEnabled: vi.fn(),
  replaySettingsSnapshotIfNeeded: vi.fn(),
  enqueuePersistentLog: vi.fn(),
}));

vi.mock('../../apps/extension/src/features/cloudSync/autoSyncSettings', () => ({
  loadCloudAutoSyncSettings: deps.loadCloudAutoSyncSettings,
}));
vi.mock('../../apps/extension/src/features/cloudSync/cloudAuthRecovery', () => ({
  recoverCloudAuthSession: deps.recoverCloudAuthSession,
  CREDENTIALS_INVALID_MESSAGE: '账号或密码错误，请更新凭据',
}));
vi.mock('../../apps/extension/src/features/cloudSync/localChangeDebounce', () => ({
  CLOUD_PENDING_DRAIN_ALARM: 'cloud-pending-drain',
  handleCloudPendingDrainAlarm: vi.fn(),
  runCloudSyncExclusive: deps.runCloudSyncExclusive,
  scheduleCloudSyncAfterLocalChange: vi.fn(),
}));
vi.mock('../../apps/extension/src/features/cloudSync/siteSessionVault', () => ({
  pushSiteSessionsIfEnabled: deps.pushSiteSessionsIfEnabled,
  restoreSiteSessionsIfEnabled: deps.restoreSiteSessionsIfEnabled,
}));
vi.mock('../../apps/extension/src/features/cloudSync/settingsSnapshotReplay', () => ({
  replaySettingsSnapshotIfNeeded: deps.replaySettingsSnapshotIfNeeded,
}));
vi.mock('../../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: deps.enqueuePersistentLog,
}));

const KEY = 'cloud_auto_sync_last_failure_v1';
const ALARM = 'cloud-auto-sync';

describe('handleCloudAutoSyncAlarm failure trail', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.clearAllMocks();
    deps.loadCloudAutoSyncSettings.mockResolvedValue({
      enabled: true,
      intervalMinutes: 30,
      updatedAt: 0,
    });
    deps.recoverCloudAuthSession.mockResolvedValue({ outcome: 'already-authenticated' });
    deps.runCloudSyncExclusive.mockResolvedValue({ code: 'SYNC_OK' });
    deps.replaySettingsSnapshotIfNeeded.mockResolvedValue(undefined);
    deps.pushSiteSessionsIfEnabled.mockResolvedValue(undefined);
    deps.restoreSiteSessionsIfEnabled.mockResolvedValue(undefined);
  });

  async function callHandler() {
    const mod = await import('../../apps/extension/src/features/cloudSync/backgroundCloudSync');
    return mod.handleCloudAutoSyncAlarm(ALARM);
  }

  it('persists failure record when sync throws', async () => {
    deps.runCloudSyncExclusive.mockRejectedValue(
      Object.assign(new Error('upload rejected for ABP-123'), { status: 502 }),
    );
    expect(await callHandler()).toBe(true);
    const record = getChromeStorageSnapshot()[KEY];
    expect(record).toBeTruthy();
    expect(record.code).toContain('502');
    expect(record.message).not.toContain('ABP-123');
  });

  it('clears previous failure record on success', async () => {
    setChromeStorage({ [KEY]: { at: 1, code: 'HTTP 500', message: 'old' } });
    expect(await callHandler()).toBe(true);
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
  });

  it('records AUTH failure and skips sync when credentials invalid', async () => {
    deps.recoverCloudAuthSession.mockResolvedValue({ outcome: 'credentials-invalid' });
    expect(await callHandler()).toBe(true);
    const record = getChromeStorageSnapshot()[KEY];
    expect(record).toBeTruthy();
    expect(record.code).toBe('AUTH');
    expect(deps.enqueuePersistentLog).toHaveBeenCalled(); // 默认仍投日志中心
    expect(deps.runCloudSyncExclusive).not.toHaveBeenCalled();
  });

  it('records IDENTITY failure and skips sync when vault identity changed', async () => {
    deps.recoverCloudAuthSession.mockResolvedValue({ outcome: 'identity-changed' });
    expect(await callHandler()).toBe(true);
    const record = getChromeStorageSnapshot()[KEY];
    expect(record).toBeTruthy();
    expect(record.code).toBe('IDENTITY');
    expect(record.message).toContain('身份已变更');
    expect(record.message).not.toMatch(/[A-Za-z]{2,7}-?\d{2,7}/); // 不带番号/明细
    expect(deps.runCloudSyncExclusive).not.toHaveBeenCalled();
  });

  it('records NETWORK failure on disk but does not push ERROR to log center', async () => {
    deps.recoverCloudAuthSession.mockResolvedValue({ outcome: 'network-error' });
    expect(await callHandler()).toBe(true);
    const record = getChromeStorageSnapshot()[KEY];
    expect(record).toBeTruthy();
    expect(record.code).toBe('NETWORK');
    expect(record.message).toContain('Cloud');
    expect(deps.enqueuePersistentLog).not.toHaveBeenCalled();
    expect(deps.runCloudSyncExclusive).not.toHaveBeenCalled();
  });

  it('stays silent for other auth outcomes', async () => {
    deps.recoverCloudAuthSession.mockResolvedValue({ outcome: 'suppressed' });
    expect(await callHandler()).toBe(true);
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
    expect(deps.runCloudSyncExclusive).not.toHaveBeenCalled();
  });

  it('does not record when auto sync disabled', async () => {
    deps.loadCloudAutoSyncSettings.mockResolvedValue({
      enabled: false,
      intervalMinutes: 30,
      updatedAt: 0,
    });
    expect(await callHandler()).toBe(true);
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
  });
});
