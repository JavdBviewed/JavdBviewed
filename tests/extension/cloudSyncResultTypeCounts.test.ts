/**
 * @file cloudSyncResultTypeCounts.test.ts
 * @description B：同步结果透出 per-type 计数（零填充）；C：游标归零工具；A 成功清除在 runCloudSyncNow 收口
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock, setChromeStorage } from '../setup/chrome';

const deps = vi.hoisted(() => ({
  loadSession: vi.fn(),
  loadSettings: vi.fn(),
  listPending: vi.fn(),
  hasCursors: vi.fn(),
  collectEntities: vi.fn(),
  countEntities: vi.fn(),
  createEntityStore: vi.fn(),
  prepareQueue: vi.fn(),
  createCursorStore: vi.fn(),
  createClient: vi.fn(),
  createSyncEngine: vi.fn(),
  getValue: vi.fn(),
  setValue: vi.fn(),
}));

const BASE = vi.hoisted(() => '../../apps/extension/src/features/cloudSync');

vi.mock('@javdb/sync-client', () => ({ createSyncEngine: deps.createSyncEngine }));
vi.mock(`${BASE}/localMediaIndexSync`, () => ({ prepareLocalMediaIndexReplay: async () => undefined }));
vi.mock(`${BASE}/chromeTokenStore`, () => ({ loadCloudSession: deps.loadSession }));
vi.mock(`${BASE}/cloudSettingsStorage`, () => ({ loadCloudSettings: deps.loadSettings }));
vi.mock(`${BASE}/chromePendingStore`, () => ({
  listCloudPending: deps.listPending,
  hasSyncCursors: deps.hasCursors,
}));
vi.mock(`${BASE}/chromeCursorStore`, async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createChromeCursorStore: deps.createCursorStore,
}));
vi.mock(`${BASE}/createExtensionCloudClient`, () => ({
  createExtensionCloudClient: deps.createClient,
}));
vi.mock(`${BASE}/extensionEntityStore`, () => ({
  collectLocalSyncEntities: deps.collectEntities,
  countLocalSyncEntities: deps.countEntities,
  createExtensionEntityStore: deps.createEntityStore,
  preparePushQueueStats: deps.prepareQueue,
}));
vi.mock(`${BASE}/indexReportOutbox`, () => ({
  flushIndexReportOutbox: async () => ({ failed: false, terminated: false }),
  INDEX_REPORT_FAILURE_MESSAGE: '索引报告上行失败',
  INDEX_REPORT_TERMINATED_MESSAGE: '索引报告上行中止',
}));
vi.mock(`${BASE}/storageItemPolicy`, () => ({
  filterOutgoingSyncEntities: async (entities: unknown[]) => entities,
}));
vi.mock(`${BASE}/settingsSnapshotReplay`, () => ({
  recordSettingsPushStampFromResults: async () => undefined,
}));
vi.mock('../../apps/extension/src/utils/storage', () => ({
  getValue: deps.getValue,
  setValue: deps.setValue,
}));
vi.mock('../../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: vi.fn(),
}));

const FAILURE_KEY = 'cloud_auto_sync_last_failure_v1';

describe('runCloudSyncNow per-type counts', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.clearAllMocks();
    deps.loadSession.mockResolvedValue({ accessToken: 'access', deviceId: 'device-1' });
    deps.loadSettings.mockResolvedValue({ deviceId: 'device-1' });
    deps.collectEntities.mockResolvedValue([{ id: 'snapshot-1', type: 'video' }]);
    deps.countEntities.mockResolvedValue({ total: 1, byType: { video: 1 } });
    deps.prepareQueue.mockResolvedValue({ localEntityCount: 1, pendingCount: 2, enqueuedNow: 1 });
    deps.listPending.mockResolvedValue([]);
    deps.hasCursors.mockResolvedValue(true);
    deps.createEntityStore.mockReturnValue({});
    deps.createCursorStore.mockReturnValue({ get: async () => ({}), set: async () => undefined });
    deps.createClient.mockResolvedValue({ api: {} });
    deps.getValue.mockResolvedValue(undefined);
    deps.setValue.mockResolvedValue(undefined);
  });

  function engineWithStats(stats: Record<string, unknown>) {
    deps.createSyncEngine.mockReturnValue({
      syncSession: async () => ({
        response: { stats, code: 'SYNC_OK', message: '同步完成' },
        metrics: { requestBytes: 10, uncompressedRequestBytes: 20, sessionDurationMs: 100 },
      }),
    });
  }

  it('zero-fills downloadedByType/uploadedByType over union of server type maps', async () => {
    engineWithStats({
      uploaded: 1,
      downloaded: 2,
      byType: { video: 2 },
      uploadedByType: { video: 1 },
      downloadedByType: { video: 2 },
      rejectedByType: { actor: 3 },
    });
    const { runCloudSyncNow } = await import(`${BASE}/runCloudSyncNow`);
    const result = await runCloudSyncNow({});
    expect(result.downloadedByType).toEqual({ video: 2, actor: 0 });
    expect(result.uploadedByType).toEqual({ video: 1, actor: 0 });
  });

  it('keeps old-cloud stats without per-type maps as empty maps', async () => {
    engineWithStats({ uploaded: 0, downloaded: 0, byType: {} });
    const { runCloudSyncNow } = await import(`${BASE}/runCloudSyncNow`);
    const result = await runCloudSyncNow({});
    expect(result.downloadedByType).toEqual({});
    expect(result.uploadedByType).toEqual({});
  });

  it('clears the last-failure record on success', async () => {
    engineWithStats({ uploaded: 0, downloaded: 1, byType: {}, downloadedByType: {} });
    setChromeStorage({ [FAILURE_KEY]: { at: 1, code: 'HTTP 500', message: 'old' } });
    const { runCloudSyncNow } = await import(`${BASE}/runCloudSyncNow`);
    await runCloudSyncNow({});
    expect(getChromeStorageSnapshot()[FAILURE_KEY]).toBeUndefined();
  });
});

describe('clearCloudSyncCursors', () => {
  beforeEach(() => {
    resetChromeMock();
  });

  it('removes the cursor key so the next sync treats cursors as absent', async () => {
    setChromeStorage({ cloud_sync_cursors_v1: { video: 5, actor: 2 } });
    const { clearCloudSyncCursors, CLOUD_CURSORS_STORAGE_KEY } = await import(
      `${BASE}/chromeCursorStore`
    );
    await clearCloudSyncCursors();
    expect(getChromeStorageSnapshot()[CLOUD_CURSORS_STORAGE_KEY]).toBeUndefined();
  });
});
