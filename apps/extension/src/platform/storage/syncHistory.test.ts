/**
 * @file syncHistory.test.ts
 * @description 同步历史：一次一条、坏的整条丢、写失败不影响同步
 * @module platform/storage
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store: Record<string, unknown> = {};

function stubStorage() {
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
          const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
          const out: Record<string, unknown> = {};
          for (const key of list) if (store[key] !== undefined) out[key] = structuredClone(store[key]);
          queueMicrotask(() => cb(out));
        }),
        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
          Object.assign(store, structuredClone(items));
          queueMicrotask(() => cb?.());
        }),
      },
    },
  });
}

describe('同步历史', () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    stubStorage();
  });

  async function load() {
    vi.resetModules();
    return import('./syncHistory');
  }

  it('记一条就跑得回来：时刻、结果、条数都在', async () => {
    const { recordSyncRun, readSyncHistory } = await load();
    await recordSyncRun({
      kind: 'records',
      siteId: 'javdb',
      label: '已观看',
      startedAt: 1000,
      finishedAt: 6000,
      outcome: 'ok',
      message: '已观看同步完成',
      syncedCount: 12,
      skippedCount: 3,
      progressPercent: 100,
    });

    const list = await readSyncHistory();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: 'records',
      siteId: 'javdb',
      label: '已观看',
      outcome: 'ok',
      syncedCount: 12,
      skippedCount: 3,
      errorCount: 0,
      progressPercent: 100,
      lastPage: null,
    });
  });

  it('新的在前；同一次运行重复落账只留一条', async () => {
    const { recordSyncRun, readSyncHistory } = await load();
    await recordSyncRun({ kind: 'site', siteId: 'stripchat', label: 'StripChat', startedAt: 1000, outcome: 'failed', message: '没跑成' });
    await recordSyncRun({ kind: 'records', siteId: 'javdb', label: '已观看', startedAt: 2000, outcome: 'ok', message: '完成' });
    // 同一个开始时刻 + 同一来源 = 同一次运行，再落一次算覆盖
    await recordSyncRun({ kind: 'records', siteId: 'javdb', label: '已观看', startedAt: 2000, outcome: 'cancelled', message: '取消' });

    const list = await readSyncHistory();
    expect(list).toHaveLength(2);
    expect(list[0].startedAt).toBe(2000);
    expect(list[0].outcome).toBe('cancelled');
    expect(list[1].startedAt).toBe(1000);
  });

  it('超过保留条数时裁掉最旧的', async () => {
    const { recordSyncRun, readSyncHistory, SYNC_HISTORY_LIMIT } = await load();
    for (let i = 0; i < SYNC_HISTORY_LIMIT + 5; i++) {
      await recordSyncRun({ kind: 'cloud', label: '云端同步', startedAt: 1000 + i, outcome: 'ok', message: '完成' });
    }
    const list = await readSyncHistory();
    expect(list).toHaveLength(SYNC_HISTORY_LIMIT);
    // 最新的那条还在，最旧的五条被裁掉
    expect(list[0].startedAt).toBe(1000 + SYNC_HISTORY_LIMIT + 4);
    expect(list.some(item => item.startedAt === 1000)).toBe(false);
  });

  it('存储里是坏数据时整条丢掉，不修补也不猜', async () => {
    const { normalizeSyncHistory } = await load();
    const list = normalizeSyncHistory([
      { kind: 'cloud', label: '云端同步', startedAt: 10, finishedAt: 20, outcome: 'ok' },
      { kind: 'cloud', label: '', startedAt: 0, finishedAt: 20, outcome: 'ok' },
      { kind: 'nope', label: 'x', startedAt: 10, finishedAt: 20, outcome: 'ok' },
      { kind: 'cloud', label: 'x', startedAt: 10, finishedAt: 20, outcome: 'weird' },
      { kind: 'cloud', label: 'x', startedAt: 20, finishedAt: 10, outcome: 'ok' },
      'not-an-object',
      null,
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('云端同步');
    expect(list[0].syncedCount).toBe(0);
    expect(list[0].progressPercent).toBeNull();
  });

  it('存储读失败按"没有记录"处理，不抛错', async () => {
    const { readSyncHistory } = await load();
    store.sync_history_v1 = '坏掉的字符串';
    await expect(readSyncHistory()).resolves.toEqual([]);
  });
});
