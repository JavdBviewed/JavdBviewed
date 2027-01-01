/**
 * @file indexedDb.viewedChangeNotify.test.ts
 * @description 番号库写入成功后广播变化事件：只通知真正写入/变更的 id，批量合并为一条。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoRecord } from '../../types';

const { initDB, enqueueVideoChange, enqueueVideoChanges, scheduleEnqueue, notifyViewedChanged } = vi.hoisted(() => ({
  initDB: vi.fn(),
  enqueueVideoChange: vi.fn(),
  enqueueVideoChanges: vi.fn(),
  scheduleEnqueue: vi.fn((task?: () => void) => {
    if (typeof task === 'function') task();
  }),
  notifyViewedChanged: vi.fn(),
}));

vi.mock('./indexedDbConnection', () => ({
  initDB,
  resetDBConnection: vi.fn(),
}));

vi.mock('../../features/cloudSync/enqueueLocalChange', () => ({
  enqueueVideoChange,
  enqueueVideoChanges,
  scheduleEnqueue,
}));

vi.mock('./viewedChangeEvents', () => ({
  notifyViewedChanged,
}));

const T = 1_757_000_000_500;

function makeRecord(id: string, extra: Partial<VideoRecord> = {}): VideoRecord {
  return { id, title: id, status: 'viewed', createdAt: 1, updatedAt: 1, ...extra };
}

function makeFakeDb(initial: { viewedRecords?: Record<string, VideoRecord> } = {}) {
  const tables: Record<string, Record<string, unknown>> = {
    viewedRecords: { ...(initial.viewedRecords ?? {}) },
    viewedByTag: {},
    viewedByList: {},
    lists: {},
  };

  function rowKey(value: unknown): string {
    const row = value as { id?: unknown; key?: unknown } | null;
    return String(row?.id ?? row?.key ?? '');
  }

  function tableOf(name: string): Record<string, unknown> {
    const existing = tables[name];
    if (existing) return existing;
    const created: Record<string, unknown> = {};
    tables[name] = created;
    return created;
  }

  function makeStore(name: string) {
    const rows = tableOf(name);
    return {
      get: vi.fn(async (key: string) => rows[key]),
      getKey: vi.fn(async (key: string) => (Object.prototype.hasOwnProperty.call(rows, key) ? key : undefined)),
      add: vi.fn(async (value: unknown) => {
        const key = rowKey(value);
        if (Object.prototype.hasOwnProperty.call(rows, key)) throw new Error('ConstraintError');
        rows[key] = value;
        return key;
      }),
      put: vi.fn(async (value: unknown) => {
        const key = rowKey(value);
        rows[key] = value;
        return key;
      }),
      delete: vi.fn(async (key: string) => {
        delete rows[key];
      }),
      clear: vi.fn(async () => {
        for (const key of Object.keys(rows)) delete rows[key];
      }),
      getAll: vi.fn(async () => Object.values(rows)),
      getAllKeys: vi.fn(async () => Object.keys(rows)),
      index: vi.fn(() => ({ openCursor: vi.fn(async () => null) })),
    };
  }

  function makeTx() {
    return {
      objectStore: (name: string) => makeStore(name),
      store: makeStore('viewedRecords'),
      done: Promise.resolve(),
      abort: vi.fn(),
    };
  }

  return {
    transaction: vi.fn((_names: unknown, _mode?: unknown) => makeTx()),
    get: vi.fn(async (storeName: string, key: string) => tableOf(storeName)[key]),
    put: vi.fn(async (storeName: string, value: unknown) => {
      const key = rowKey(value);
      tableOf(storeName)[key] = value;
      return key;
    }),
    delete: vi.fn(async (storeName: string, key: string) => {
      delete tableOf(storeName)[key];
    }),
    getAll: vi.fn(async (storeName: string) => Object.values(tableOf(storeName))),
    getAllKeys: vi.fn(async (storeName: string) => Object.keys(tableOf(storeName))),
  };
}

/** 取出所有通知调用收到的 id 列表 */
function notifiedIdBatches(): string[][] {
  return notifyViewedChanged.mock.calls.map((call) => call[0] as string[]);
}

