/**
 * @file legacyInheritance.test.ts
 * @description 逻辑合并第3批 3a：旧库 javdb_v1.viewedRecords 存量一次性继承（schemaVersion=2）+
 * 旧库写点联动桥（防复活）测试。假 IDB（样板=siteDataLocalBackupBackfill.test.ts，扩展 db 级 get/put/delete）
 * + 双假库（javdb_v1 / javdb_multisite_v1）+ 真 indexedDb.ts 写点（mock enqueueLocalChange）。
 * 覆盖任务书 ①-⑦：映射完整性 / 二次运行零新增 / kill-switch / 已有行不被覆写 / 复活回归 /
 * reset 只删继承行 / 断点续跑幂等。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type FakeStore = {
    rows: Map<string, Record<string, unknown>>;
    keyPath: string;
    index(name: string, path?: string): { getAll(key: unknown): Promise<Record<string, unknown>[]> };
    get(key: unknown): Promise<Record<string, unknown> | undefined>;
    getAll(): Promise<Record<string, unknown>[]>;
    put(row: Record<string, unknown>): Promise<void>;
    delete(key: unknown): Promise<void>;
    createIndex(name: string, path?: string | string[]): unknown;
    openCursor(range?: { lower?: string; lowerOpen?: boolean } | null): Promise<FakeCursor | null>;
  };
  type FakeCursor = { key: string; value: Record<string, unknown>; continue(): Promise<FakeCursor | null> };
  const databases = new Map<string, Map<string, FakeStore>>();
  const keyToString = (key: unknown): string => JSON.stringify(key);
  const storeOwner = new Map<string, string>();
  const makeStore = (name: string, keyPath: string, indexPaths: Map<string, string>): FakeStore => {
    const live = () => databases.get(storeOwner.get(name)!)?.get(name)!;
    return {
      rows: new Map(),
      keyPath,
      index: (indexName: string, path?: string) => ({
        getAll: async (key: unknown) => {
          const p2 = path ?? indexPaths.get(`${name}.${indexName}`) ?? 'partitionId';
          return [...live().rows.values()].filter(row => row[p2] === key);
        },
      }),
      get: async (key: unknown) => live().rows.get(keyToString(key)),
      getAll: async () => [...live().rows.values()],
      put: async (row: Record<string, unknown>) => { live().rows.set(keyToString(row[keyPath]), row); },
      delete: async (key: unknown) => { live().rows.delete(keyToString(key)); },
      createIndex: (n: string, ip?: string | string[]) => {
        if (typeof ip === 'string') indexPaths.set(`${name}.${n}`, ip);
        return { createIndex: () => { void 0; } };
      },
      openCursor: async (range) => {
        const rows = live().rows;
        let keys = [...rows.keys()].sort();
        if (range && typeof range.lower === 'string' && range.lowerOpen) keys = keys.filter(k => k > range.lower!);
        let i = 0;
        const next = async (): Promise<FakeCursor | null> => {
          if (i >= keys.length) return null;
          const key = keys[i++];
          return { key, value: rows.get(key)!, continue: next };
        };
        return next();
      },
    };
  };
  type FakeUpgradeDb = {
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      createIndex: (name: string, path?: string | string[]) => { createIndex: (name: string, path?: string | string[]) => void };
    };
  };
  const openDB = async (dbName: string, _version: number, config?: { upgrade?: (db: FakeUpgradeDb, oldVersion: number, newVersion: number, tx: { objectStore: (n: string) => FakeStore }) => void }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
      const indexPaths = new Map<string, string>();
      config?.upgrade?.({
        createObjectStore: (name, opts) => {
          const store = makeStore(name, opts?.keyPath ?? 'key', indexPaths);
          dbStores!.set(name, store);
          storeOwner.set(name, dbName);
          return {
            createIndex: (n: string, ip?: string | string[]) => {
              if (typeof ip === 'string') indexPaths.set(`${name}.${n}`, ip);
              return { createIndex: () => { void 0; } };
            },
          };
        },
      }, 0, _version, { objectStore: (n: string) => dbStores!.get(n)! });
    }
    const makeTransaction = (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const inTx = new Map(names.map(n => [n, databases.get(dbName)!.get(n)!]));
      const byName = (n: string) => {
        const store = inTx.get(n);
        if (!store) throw new Error(`store not in transaction: ${n}`);
        return store;
      };
      const tx: Record<string, unknown> = {
        store: names.length === 1 ? inTx.get(names[0]) : byName,
        objectStore: byName,
        done: Promise.resolve(),
        abort: () => { throw new Error('abort'); },
      };
      for (const n of names) tx[n] = inTx.get(n);
      return tx;
    };
    return {
      transaction: (storeNames: string | string[]) => makeTransaction(storeNames),
      close: async () => { databases.delete(dbName); },
      // idb 的 db 级快捷方法（viewedDelete/继承器直用 db.get/put/delete('store', …)）。
      get: async (storeName: string, key: unknown) => databases.get(dbName)?.get(storeName)?.get(key),
      put: async (storeName: string, value: Record<string, unknown>) => {
        const store = databases.get(dbName)?.get(storeName)!;
        await store.put(value);
        return value[store.keyPath];
      },
      delete: async (storeName: string, key: unknown) => databases.get(dbName)?.get(storeName)?.delete(key),
    };
  };
  return {
    clearAll: () => { databases.clear(); storeOwner.clear(); },
    openDB,
    getStore: (dbName: string, storeName: string) => databases.get(dbName)?.get(storeName),
  };
});
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

// 旧库上云队列：拦下真实副作用，只留可断言的 spy（scheduleEnqueue 立即回调以观察入队动作）。
const cloudSpy = vi.hoisted(() => {
  const enqueueVideoChange = vi.fn();
  const enqueueVideoChanges = vi.fn();
  return {
    enqueueVideoChange,
    enqueueVideoChanges,
    scheduleEnqueue: vi.fn((fn: () => void) => { fn(); }),
  };
});
vi.mock('../../apps/extension/src/features/cloudSync/enqueueLocalChange', () => cloudSpy);

const inherit = await import('../../apps/extension/src/features/siteData/legacyInheritance');
const multisite = await import('../../apps/extension/src/platform/storage/multisiteDatabase');
const legacyConn = await import('../../apps/extension/src/platform/storage/indexedDbConnection');
const indexedDb = await import('../../apps/extension/src/platform/storage/indexedDb');
const { siteMovieKey } = await import('../../apps/extension/src/shared/protocols/siteMovie');
// 预热桥模块图：indexedDb 写点里的动态 import 首次需 vite transform（可能跨宏任务），
// 本环境 setup/chrome.ts:276 全局 vi.useFakeTimers()、真实定时器永不触发——先静态加载，
// 后续运行时动态 import 走模块缓存，仅微任务即可解析。
await import('../../apps/extension/src/features/siteData/legacyWriteBridge');

const MULTI_DB = 'javdb_multisite_v1';
const LEGACY_DB = 'javdb_v1';
const T0 = 1500000000000;

const ref = (siteId: string, externalId: string) => ({ siteId, kind: 'movie' as const, externalId });
const mKey = (siteId: string, externalId: string) => siteMovieKey(ref(siteId, externalId));

const multiStore = () => h.getStore(MULTI_DB, 'movieStates')!;
const legacyStore = () => h.getStore(LEGACY_DB, 'viewedRecords')!;

// —— 旧库语料（keyPath=id；假库内按 JSON.stringify(id) 字典序扫描）——
function legacyRecords(): Record<string, unknown>[] {
  return [
    { // 富字段 viewed：用户资产/媒体覆盖/播放进度/收藏/清单/类别/演员全有。
      id: 'A1', title: '标题一号', videoCode: 'ABP-001', status: 'viewed',
      tags: ['T1', 't2'], userTags: ['U1'], userNotes: '备注一', userRating: 8,
      actors: ['演员甲', '演员乙'], categories: ['g1'], listIds: ['L1'],
      isFavorite: true, favoritedAt: 1600000000000,
      mediaStateOverrides: { inLibrary: true, realWatched: false },
      sourceType: 'emby', sourceId: 'e-item-1', positionMs: 1000, durationMs: 9000, completed: false,
      createdAt: 1500000000000, updatedAt: 1600000100000,
      javdbUrl: 'https://javdb.test/v/a1', enhancedData: { whatever: true }, favoriteIndexed: 1,
    },
    { // 最小 browsed：title 空白 → 回退 videoCode；大量旧库字段缺席。
      id: 'A2', title: ' ', videoCode: 'STU-222', status: 'browsed',
      createdAt: 1500000001000, updatedAt: 1600000200000, releaseDate: '2020-01-01',
    },
    { // 联动测试用最小行。
      id: 'A3', title: '三号', status: 'browsed', createdAt: 1500000002000, updatedAt: 1600000300000,
    },
    { // 与新库 BIND 行同键 → skippedExists，桥也不得动它。
      id: 'B1', title: '绑定旧行', status: 'browsed', createdAt: 1500000003000, updatedAt: 1500000001000,
    },
    { // 与新库手工行同键 → skippedExists。
      id: 'DUP001', title: '重复番号', status: 'viewed', createdAt: 1500000004000, updatedAt: 1500000002000,
    },
    { id: 'media:abcdef', title: '别名键行', status: 'viewed', updatedAt: 1600000400000 },
    { id: 'TOMB', title: '墓碑行', status: 'want', deletedAt: 1600000500000, updatedAt: 1600000500000 },
    { id: '', title: '非法空id', status: 'untracked', updatedAt: 1600000600000 },
  ];
}

function movieRow(siteId: string, externalId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: mKey(siteId, externalId), schemaVersion: 1, ref: ref(siteId, externalId),
    status: 'viewed', updatedAt: T0, bindingRevision: 0,
    ...extra,
  };
}

// —— 新库预置语料 ——
function seededMovieRows(): Record<string, unknown>[] {
  return [
    movieRow('javbus', 'DUP001', { status: 'want', title: '手工行', updatedAt: 1500000003000 }),
    movieRow('javbus', 'B1', { status: 'viewed', bindingRevision: 3, legacyRecordId: 'B1', updatedAt: 1500000002000 }),
    movieRow('javdb', 'GESY-102', { bindingRevision: 2, legacyRecordId: 'G-1', updatedAt: 1700000000000 }),
    movieRow('javbus', 'ONLYMAN', { title: '手工非继承', updatedAt: 1500000004000 }),
  ];
}

async function seedAll(): Promise<void> {
  await legacyConn.initDB();
  await multisite.openMultisiteDatabase();
  for (const row of legacyRecords()) await legacyStore().put(row);
  for (const row of seededMovieRows()) await multiStore().put(row);
}

function snapshot(store: ReturnType<typeof multiStore> | ReturnType<typeof legacyStore>): string {
  return JSON.stringify([...store.rows.entries()].sort());
}

async function readState(): Promise<Record<string, unknown> | null> {
  const raw = await chrome.storage.local.get(inherit.LEGACY_INHERIT_STATE_KEY);
  return (raw?.[inherit.LEGACY_INHERIT_STATE_KEY] as Record<string, unknown>) ?? null;
}

/** 微任务冲刷：setup/chrome.ts 全局 vi.useFakeTimers()，本套件一律不用真实定时器。 */
async function flushMicrotasks(turns = 300): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

