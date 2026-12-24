/**
 * @file syncHistory.test.ts
 * @description 同步历史：一次一条、坏的整条丢、写失败不影响同步；重画前等一次写队列
 * @module platform/storage
 *
 * MUTATION NOTES（12-04 变异验证读数，临时植入 → 本文件红 → 当场还原）：
 * - M1 把 `waitForSyncHistoryWrites()` 的函数体改成 `await Promise.resolve()`（等个寂寞）
 *   → **1 条红**：`界面重画前等一次写队列：排上的那笔写完才算等到`，
 *   读数 `expected true to be false`（还没落地就被判成"等到了"，页面照旧读到写入前那张表）。
 * - 还原后重跑：`Tests 7 passed (7)`。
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

  it('旧记录没有阶段/总页数字段照样读；新记录的中断结果与阶段页码保留', async () => {
    const { normalizeSyncHistory } = await load();
    const list = normalizeSyncHistory([
      { id: 'old', kind: 'records', siteId: 'javdb', label: '想看', startedAt: 10, finishedAt: 20, outcome: 'failed', message: '旧数据', lastPage: 3 },
      {
        id: 'new', kind: 'records', siteId: 'javdb', label: '已观看+想看', startedAt: 30, finishedAt: 40,
        outcome: 'interrupted', message: '控制台页面关闭或刷新，同步中途停止', lastPage: 4, totalPages: 67,
        stageName: '想看', syncedCount: 73,
      },
    ]);
    const oldOne = list.find(item => item.id === 'old');
    const newOne = list.find(item => item.id === 'new');
    expect(oldOne?.stageName).toBeNull();
    expect(oldOne?.totalPages).toBeNull();
    expect(newOne).toMatchObject({
      outcome: 'interrupted',
      stageName: '想看',
      totalPages: 67,
      lastPage: 4,
      syncedCount: 73,
    });
  });

  it('存储读失败按"没有记录"处理，不抛错', async () => {
    const { readSyncHistory } = await load();
    store.sync_history_v1 = '坏掉的字符串';
    await expect(readSyncHistory()).resolves.toEqual([]);
  });

  it('界面重画前等一次写队列：排上的那笔写完才算等到', async () => {
    const { recordSyncRun, readSyncHistory, waitForSyncHistoryWrites } = await load();
    // 把写入扣住：真实翻车就是这样——记一条不等它写完，页面已经听到消息要重画了
    let release: (() => void) | null = null;
    const local = (chrome as unknown as { storage: { local: { set: ReturnType<typeof vi.fn> } } })
      .storage.local;
    local.set.mockImplementation((items: Record<string, unknown>, cb?: () => void) => {
      release = () => {
        Object.assign(store, structuredClone(items));
        cb?.();
      };
      return undefined;
    });
    const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

    // 不 await：与 `dashboard/tabs/sync.ts` / `dataSync/index.ts` 里 `void recordSyncRun(...)` 同形状
    void recordSyncRun({
      kind: 'records',
      siteId: 'javdb',
      label: '已观看',
      startedAt: 1000,
      outcome: 'failed',
      message: '用户未登录，请先登录 JavDB 账号',
    });
    let settled = false;
    const waiting = waitForSyncHistoryWrites().then(() => { settled = true; });
    await tick();
    await tick();

    // 还没落地：等不得算白等，读也读不到（表里只放真写进去的记录）
    expect(settled).toBe(false);
    await expect(readSyncHistory()).resolves.toHaveLength(0);

    release?.();
    await waiting;

    expect(settled).toBe(true);
    const list = await readSyncHistory();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ outcome: 'failed', label: '已观看' });
  });

  it('没有排上的写入时，等一次立刻就走；写失败也算等到', async () => {
    const { recordSyncRun, waitForSyncHistoryWrites } = await load();
    await waitForSyncHistoryWrites();

    const local = (chrome as unknown as { storage: { local: { set: ReturnType<typeof vi.fn> } } })
      .storage.local;
    local.set.mockImplementation((_items: Record<string, unknown>, cb?: () => void) => {
      // 写失败：存储那头一声不响地回调（真机上 quota 满 / 上下文失效都是这个形状）
      cb?.();
      return undefined;
    });
    void recordSyncRun({ kind: 'cloud', label: '云端同步', startedAt: 1000, outcome: 'ok', message: '完成' });
    await expect(waitForSyncHistoryWrites()).resolves.toBeUndefined();
  });
});
