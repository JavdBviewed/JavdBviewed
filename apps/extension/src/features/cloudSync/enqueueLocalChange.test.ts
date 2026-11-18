/**
 * @file enqueueLocalChange.test.ts
 * @description 10-18 审计 C2-2：scheduleEnqueue 失败日志+重试判别（原 fire-and-forget catch-all 静默吞错）
 * - 连续失败：共 3 次尝试、1s/4s 退避、2×warn + 1×error（重试耗尽）、失败计数 +1
 * - 重试后成功：仅 1×warn、无耗尽 error、计数不变
 * - 同步 throw：与异步 reject 同路径重试
 * @module features/cloudSync
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  scheduleKick: vi.fn(),
  upsert: vi.fn(async (_entities: unknown[]) => undefined),
}));

// 触发面/队列持久层打桩：本文件聚焦 scheduleEnqueue 重试语义与入队形态，
// 防抖触发由 localChangeDebounce.test.ts 覆盖；不打桩则假定时器推进会让真实
// 1s 防抖到点并触碰 chrome API，污染 warn 计数断言。
vi.mock('./localChangeDebounce', () => ({ scheduleCloudSyncAfterLocalChange: mocks.scheduleKick }));
vi.mock('./chromePendingStore', () => ({ upsertCloudPending: mocks.upsert }));

import {
  enqueueSubscriptionDeletion,
  getCloudEnqueueFailureCount,
  scheduleEnqueue,
} from './enqueueLocalChange';

describe('scheduleEnqueue 失败日志与重试（C2-2）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('连续失败：共 3 次尝试、1s/4s 退避、2×warn + 1×error（重试耗尽）、失败计数 +1', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = getCloudEnqueueFailureCount();
    let calls = 0;
    const task = () => {
      calls += 1;
      return Promise.reject(new Error('quota exceeded'));
    };
    scheduleEnqueue(task);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toBe(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('入队失败（第 1/3 次）');
    expect(warn.mock.calls[0][0]).toContain('quota exceeded');
    expect(warn.mock.calls[0][0]).toContain('1000ms 后重试');
    expect(warn.mock.calls[1][0]).toContain('入队失败（第 2/3 次）');
    expect(warn.mock.calls[1][0]).toContain('4000ms 后重试');
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('入队重试耗尽');
    expect(error.mock.calls[0][0]).toContain('变更未进 pending 队列');
    expect(error.mock.calls[0][0]).toContain('quota exceeded');
    expect(getCloudEnqueueFailureCount()).toBe(before + 1);
    // 无第 4 次尝试
    await vi.advanceTimersByTimeAsync(60000);
    expect(calls).toBe(3);
    warn.mockRestore();
    error.mockRestore();
  });

  it('重试后成功：仅 1×warn、无耗尽 error、失败计数不变', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = getCloudEnqueueFailureCount();
    let calls = 0;
    const task = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('lock busy')) : Promise.resolve();
    };
    scheduleEnqueue(task);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('入队失败（第 1/3 次）');
    expect(error).not.toHaveBeenCalled();
    expect(getCloudEnqueueFailureCount()).toBe(before);
    await vi.advanceTimersByTimeAsync(60000);
    expect(calls).toBe(2);
    warn.mockRestore();
    error.mockRestore();
  });

  it('同步 throw 与异步 reject 同路径重试', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const task = () => {
      calls += 1;
      if (calls < 3) throw new Error('sync boom');
      return Promise.resolve();
    };
    scheduleEnqueue(task);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls).toBe(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('sync boom');
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });
});

describe('scheduleEnqueue 统一触发防抖同步（11-17 审计死角 #1）', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('每次 scheduleEnqueue 都触发 1s 防抖上行（IDB 实体写入由此获得「立刻增量」）', async () => {
    scheduleEnqueue(async () => undefined);
    await vi.advanceTimersByTimeAsync(0); // 动态 import 的微任务落位
    expect(mocks.scheduleKick).toHaveBeenCalledTimes(1);
  });

  it('订阅删除墓碑：toSyncEntity(new_work_subscription) + 顶层 deletedAt', async () => {
    await enqueueSubscriptionDeletion('actor-9');
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    const [entities] = mocks.upsert.mock.calls[0] as [Array<Record<string, unknown>>];
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({
      type: 'new_work_subscription',
      id: 'actor-9',
      payload: null,
      deletedAt: expect.any(Number),
    });
  });

  it('空 id 不产生入队', async () => {
    await enqueueSubscriptionDeletion('');
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});