/** 冲刷微任务后轮询断言（每轮先冲刷再判定；fire-and-forget 桥接的确定性等待手段）。 */
async function waitBridge(pred: () => Promise<boolean>): Promise<boolean> {
  for (let round = 0; round < 10; round++) {
    await flushMicrotasks();
    if (await pred()) return true;
  }
  return false;
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).IDBKeyRange = {
    lowerBound: (lower: string, lowerOpen?: boolean) => ({ lower, lowerOpen: !!lowerOpen }),
    only: (v: unknown) => ({ lower: v, upper: v }),
  };
});

beforeEach(async () => {
  legacyConn.resetDBConnection();
  await multisite.closeMultisiteDatabase();
  h.clearAll();
  vi.clearAllMocks();
  await chrome.storage.local.remove([inherit.LEGACY_INHERIT_STATE_KEY, inherit.LEGACY_INHERIT_DISABLE_STORAGE_KEY]);
});

describe('①映射完整性：纯旧库存量导入', () => {
  it('A1 富字段逐字对得上；A2 回退 videoCode；updatedAt 沿用旧库原值；计数与不变式成立', async () => {
    await seedAll();
    const legacyA1 = JSON.parse(JSON.stringify(legacyStore().rows.get(JSON.stringify('A1'))));
    const result = await inherit.runLegacyInheritanceOnce();
    expect(result.status).toBe('done');

    const rowA1 = await multiStore().get(mKey('javbus', 'A1'));
    const { inheritedAt, ...restA1 } = rowA1 as Record<string, unknown>;
    expect(inheritedAt).toBeTypeOf('number');
    expect(restA1).toEqual({
      key: mKey('javbus', 'A1'), schemaVersion: 2,
      ref: ref('javbus', 'A1'), status: 'viewed',
      tags: ['T1', 't2'], userTags: ['U1'], userNotes: '备注一', userRating: 8,
      actors: ['演员甲', '演员乙'], categories: ['g1'], listIds: ['L1'],
      isFavorite: true, favoritedAt: 1600000000000,
      mediaStateOverrides: { inLibrary: true, realWatched: false },
      sourceType: 'emby', sourceId: 'e-item-1', positionMs: 1000, durationMs: 9000, completed: false,
      title: '标题一号',
      createdAt: 1500000000000,
      // 保持旧库 updatedAt（不刷 now）——读并库「新者胜」零回归的硬指标。
      updatedAt: 1600000100000,
      bindingRevision: 0, legacyRecordId: 'A1',
    });
    // 旧库真源字段不得混进继承行。
    expect('javdbUrl' in restA1).toBe(false);
    expect('enhancedData' in restA1).toBe(false);
    expect('favoriteIndexed' in restA1).toBe(false);
    expect('releaseDate' in restA1).toBe(false);
    expect(rowA1!.updatedAt).toBe(legacyA1.updatedAt);

    const rowA2 = await multiStore().get(mKey('javbus', 'A2')) as Record<string, unknown>;
    const { inheritedAt: ihA2, ...restA2 } = rowA2;
    expect(ihA2).toBeTypeOf('number');
    expect(restA2).toEqual({
      key: mKey('javbus', 'A2'), schemaVersion: 2,
      ref: ref('javbus', 'A2'), status: 'browsed',
      title: 'STU-222', createdAt: 1500000001000, updatedAt: 1600000200000,
      bindingRevision: 0, legacyRecordId: 'A2',
    });

    // 行数 = 4 预置 + 3 继承（A1/A2/A3；B1、DUP001 撞键跳过）。
    expect(multiStore().rows.size).toBe(7);
    const state = await readState();
    expect(state).toMatchObject({
      done: true, lastKey: null,
      processed: 8, inherited: 3, skippedExists: 2, skippedTombstone: 1, skippedMediaAlias: 1, skippedInvalid: 1,
    });
    expect(state!.finishedAt).toBeTypeOf('number');
    expect(state!.processed).toBe(
      (state!.inherited as number) + (state!.skippedExists as number) + (state!.skippedTombstone as number)
      + (state!.skippedMediaAlias as number) + (state!.skippedInvalid as number),
    );
    // TOMB/media:/空id 未入库。
    expect(await multiStore().get(mKey('javbus', 'TOMB'))).toBeUndefined();
    expect(await multiStore().get(mKey('javbus', 'media:abcdef'))).toBeUndefined();
    expect(await multiStore().get(mKey('javbus', ''))).toBeUndefined();
  });
});

