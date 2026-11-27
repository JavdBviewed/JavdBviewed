import type { SyncEntity } from '@javdb/sync-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 新作品「本机删除」墓碑（决策 C）在同步落库路径上的行为。
 * 背景见 ./newWorkLocalDeletes.ts 头注释与工单
 * .trellis/tasks/11-22-test-hall/research/2026-11-24-newwork-deletion-decision.md
 */
const idbSpies = vi.hoisted(() => ({
  viewedBulkPut: vi.fn(),
  viewedGet: vi.fn(),
  actorsBulkPut: vi.fn(),
  actorsGet: vi.fn(),
  listsBulkPut: vi.fn(),
  listsGet: vi.fn(),
  newWorksBulkPut: vi.fn(),
  newWorksDelete: vi.fn(),
  newWorksGet: vi.fn(),
  initDB: vi.fn(),
}));
vi.mock('../../platform/storage/indexedDb', () => idbSpies);

const TOMB_KEY = 'newwork_local_deletes_v1';
const PENDING_KEY = 'cloud_sync_pending_v1';
const DELTA_KEY = 'cloud_sync_pending_delta_v1';

const newWork = (id: string, payload: Record<string, unknown> = {}, deletedAt?: number): SyncEntity => ({
  type: 'new_work',
  id,
  updatedAt: 1,
  payload: { id, title: `t-${id}`, ...payload },
  ...(deletedAt ? { deletedAt } : {}),
} as SyncEntity);

describe('new_work 本机删除墓碑：重拉不复活、远端墓碑让位', () => {
  let state: Record<string, unknown>;

  const storage = {
    local: {
      get: (keys: any, cb?: (items: Record<string, unknown>) => void) => {
        const names = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of names) if (k in state) out[k] = structuredClone(state[k]);
        if (cb) {
          queueMicrotask(() => cb(out));
          return undefined as any;
        }
        return Promise.resolve(out);
      },
      set: (items: Record<string, unknown>, cb?: () => void) => {
        Object.assign(state, structuredClone(items));
        if (cb) queueMicrotask(() => cb());
        return Promise.resolve();
      },
      remove: (keys: any, cb?: () => void) => {
        for (const k of (Array.isArray(keys) ? keys : [keys])) delete state[k];
        if (cb) queueMicrotask(() => cb());
        return Promise.resolve();
      },
    },
  };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    state = { [PENDING_KEY]: [], [DELTA_KEY]: {} };
    vi.stubGlobal('chrome', {
      runtime: { get lastError() { return undefined; } },
      storage,
      alarms: { create: vi.fn(), clear: vi.fn(), get: vi.fn(() => Promise.resolve(undefined)), onAlarm: { addListener: vi.fn() } },
    });
    // 同族判例（77a3eb29e / d2250e133 / 80d842233）：整张 cloudSync 图在钩子里求值，
    // 体内 import 命中缓存；断言零改动。
    return import('./extensionEntityStore');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const seedTombstone = async (id: string) => {
    const { markNewWorkLocallyDeleted } = await import('./newWorkLocalDeletes');
    await markNewWorkLocallyDeleted(id);
  };

  it('批量落库压制本机删过的 id，其余照常写入', async () => {
    await seedTombstone('gone');
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const store = createExtensionEntityStore();

    await store.applyRemote([newWork('gone'), newWork('kept')]);

    expect(idbSpies.newWorksBulkPut).toHaveBeenCalledTimes(1);
    const [written] = idbSpies.newWorksBulkPut.mock.calls[0] as [Array<{ id: string }>];
    expect(written.map((w) => w.id)).toEqual(['kept']);
    expect(idbSpies.newWorksDelete).not.toHaveBeenCalled();
  });

  it('本地写回同一行即撤销压制（扫描/用户路径，走 enqueue）', async () => {
    await seedTombstone('x');
    const { enqueueNewWorkChanges } = await import('./enqueueLocalChange');
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const store = createExtensionEntityStore();

    // 先确认压制生效
    await store.applyRemote([newWork('x')]);
    expect(idbSpies.newWorksBulkPut).not.toHaveBeenCalled();

    // 本地把它写回（skipCloudEnqueue 不为 true 的那条路）＝用户改主意
    idbSpies.newWorksBulkPut.mockClear();
    await enqueueNewWorkChanges([{ id: 'x', title: 'again' } as any]);
    await store.applyRemote([newWork('x')]);
    expect(idbSpies.newWorksBulkPut).toHaveBeenCalledTimes(1);
    expect((idbSpies.newWorksBulkPut.mock.calls[0] as [Array<{ id: string }>])[0][0].id).toBe('x');
  });

  it('远端墓碑会删除本地行并撤销痕迹（此后活行可再落库）', async () => {
    await seedTombstone('x');
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const store = createExtensionEntityStore();

    await store.applyRemote([newWork('x', {}, 12345)]);
    expect(idbSpies.newWorksDelete).toHaveBeenCalledWith('x');
    expect(idbSpies.newWorksBulkPut).not.toHaveBeenCalled();

    idbSpies.newWorksDelete.mockClear();
    idbSpies.newWorksBulkPut.mockClear();
    await store.applyRemote([newWork('x')]);
    expect(idbSpies.newWorksBulkPut).toHaveBeenCalledTimes(1);
    expect((idbSpies.newWorksBulkPut.mock.calls[0] as [Array<{ id: string }>])[0][0].id).toBe('x');
  });

  it('无墓碑时行为不变（回归保护）', async () => {
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const store = createExtensionEntityStore();

    await store.applyRemote([newWork('a'), newWork('b')]);

    expect(idbSpies.newWorksBulkPut).toHaveBeenCalledTimes(1);
    const ids = (idbSpies.newWorksBulkPut.mock.calls[0] as [Array<{ id: string }>])[0].map((w) => w.id);
    expect(ids).toEqual(['a', 'b']);
  });
});
