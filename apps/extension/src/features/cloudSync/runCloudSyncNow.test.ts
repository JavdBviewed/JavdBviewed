/**
 * @file runCloudSyncNow.test.ts
 * @description Cloud 同步运行进度与性能指标回归
 * @module features/cloudSync
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadSession: vi.fn(),
  loadSettings: vi.fn(),
  listPending: vi.fn(),
  hasCursors: vi.fn(),
  collectEntities: vi.fn(),
  countEntities: vi.fn(),
  createEntityStore: vi.fn(),
  prepareQueue: vi.fn(),
  createCursorStore: vi.fn(),
  setCursorOwner: vi.fn(),
  createClient: vi.fn(),
  createSyncEngine: vi.fn(),
  countByType: vi.fn(),
  enqueueUnsyncedLocalSettings: vi.fn(async () => 0),
  clearLocalSettingsChangeAfterPush: vi.fn(async () => undefined),
}));

vi.mock('@javdb/sync-client', () => ({ createSyncEngine: mocks.createSyncEngine }));
vi.mock('./localMediaIndexSync', () => ({ prepareLocalMediaIndexReplay: async () => undefined }));
vi.mock('./chromeTokenStore', () => ({ loadCloudSession: mocks.loadSession }));
vi.mock('./cloudSettingsStorage', () => ({ loadCloudSettings: mocks.loadSettings }));
vi.mock('./chromePendingStore', () => ({
  listCloudPending: mocks.listPending,
  hasSyncCursors: mocks.hasCursors,
}));
vi.mock('./chromeCursorStore', () => ({ createChromeCursorStore: mocks.createCursorStore, setCloudCursorOwner: mocks.setCursorOwner }));
vi.mock('./createExtensionCloudClient', () => ({ createExtensionCloudClient: mocks.createClient }));
vi.mock('./extensionEntityStore', () => ({
  collectLocalSyncEntities: mocks.collectEntities,
  countLocalSyncEntities: mocks.countEntities,
  createExtensionEntityStore: mocks.createEntityStore,
  preparePushQueueStats: mocks.prepareQueue,
}));
vi.mock('./syncStats', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  countByType: mocks.countByType,
}));
vi.mock('./localSettingsChangeGuard', () => ({
  enqueueUnsyncedLocalSettings: mocks.enqueueUnsyncedLocalSettings,
  clearLocalSettingsChangeAfterPush: mocks.clearLocalSettingsChangeAfterPush,
}));

import { runCloudSyncNow } from './runCloudSyncNow';

describe('runCloudSyncNow progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadSession.mockResolvedValue({ accessToken: 'access', deviceId: 'device-1' });
    mocks.loadSettings.mockResolvedValue({ deviceId: 'device-1' });
    mocks.collectEntities.mockResolvedValue([{ id: 'snapshot-1', type: 'video' }]);
    mocks.countEntities.mockResolvedValue({ total: 0, byType: {} });
    mocks.prepareQueue.mockResolvedValue({ localEntityCount: 1, pendingCount: 2, enqueuedNow: 1 });
    mocks.listPending.mockResolvedValue([{ id: 'pending-1', type: 'video' }, { id: 'pending-2', type: 'actor' }]);
    mocks.hasCursors.mockResolvedValue(false);
    mocks.countByType.mockReturnValue({ video: 1 });
    mocks.createEntityStore.mockReturnValue({});
    mocks.createCursorStore.mockReturnValue({});
    mocks.createClient.mockResolvedValue({ api: {} });
    mocks.createSyncEngine.mockReturnValue({
      syncSession: async (_deviceId: string, options?: {
        onProgress?: (event: Record<string, unknown>) => void;
      }) => {
        options?.onProgress?.({ stage: 'uploading', pendingCount: 2, requestBytes: 2_048 });
        options?.onProgress?.({
          stage: 'applying',
          pendingCount: 2,
          requestBytes: 2_048,
          uploaded: 2,
          downloaded: 1,
        });
        return {
          response: {
            stats: { uploaded: 2, downloaded: 1 },
            code: 'SYNC_OK',
            message: '同步完成',
          },
          metrics: { requestBytes: 2_048, uncompressedRequestBytes: 4_096, sessionDurationMs: 400 },
        };
      },
    });
  });

  it('本轮会话的云端账号成为游标归属（同地址换库不再沿用旧游标）', async () => {
    mocks.loadSession.mockResolvedValueOnce({ accessToken: 'access', deviceId: 'device-1', userId: 'user-new-db' });
    await runCloudSyncNow({});
    expect(mocks.setCursorOwner).toHaveBeenCalledWith('user-new-db');
  });

  it('forwards truthful sync stages and exposes session rate metrics', async () => {
    const events: Array<Record<string, unknown>> = [];

    const result = await runCloudSyncNow({
      onProgress: (event) => events.push(event as Record<string, unknown>),
    });

    expect(events.map((event) => event.stage)).toEqual([
      'preparing',
      'uploading',
      'applying',
      'complete',
    ]);
    expect(events[0]).toMatchObject({ localEntityCount: 1, pendingCount: 2 });
    expect(events[1]).toMatchObject({ requestBytes: 2_048, pendingCount: 2 });
    expect(events[2]).toMatchObject({ uploaded: 2, downloaded: 1 });
    expect(events[3]).toMatchObject({ averageSessionRateBytesPerSecond: 5_120 });
    expect(result).toMatchObject({
      requestBytes: 2_048,
      uncompressedRequestBytes: 4_096,
      sessionDurationMs: 400,
      averageSessionRateBytesPerSecond: 5_120,
    });
  });

  it('10-24 风险 A：pending 空 + 游标在位（非首登）→ 跳过全量采集，面板统计走轻量计数', async () => {
    mocks.listPending.mockResolvedValue([]);
    mocks.hasCursors.mockResolvedValue(true);
    mocks.countEntities.mockResolvedValue({ total: 42, byType: { video: 40, list: 2 } });

    const events: Array<Record<string, unknown>> = [];
    const result = await runCloudSyncNow({
      onProgress: (event) => events.push(event as Record<string, unknown>),
    });

    expect(mocks.collectEntities).not.toHaveBeenCalled();
    expect(mocks.countEntities).toHaveBeenCalledTimes(1);
    expect(mocks.prepareQueue).toHaveBeenCalledWith([], { forceFullSeed: undefined });
    expect(result.localEntityCount).toBe(42);
    expect(result.localByType).toEqual({ video: 40, list: 2 });
    expect(events[0]).toMatchObject({ stage: 'preparing', localEntityCount: 42, pendingCount: 0 });
  });

  it('10-24 风险 A：pending 非空 → 全量采集仍执行，且仅一次（不再双采集）', async () => {
    mocks.listPending.mockResolvedValue([{ id: 'pending-1', type: 'video' }]);
    mocks.hasCursors.mockResolvedValue(true);

    await runCloudSyncNow();

    expect(mocks.collectEntities).toHaveBeenCalledTimes(1);
    expect(mocks.prepareQueue).toHaveBeenCalledWith([{ id: 'snapshot-1', type: 'video' }], { forceFullSeed: undefined });
  });

  it('10-24 风险 A：无游标（首登种子路径）+ pending 空 → 全量采集，首登行为不变', async () => {
    mocks.listPending.mockResolvedValue([]);
    mocks.hasCursors.mockResolvedValue(false);

    await runCloudSyncNow();

    expect(mocks.collectEntities).toHaveBeenCalledTimes(1);
    expect(mocks.prepareQueue).toHaveBeenCalledWith([{ id: 'snapshot-1', type: 'video' }], { forceFullSeed: undefined });
  });

  it('11-17 手动全量兜底：forceFullSnapshot 时 pending 空+游标在位也不短路，整包播种对账', async () => {
    mocks.listPending.mockResolvedValue([]);
    mocks.hasCursors.mockResolvedValue(true);

    await runCloudSyncNow({ forceFullSnapshot: true });

    expect(mocks.countEntities).not.toHaveBeenCalled();
    expect(mocks.collectEntities).toHaveBeenCalledTimes(1);
    expect(mocks.prepareQueue).toHaveBeenCalledWith([{ id: 'snapshot-1', type: 'video' }], { forceFullSeed: true });
  });

  it('本机 settings 未推送标记存在时，同步前补入队并在 accepted 后按发送时间戳清除', async () => {
    mocks.enqueueUnsyncedLocalSettings.mockResolvedValueOnce(1_234);
    mocks.listPending.mockResolvedValue([
      { id: 'settings', type: 'storage_item', updatedAt: 1_234 },
    ]);
    mocks.hasCursors.mockResolvedValue(true);
    const results = [
      { id: 'settings', type: 'storage_item', status: 'accepted' },
    ];
    mocks.createSyncEngine.mockReturnValueOnce({
      syncSession: async () => ({
        response: {
          stats: { uploaded: 1, downloaded: 0 },
          code: 'SYNC_OK',
          message: '同步完成',
          results,
        },
        metrics: { requestBytes: 1, uncompressedRequestBytes: 1, sessionDurationMs: 1 },
      }),
    });

    await runCloudSyncNow();

    expect(mocks.enqueueUnsyncedLocalSettings).toHaveBeenCalledTimes(1);
    expect(mocks.clearLocalSettingsChangeAfterPush).toHaveBeenCalledWith(results, 1_234);
  });
});


describe('index reports before ordinary sync', () => {
  it('flushes before collecting a full snapshot and makes failures visible without exposing server bodies', async () => {
    const outbox = await import('./indexReportOutbox');
    const events: string[] = [];
    vi.spyOn(outbox, 'flushIndexReportOutbox').mockImplementation(async () => {
      events.push('reports');
      return { supported: true, failed: 1 };
    });
    mocks.loadSession.mockResolvedValue({ accessToken: 'access', deviceId: 'device-1' });
    mocks.loadSettings.mockResolvedValue({ deviceId: 'device-1' });
    mocks.createClient.mockResolvedValue({ api: {} });
    mocks.collectEntities.mockImplementation(async () => { events.push('snapshot'); return []; });
    mocks.hasCursors.mockResolvedValue(false);
    mocks.listPending.mockResolvedValue([]);
    mocks.prepareQueue.mockResolvedValue({ localEntityCount: 0, pendingCount: 0, enqueuedNow: 0 });
    mocks.createSyncEngine.mockReturnValue({
      syncSession: async () => {
        events.push('session');
        return {
          response: { stats: { uploaded: 0, downloaded: 0 }, code: 'SYNC_OK', message: '同步完成' },
          metrics: { requestBytes: 0, uncompressedRequestBytes: 0, sessionDurationMs: 1 },
        };
      },
    });
    const result = await runCloudSyncNow();
    expect(events).toEqual(['reports', 'snapshot', 'session']);
    expect(result.message).toContain('媒体索引报告尚未上传，将在下次同步重试');
  });
});

it('forwards cancellation to report flushing and stops before snapshot and ordinary sync', async () => {
  vi.clearAllMocks();
  const controller = new AbortController();
  const outbox = await import('./indexReportOutbox');
  const flush = vi.spyOn(outbox, 'flushIndexReportOutbox').mockImplementation(async () => {
    controller.abort();
    throw new DOMException('cancelled', 'AbortError');
  });
  mocks.loadSession.mockResolvedValue({ accessToken: 'access', deviceId: 'device-1' });
  mocks.loadSettings.mockResolvedValue({ deviceId: 'device-1' });
  mocks.createClient.mockResolvedValue({ api: {} });
  await expect(runCloudSyncNow({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(flush).toHaveBeenCalledWith({}, { signal: controller.signal });
  expect(mocks.collectEntities).not.toHaveBeenCalled();
  expect(mocks.createSyncEngine).not.toHaveBeenCalled();
  flush.mockRestore();
});