describe('②二次运行零新增', () => {
  it('done 后直接再跑：already-done 零副作用', async () => {
    await seedAll();
    const first = await inherit.runLegacyInheritanceOnce();
    expect(first.status).toBe('done');
    const rowsAfterFirst = snapshot(multiStore());
    const stateAfterFirst = await readState();
    const second = await inherit.runLegacyInheritanceOnce();
    expect(second.status).toBe('already-done');
    expect(snapshot(multiStore())).toBe(rowsAfterFirst);
    expect(await readState()).toEqual(stateAfterFirst);
  });

  it('抹掉断点标记重扫：零新增、skippedExists=3、行内容逐字节不变', async () => {
    await seedAll();
    const first = await inherit.runLegacyInheritanceOnce();
    expect(first.status).toBe('done');
    const rowsAfterFirst = snapshot(multiStore());
    await chrome.storage.local.remove(inherit.LEGACY_INHERIT_STATE_KEY);
    const again = await inherit.runLegacyInheritanceOnce();
    expect(again.status).toBe('done');
    // 本次运行增量：全部命中 skippedExists（含预置 DUP001/B1），零新增。
    expect(again.run).toMatchObject({ processed: 8, inherited: 0, skippedExists: 5, skippedTombstone: 1, skippedMediaAlias: 1, skippedInvalid: 1 });
    expect(snapshot(multiStore())).toBe(rowsAfterFirst);
  });
});