describe('viewed 写成功后的变化通知', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    initDB.mockReset();
    vi.spyOn(Date, 'now').mockReturnValue(T);
    vi.stubGlobal('IDBKeyRange', { only: (value: unknown) => ({ only: value }) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('viewedPut: 写入成功后通知 [id]，回收站保护跳过时不通知', async () => {
    const { viewedPut } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb());
    const result = await viewedPut(makeRecord('A-1'));
    expect(result).toEqual({ success: true });
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenCalledWith(['A-1']);

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-2': makeRecord('A-2', { deletedAt: 100 }) },
    }));
    const skipped = await viewedPut(makeRecord('A-2'));
    expect(skipped).toEqual({ success: true, skipped: true, reason: 'record_in_trash' });
    expect(notifyViewedChanged).not.toHaveBeenCalled();
  });

  it('viewedPut: 事务失败时不通知，错误原样抛出', async () => {
    const { viewedPut } = await import('./indexedDb');
    const db = makeFakeDb();
    db.transaction.mockImplementation(() => {
      const store = {
        get: vi.fn(async () => undefined),
        put: vi.fn(async () => {
          throw new Error('write fail');
        }),
        delete: vi.fn(async () => undefined),
      };
      return {
        objectStore: () => store,
        store,
        done: Promise.resolve(),
        abort: vi.fn(),
      };
    });
    initDB.mockResolvedValue(db);

    await expect(viewedPut(makeRecord('A-1'))).rejects.toThrow('write fail');
    expect(notifyViewedChanged).not.toHaveBeenCalled();
  });

  it('通知抛错不影响写入函数的返回值', async () => {
    const { viewedPut } = await import('./indexedDb');
    notifyViewedChanged.mockImplementationOnce(() => {
      throw new Error('notify boom');
    });
    initDB.mockResolvedValue(makeFakeDb());

    await expect(viewedPut(makeRecord('A-1'))).resolves.toEqual({ success: true });
  });

  it('viewedBulkPut: 一次通知全部实际写入 id（跳过回收站记录，远端回写也通知）', async () => {
    const { viewedBulkPut } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'B-2': makeRecord('B-2', { deletedAt: 9 }) },
    }));

    await viewedBulkPut(
      [makeRecord('A-1'), makeRecord('B-2'), makeRecord('C-3')],
      { skipCloudEnqueue: true },
    );

    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['A-1', 'C-3']]);
  });

  it('viewedPatchStatus / viewedPatchFavorite: 各通知一次 [id]', async () => {
    const { viewedPatchStatus, viewedPatchFavorite } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-1': makeRecord('A-1', { status: 'browsed' }) },
    }));

    await viewedPatchStatus('A-1', 'viewed');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-1']);

    await viewedPatchFavorite('A-1', true);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(2);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-1']);
  });

  it('viewedAddMissingMediaRecords: 只通知真正新增的 id，一次一条事件', async () => {
    const { viewedAddMissingMediaRecords } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-1': makeRecord('A-1', { videoCode: 'ABC-001' }) },
    }));

    const count = await viewedAddMissingMediaRecords([
      makeRecord('A-1', { videoCode: 'ABC-001' }),
      makeRecord('A-2', { videoCode: 'ABC-002' }),
    ]);

    expect(count).toBe(1);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['A-2']]);
  });

  it('viewedPatchListIds: 成员关系变化才通知；viewedBulkPatchListIds 合并为一条', async () => {
    const { viewedPatchListIds, viewedBulkPatchListIds } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-1': makeRecord('A-1', { listIds: ['L-1'] }) },
    }));

    const changed = await viewedPatchListIds('A-1', 'L-2', 'add');
    expect(changed.changed).toBe(true);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-1']);

    notifyViewedChanged.mockClear();
    const unchanged = await viewedPatchListIds('A-1', 'L-2', 'add');
    expect(unchanged.changed).toBe(false);
    expect(notifyViewedChanged).not.toHaveBeenCalled();

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: {
        'B-1': makeRecord('B-1', { listIds: [] }),
        'B-2': makeRecord('B-2', { listIds: ['L-1'] }),
        'B-3': makeRecord('B-3', { listIds: ['L-1'] }),
      },
    }));
    const bulk = await viewedBulkPatchListIds(['B-1', 'B-2', 'B-3'], 'L-1', 'add');
    expect(bulk).toEqual({ successCount: 3, failCount: 0 });
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['B-1']]);
  });

  it('viewedCleanInjectedSourceTags: dryRun 不通知，实际清理后通知受影响 id', async () => {
    const { viewedCleanInjectedSourceTags } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: {
        'A-1': makeRecord('A-1', { tags: ['Wiki', '剧情'], categories: ['xslist'] }),
      },
    }));

    await viewedCleanInjectedSourceTags({ dryRun: true, nowMs: T });
    expect(notifyViewedChanged).not.toHaveBeenCalled();

    await viewedCleanInjectedSourceTags({ nowMs: T });
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['A-1']]);
  });

  it('viewedReplaceAll: 全量替换后通知旧记录与新记录 id 的并集', async () => {
    const { viewedReplaceAll } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'OLD-1': makeRecord('OLD-1'), 'OLD-2': makeRecord('OLD-2') },
    }));

    const count = await viewedReplaceAll([makeRecord('NEW-1')]);

    expect(count).toBe(1);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['OLD-1', 'OLD-2', 'NEW-1']]);
  });

  it('viewedDelete / viewedBulkDelete: 命中记录才通知，批量合并一次', async () => {
    const { viewedDelete, viewedBulkDelete } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-1': makeRecord('A-1') },
    }));

    await viewedDelete('A-1');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-1']);
    await viewedDelete('NOPE');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'B-1': makeRecord('B-1'), 'B-2': makeRecord('B-2') },
    }));
    await viewedBulkDelete(['B-1', 'NOPE', 'B-2']);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['B-1', 'B-2']]);
  });

  it('viewedRestore / viewedBulkRestore: 只在真正恢复时通知，批量合并一次', async () => {
    const { viewedRestore, viewedBulkRestore } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: {
        'A-1': makeRecord('A-1'),
        'A-2': makeRecord('A-2', { deletedAt: 10 }),
      },
    }));

    await viewedRestore('A-1');
    expect(notifyViewedChanged).not.toHaveBeenCalled();
    await viewedRestore('A-2');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-2']);

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: {
        'B-1': makeRecord('B-1', { deletedAt: 10 }),
        'B-2': makeRecord('B-2'),
        'B-3': makeRecord('B-3', { deletedAt: 20 }),
      },
    }));
    await viewedBulkRestore(['B-1', 'B-2', 'B-3']);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['B-1', 'B-3']]);
  });

  it('viewedPurge / viewedBulkPurge / viewedPurgeExpired: 仅通知真正删除的记录', async () => {
    const { viewedPurge, viewedBulkPurge, viewedPurgeExpired } = await import('./indexedDb');
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'A-1': makeRecord('A-1') },
    }));

    await viewedPurge('A-1');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenLastCalledWith(['A-1']);
    await viewedPurge('NOPE');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: { 'B-1': makeRecord('B-1'), 'B-2': makeRecord('B-2') },
    }));
    await viewedBulkPurge(['B-1', 'NOPE', 'B-2']);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['B-1', 'B-2']]);

    notifyViewedChanged.mockClear();
    initDB.mockResolvedValue(makeFakeDb({
      viewedRecords: {
        'C-1': makeRecord('C-1', { deletedAt: T - 5000 }),
        'C-2': makeRecord('C-2', { deletedAt: T - 100 }),
      },
    }));
    const removed = await viewedPurgeExpired(1000);
    expect(removed).toBe(1);
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifiedIdBatches()).toEqual([['C-1']]);
  });

  it('patchMediaRecordMetadata: 写入成功后通知 [id]', async () => {
    const { patchMediaRecordMetadata } = await import('./indexedDbMediaMetadata');
    const before = makeRecord('media:abc', { videoCode: 'ABC-001', title: '旧标题' });
    initDB.mockResolvedValue(makeFakeDb({ viewedRecords: { 'media:abc': before } }));

    const next = await patchMediaRecordMetadata(before, { title: '新标题' });

    expect(next.title).toBe('新标题');
    expect(notifyViewedChanged).toHaveBeenCalledTimes(1);
    expect(notifyViewedChanged).toHaveBeenCalledWith(['media:abc']);
  });
});
