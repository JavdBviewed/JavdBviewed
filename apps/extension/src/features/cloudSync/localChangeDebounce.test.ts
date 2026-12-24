/**
 * @file localChangeDebounce.test.ts
 * @description 11-17 incremental-sync：改动即时上行触发 + MV3 SW 休眠 drain 兜底
 * - scheduleCloudSyncAfterLocalChange：1s 防抖 + 持久 drain 闹钟；自动同步关闭/会话不可恢复不触发
 * - handleCloudPendingDrainAlarm：定时器在排→消费不重复；pending 空→零请求；非空→门控同步
 * - runCloudSyncExclusive：并发合流，同一时刻只跑一个会话
 * @module features/cloudSync
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadAuto: vi.fn(),
  recover: vi.fn(),
  listPending: vi.fn(),
  runSync: vi.fn(),
  alarmsCreate: vi.fn(),
  recordLogCenter: vi.fn(),
  describeLogError: vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error))),
}));

vi.mock('./autoSyncSettings', () => ({ loadCloudAutoSyncSettings: mocks.loadAuto }));
vi.mock('./cloudAuthRecovery', () => ({ recoverCloudAuthSession: mocks.recover }));
vi.mock('./chromePendingStore', () => ({ listCloudPending: mocks.listPending }));
vi.mock('./runCloudSyncNow', () => ({ runCloudSyncNow: mocks.runSync }));
vi.mock('../../platform/logging/logCenter', () => ({
  recordLogCenter: mocks.recordLogCenter,
  describeLogError: mocks.describeLogError,
}));

import {
  CLOUD_PENDING_DRAIN_ALARM,
  __resetLocalChangeSyncTimerForTests,
  handleCloudPendingDrainAlarm,
  runCloudSyncExclusive,
  scheduleCloudSyncAfterLocalChange,
} from './localChangeDebounce';

describe('localChangeDebounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.loadAuto.mockResolvedValue({ enabled: true, intervalMinutes: 30 });
    mocks.recover.mockResolvedValue({ outcome: 'already-authenticated' });
    mocks.listPending.mockResolvedValue([]);
    mocks.runSync.mockResolvedValue({ pushed: 0, pulled: 0 });
    vi.stubGlobal('chrome', { alarms: { create: mocks.alarmsCreate } });
  });

  afterEach(() => {
    __resetLocalChangeSyncTimerForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('入队触发：创建持久 drain 闹钟，1s 防抖后执行一次同步', async () => {
    scheduleCloudSyncAfterLocalChange();
    expect(mocks.alarmsCreate).toHaveBeenCalledWith(CLOUD_PENDING_DRAIN_ALARM, { delayInMinutes: 1 });
    expect(mocks.runSync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.runSync).toHaveBeenCalledTimes(1);
  });

  it('窗口内多次触发只同步一次（防抖合并）', async () => {
    scheduleCloudSyncAfterLocalChange();
    scheduleCloudSyncAfterLocalChange();
    scheduleCloudSyncAfterLocalChange();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.runSync).toHaveBeenCalledTimes(1);
  });

  it('自动同步关闭时防抖到点不执行同步', async () => {
    mocks.loadAuto.mockResolvedValue({ enabled: false, intervalMinutes: 30 });
    scheduleCloudSyncAfterLocalChange();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.runSync).not.toHaveBeenCalled();
  });

  it('会话无法恢复时防抖到点不执行同步', async () => {
    mocks.recover.mockResolvedValue({ outcome: 'failed' });
    scheduleCloudSyncAfterLocalChange();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.runSync).not.toHaveBeenCalled();
  });

  it('alarms 缺失不影响内存定时器主路径', async () => {
    vi.stubGlobal('chrome', {});
    expect(() => scheduleCloudSyncAfterLocalChange()).not.toThrow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.runSync).toHaveBeenCalledTimes(1);
  });

  it('drain 闹钟：内存定时器仍在排程时直接消费，不额外检查队列', async () => {
    scheduleCloudSyncAfterLocalChange();
    await expect(handleCloudPendingDrainAlarm(CLOUD_PENDING_DRAIN_ALARM)).resolves.toBe(true);
    expect(mocks.listPending).not.toHaveBeenCalled();
    expect(mocks.runSync).not.toHaveBeenCalled();
  });

  it('drain 闹钟：pending 已清空 → 零请求收尾（正常链路已上行）', async () => {
    mocks.listPending.mockResolvedValue([]);
    await expect(handleCloudPendingDrainAlarm(CLOUD_PENDING_DRAIN_ALARM)).resolves.toBe(true);
    expect(mocks.runSync).not.toHaveBeenCalled();
  });

  it('drain 闹钟：SW 休眠丢定时器后 pending 残留 → 补发同步', async () => {
    mocks.listPending.mockResolvedValue([{ type: 'video', id: 'V1' }]);
    await expect(handleCloudPendingDrainAlarm(CLOUD_PENDING_DRAIN_ALARM)).resolves.toBe(true);
    expect(mocks.runSync).toHaveBeenCalledTimes(1);
  });

  it('drain 闹钟：自动同步关闭时补发也被门控', async () => {
    mocks.listPending.mockResolvedValue([{ type: 'video', id: 'V1' }]);
    mocks.loadAuto.mockResolvedValue({ enabled: false, intervalMinutes: 30 });
    await expect(handleCloudPendingDrainAlarm(CLOUD_PENDING_DRAIN_ALARM)).resolves.toBe(true);
    expect(mocks.runSync).not.toHaveBeenCalled();
  });

  it('drain 闹钟：非本闹钟名不接管', async () => {
    await expect(handleCloudPendingDrainAlarm('other-alarm')).resolves.toBe(false);
  });

  it('互斥：上一会话未结束时新触发等待其完成再启动', async () => {
    let releaseFirst: (() => void) | undefined;
    const order: string[] = [];
    mocks.runSync
      .mockImplementationOnce(() => new Promise((resolve) => {
        order.push('start-1');
        releaseFirst = () => {
          order.push('end-1');
          resolve({});
        };
      }))
      .mockImplementationOnce(async () => {
        order.push('start-2');
        return {};
      });

    const first = runCloudSyncExclusive();
    const second = runCloudSyncExclusive();
    await Promise.resolve();
    // 第一个会话仍在飞行中：第二个必须等待，不得并行发起
    expect(order).toEqual(['start-1']);
    releaseFirst?.();
    await Promise.all([first, second]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2']);
  });

  it('本地改动触发的同步失败会写入日志中心', async () => {
    mocks.runSync.mockRejectedValue(new Error('network down'));
    scheduleCloudSyncAfterLocalChange();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(mocks.recordLogCenter).toHaveBeenCalledWith(
      'ERROR',
      '[SYNC] 本地改动触发云同步失败',
      { error: 'network down' },
    );
  });

  it('待上行队列补发同步失败会写入日志中心', async () => {
    mocks.listPending.mockResolvedValue([{ type: 'video', id: 'V1' }]);
    mocks.runSync.mockRejectedValue(new Error('timeout'));

    await expect(handleCloudPendingDrainAlarm(CLOUD_PENDING_DRAIN_ALARM)).resolves.toBe(true);

    expect(mocks.recordLogCenter).toHaveBeenCalledWith(
      'ERROR',
      '[SYNC] 待上行队列补发云同步失败',
      { error: 'timeout' },
    );
  });
});