describe('③kill-switch：jdb.legacyInheritDisabled=1', () => {
  it('关闭态：零写入、零断点标记、既有断点逐字节不变、零上云副作用', async () => {
    await seedAll();
    const partial = {
      version: 1, startedAt: 1, updatedAt: 1, lastKey: '"A1"',
      processed: 2, inherited: 1, skippedExists: 0, skippedTombstone: 0, skippedMediaAlias: 0, skippedInvalid: 1,
      done: false, finishedAt: null,
    };
    await chrome.storage.local.set({
      [inherit.LEGACY_INHERIT_DISABLE_STORAGE_KEY]: '1',
      [inherit.LEGACY_INHERIT_STATE_KEY]: partial,
    });
    const rowsBefore = snapshot(multiStore());
    const legacyBefore = snapshot(legacyStore());
    const result = await inherit.runLegacyInheritanceOnce();
    expect(result.status).toBe('disabled');
    expect(snapshot(multiStore())).toBe(rowsBefore);
    expect(snapshot(legacyStore())).toBe(legacyBefore);
    expect(await readState()).toEqual(partial);
    expect(cloudSpy.scheduleEnqueue).not.toHaveBeenCalled();
    expect(cloudSpy.enqueueVideoChange).not.toHaveBeenCalled();
  });
});

describe('④新库已有行不被继承覆写', () => {
  it('仅存新库的站点行（含 bindingRevision≥1 BIND 行）逐字节不变', async () => {
    await seedAll();
    const dupBefore = JSON.parse(JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'DUP001')))));
    const b1Before = JSON.parse(JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'B1')))));
    const gesyBefore = JSON.parse(JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javdb', 'GESY-102')))));
    await inherit.runLegacyInheritanceOnce();
    const dupAfter = await multiStore().get(mKey('javbus', 'DUP001'));
    expect(JSON.stringify(dupAfter)).toBe(JSON.stringify(dupBefore));
    expect((dupAfter as Record<string, unknown>).inheritedAt).toBeUndefined();
    expect((dupAfter as Record<string, unknown>).updatedAt).toBe(1500000003000);
    expect(JSON.stringify(await multiStore().get(mKey('javbus', 'B1')))).toBe(JSON.stringify(b1Before));
    expect(JSON.stringify(await multiStore().get(mKey('javdb', 'GESY-102')))).toBe(JSON.stringify(gesyBefore));
  });
});

describe('⑤复活回归：旧库写点联动继承行', () => {
  it('viewedDelete/viewedBulkDelete 删继承行；status/favorite 变更跟进；BIND 行不受桥影响；旧库上云链路照旧', async () => {
    await seedAll();
    const done = await inherit.runLegacyInheritanceOnce();
    expect(done.status).toBe('done');

    const b1Before = JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'B1'))));
    const dupBefore = JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'DUP001'))));

    // 单删：旧库打墓碑 → 继承行消失。
    cloudSpy.scheduleEnqueue.mockClear();
    cloudSpy.enqueueVideoChange.mockClear();
    await indexedDb.viewedDelete('A1');
    expect(await waitBridge(async () => !(await multiStore().get(mKey('javbus', 'A1'))))).toBe(true);
    const legacyTomb = await legacyStore().get('A1');
    expect((legacyTomb as Record<string, unknown>).deletedAt).toBeTypeOf('number');
    // 旧库自身的云队列不受桥影响，照常入队。
    expect(cloudSpy.enqueueVideoChange).toHaveBeenCalledTimes(1);
    // 重复删（行已不在）不再制造新行。
    await indexedDb.viewedDelete('A1');
    await flushMicrotasks();
    expect(await multiStore().get(mKey('javbus', 'A1'))).toBeUndefined();

    // 批删。
    await indexedDb.viewedBulkDelete(['A2', 'media:abcdef', 'TOMB', 'B1']);
    expect(await waitBridge(async () => !(await multiStore().get(mKey('javbus', 'A2'))))).toBe(true);
    // B1 是 BIND 行（bindingRevision=3、无 inheritedAt）→ 桥绝不动它。
    expect(JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'B1'))))).toBe(b1Before);
    // DUP001（手工行、无 inheritedAt）同样不受任何影响。
    expect(JSON.stringify(multiStore().rows.get(JSON.stringify(mKey('javbus', 'DUP001'))))).toBe(dupBefore);

    // 状态变更：继承行跟进 status/updatedAt，保留 inheritedAt/schemaVersion/其余继承字段。
    const a3Before = await multiStore().get(mKey('javbus', 'A3')) as Record<string, unknown>;
    expect(a3Before!.status).toBe('browsed');
    expect(a3Before!.updatedAt).toBe(1600000300000);
    await indexedDb.viewedPatchStatus('A3', 'viewed');
    expect(await waitBridge(async () => {
      const r = await multiStore().get(mKey('javbus', 'A3')) as Record<string, unknown> | undefined;
      return !!r && r.status === 'viewed' && (r.updatedAt as number) > 1600000300000;
    })).toBe(true);
    const a3After = await multiStore().get(mKey('javbus', 'A3')) as Record<string, unknown>;
    expect(a3After!.schemaVersion).toBe(2);
    expect(a3After!.inheritedAt).toBe(a3Before!.inheritedAt);
    expect(a3After!.legacyRecordId).toBe('A3');
    expect(a3After!.title).toBe('三号');
    expect(a3After!.bindingRevision).toBe(0);

    // 收藏变更同步。
    await indexedDb.viewedPatchFavorite('A3', true);
    expect(await waitBridge(async () => {
      const r = await multiStore().get(mKey('javbus', 'A3')) as Record<string, unknown> | undefined;
      return !!r && r.isFavorite === true;
    })).toBe(true);
  });
});

describe('⑥resetLegacyInheritance：只删继承行', () => {
  it('删且仅删 inheritedAt 行；手工/BIND/仅新库行与旧库逐字节不动；断点标记清除；幂等；关闭态仍可回滚', async () => {
    await seedAll();
    const legacyBefore = snapshot(legacyStore());
    const done = await inherit.runLegacyInheritanceOnce();
    expect(done.status).toBe('done');
    const survivors = [mKey('javbus', 'DUP001'), mKey('javbus', 'B1'), mKey('javdb', 'GESY-102'), mKey('javbus', 'ONLYMAN')]
      .map(k => JSON.parse(JSON.stringify(multiStore().rows.get(JSON.stringify(k)))))
      .filter(r => r !== null);
    expect(survivors).toHaveLength(4);

    const result = await inherit.resetLegacyInheritance();
    expect(result.deleted).toBe(3);
    expect(multiStore().rows.size).toBe(4);
    for (const k of [mKey('javbus', 'A1'), mKey('javbus', 'A2'), mKey('javbus', 'A3')]) {
      expect(await multiStore().get(k)).toBeUndefined();
    }
    expect([...multiStore().rows.values()].every(r => (r as Record<string, unknown>).inheritedAt === undefined)).toBe(true);
    // 留存行逐字节不变（updatedAt 未被回滚动作改写）。
    for (const [i, k] of [mKey('javbus', 'DUP001'), mKey('javbus', 'B1'), mKey('javdb', 'GESY-102'), mKey('javbus', 'ONLYMAN')].entries()) {
      expect(JSON.stringify(await multiStore().get(k))).toBe(JSON.stringify(survivors[i]));
    }
    // 旧库零改动。
    expect(snapshot(legacyStore())).toBe(legacyBefore);
    // 断点标记清除；二次 reset 幂等。
    expect(await readState()).toBeNull();
    expect((await inherit.resetLegacyInheritance()).deleted).toBe(0);

    // kill-switch 置位时回滚仍可执行（回滚不受开关门控）。
    await chrome.storage.local.set({ [inherit.LEGACY_INHERIT_DISABLE_STORAGE_KEY]: '1' });
    await chrome.storage.local.set({ [inherit.LEGACY_INHERIT_STATE_KEY]: { done: true, finishedAt: 1 } });
    const result2 = await inherit.resetLegacyInheritance();
    expect(result2.deleted).toBe(0);
    expect(await readState()).toBeNull();
  });
});

describe('⑦断点续跑：中途抛错后重跑幂等', () => {
  it('batchSize=2 在第3次 put 抛错 → 断点停在已成功前缀；撤障重跑计数与一次跑完一致', async () => {
    // 基线：同语料一次跑完的最终计数向量。
    await seedAll();
    const baseline = await inherit.runLegacyInheritanceOnce();
    expect(baseline.status).toBe('done');
    const baselineState = await readState();
    const baselineVector = {
      processed: baselineState!.processed, inherited: baselineState!.inherited, skippedExists: baselineState!.skippedExists,
      skippedTombstone: baselineState!.skippedTombstone, skippedMediaAlias: baselineState!.skippedMediaAlias, skippedInvalid: baselineState!.skippedInvalid,
      done: baselineState!.done, lastKey: baselineState!.lastKey,
    };

    // 故障注入重跑。
    await legacyConn.resetDBConnection();
    await multisite.closeMultisiteDatabase();
    h.clearAll();
    await chrome.storage.local.remove(inherit.LEGACY_INHERIT_STATE_KEY);
    await seedAll();
    const store = multiStore();
    const origPut = store.put.bind(store);
    let putCalls = 0;
    store.put = async (row: Record<string, unknown>) => {
      if (++putCalls === 3) throw new Error('injected-put-failure');
      return origPut(row);
    };
    await expect(inherit.runLegacyInheritanceOnce({ batchSize: 2, yieldToEventLoop: async () => {} })).rejects.toThrow('injected-put-failure');
    const mid = await readState();
    expect(mid!.done).toBe(false);
    expect(mid!.lastKey).toBeTruthy();
    expect(mid!.error).toBeTypeOf('string');
    // 抛错行未被计数、未被写入：processed=inherited+skips 不变式仍在。
    expect(mid!.processed).toBe((mid!.inherited as number) + (mid!.skippedExists as number) + (mid!.skippedTombstone as number) + (mid!.skippedMediaAlias as number) + (mid!.skippedInvalid as number));

    store.put = origPut;
    const resumed = await inherit.runLegacyInheritanceOnce({ batchSize: 2, yieldToEventLoop: async () => {} });
    expect(resumed.status).toBe('done');
    const finalState = await readState();
    expect(finalState!.error).toBeUndefined();
    const finalVector = {
      processed: finalState!.processed, inherited: finalState!.inherited, skippedExists: finalState!.skippedExists,
      skippedTombstone: finalState!.skippedTombstone, skippedMediaAlias: finalState!.skippedMediaAlias, skippedInvalid: finalState!.skippedInvalid,
      done: finalState!.done, lastKey: finalState!.lastKey,
    };
    expect(finalVector).toEqual(baselineVector);
    // 行数与基线一致且无重复 put（继承行全部 schemaVersion=2）。
    expect(multiStore().rows.size).toBe(7);
    expect([...multiStore().rows.values()].filter(r => (r as Record<string, unknown>).schemaVersion === 2)).toHaveLength(3);
  });
});
