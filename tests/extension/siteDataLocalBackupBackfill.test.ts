/**
 * @file siteDataLocalBackupBackfill.test.ts
 * @description P7c-4b 本地历史回填器测试（假 IDB 扩展 openCursor + mock runtime context +
 * 真 SiteDataMutationSender/真 siteDataDatabase/真 multisiteDatabase 写路径）。
 * 覆盖：红→绿主案（三写点历史 → 同键同形状 mutation + 计数 + 标记落盘）、二次跑零重复、
 * 未登录零副作用、容量中断续跑（pending 签名层过滤）、stream 缺位挂起、records 已管理键跳过、
 * 与实时写钩子逐字同形状（断言=直接调 discoveryStateReadOps 的产物）。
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
  // store 名 → 当前所属库名（openDB 时登记；测试内两库 store 名互不重复）。
  const storeOwner = new Map<string, string>();
  const storeDb = (n: string) => storeOwner.get(n)!;
  // 惰性 store：rows 经 databases 实时解析，clearAll/重建后旧引用不失效。
  const makeStore = (name: string, keyPath: string, indexPaths: Map<string, string>): FakeStore => {
    const live = () => databases.get(storeDb(name))?.get(name)!;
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
      const indexPaths = new Map<string, string>(); // `${store}.${index}` → path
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

// runtime context 受控注入（sender 用真实现 + 内存 transport）。
const runtimeBox = vi.hoisted(() => ({ current: null as unknown, sender: null as unknown }));
vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  warmSiteDataRuntime: () => Promise.resolve(null),
  peekSiteDataRuntimeContext: () => runtimeBox.current,
  getSiteDataSenderForWrite: () => runtimeBox.sender,
  registerSiteDataReplayFlush: () => { /* 本文件不测装配口 */ },
}));

const { SiteDataMutationSender } = await import('../../apps/extension/src/features/siteData/siteDataMutation');
const hook = await import('../../apps/extension/src/features/siteData/siteDataWriteHook');
const backfill = await import('../../apps/extension/src/features/siteData/localBackupBackfill');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');
const multisite = await import('../../apps/extension/src/platform/storage/multisiteDatabase');
const { makeSiteDataLogicalKey } = await import('../../apps/extension/src/shared/protocols/siteDataPartition');
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import type { JcsValue } from '@javdb/sync-protocol';

const ENDPOINT: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42',
  schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1',
};
const STREAM_ID = '0123456789abcdef0123456789abcdef';
const SITE_DATA_DB = 'javdb_sitedata_v1';

function memoryTransport() {
  return { postTransactions: async () => ({ status: 599, bodyBytes: new Uint8Array() }) };
}

function setContext(capabilities: string[], streamId: string | null = STREAM_ID) {
  runtimeBox.current = { endpoint: ENDPOINT, capabilities, streamId, updatedAt: Date.now() };
  runtimeBox.sender = new SiteDataMutationSender(ENDPOINT, memoryTransport(), {});
}

async function queuedOps(): Promise<Record<string, unknown>[]> {
  const actions = await dbApi.listSiteDataActions(ENDPOINT, {});
  return actions.flatMap(a => (JSON.parse(a.requestJson) as { operations: Record<string, unknown>[] }).operations);
}

async function readBackfillState(): Promise<backfill.BackfillState | null> {
  const raw = await chrome.storage.local.get(backfill.BACKFILL_STATE_KEY);
  return (raw?.[backfill.BACKFILL_STATE_KEY] as backfill.BackfillState) ?? null;
}

function movieKey(ref: { siteId: string; kind: string; externalId: string }): string {
  return JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]);
}

function movieRow(ref: { siteId: string; kind: string; externalId: string }, status: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { key: movieKey(ref), schemaVersion: 1, ref, status, updatedAt: 1700000000000, bindingRevision: 0, ...extra };
}

function headRow(key: string, ref: Record<string, unknown>, fields: Record<string, unknown>, localeHint = 'zh-CN', observedAt = 1700000000000): Record<string, unknown> {
  return { key, schemaVersion: 1, revision: 3, observedAt, signature: `sig-${key}`, ref, sourceUrl: 'https://example.test/v/', localeHint, fields };
}

async function putLocal(store: 'movieStates' | 'sourceHeads', row: Record<string, unknown>): Promise<void> {
  const db = await multisite.openMultisiteDatabase();
  const tx = db.transaction(store, 'readwrite');
  await tx.store.put(row as never);
  await tx.done;
}

const REF_A = { siteId: 'javdb', kind: 'movie', externalId: 'ABC123' };
const REF_B = { siteId: 'javbus', kind: 'movie', externalId: 'XYZ789' };
const REF_C = { siteId: 'javdb', kind: 'movie', externalId: 'BRW404' };
const REF_D = { siteId: 'javdb', kind: 'movie', externalId: 'FAV520' };
const REF_W = { siteId: 'javdb', kind: 'work', externalId: 'WRK001' };

beforeAll(() => {
  (globalThis as Record<string, unknown>).IDBKeyRange = {
    lowerBound: (lower: string, lowerOpen?: boolean) => ({ lower, lowerOpen: !!lowerOpen }),
  };
});

beforeEach(async () => {
  await multisite.closeMultisiteDatabase();
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
  await dbApi.ensureSiteDataPartition(ENDPOINT);
  backfill.__resetLocalBackupBackfillForTests();
  await chrome.storage.local.remove(backfill.BACKFILL_STATE_KEY);
});

describe('runLocalBackupBackfill 主案（红→绿：历史记录 → 同键同形状 mutation）', () => {
  it('三写点历史全量回填：viewed 入队、非 viewed/非 movie 跳过、head 逐字段 observe、标记落盘', async () => {
    setContext(['identity-proof-facts/1']);
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    await putLocal('movieStates', movieRow(REF_B, 'viewed', { isFavorite: true }));
    await putLocal('movieStates', movieRow(REF_C, 'browsed'));
    // 边界：超长类别数组 + 多收藏列表的 viewed 记录 → 正常入队（形状不受本地负载大小影响）。
    await putLocal('movieStates', movieRow(REF_D, 'viewed', {
      isFavorite: true,
      listIds: Array.from({ length: 50 }, (_, i) => `list-${i}`),
      categories: Array.from({ length: 200 }, (_, i) => `超长类别名称-${i}中文测试`),
    }));
    await putLocal('movieStates', movieRow(REF_W, 'viewed')); // kind=work 无协议位 → 跳过
    await putLocal('sourceHeads', headRow('h1', REF_A, {
      title: { value: '标题甲', coverage: 'complete' },
      genres: { value: [{ ref: { siteId: 'javdb', kind: 'genre', externalId: 'g1' }, name: '题材一' }], coverage: 'partial' }, // 引擎壳 v1 必拒 → 跳过
    }));
    await putLocal('sourceHeads', headRow('h2', REF_B, {
      code: { value: 'XYZ-789', coverage: 'complete' },
      coverUrl: { value: 'https://cdn.test/c.jpg', coverage: 'complete' },
    }, 'ja-JP'));

    const result = await backfill.runLocalBackupBackfill({ batchSize: 2, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');

    const ops = await queuedOps();
    const stateOps = ops.filter(o => o.op === 'set-discovery-state');
    const observeOps = ops.filter(o => o.op === 'observe');
    // movie：仅 3 条 viewed（A/B/D）→ value=true；C 非 viewed、W 非 movie 跳过。
    expect(stateOps).toHaveLength(3);
    expect(stateOps.map(o => JSON.stringify(o.workKey)).sort()).toEqual([
      JSON.stringify(['work', 1, ['site', 1, 'javdb', 'movie', 'ABC123']]),
      JSON.stringify(['work', 1, ['site', 1, 'javbus', 'movie', 'XYZ789']]),
      JSON.stringify(['work', 1, ['site', 1, 'javdb', 'movie', 'FAV520']]),
    ].sort());
    // 与实时写钩子逐字同形状：同 ref 直接调 discoveryStateReadOps 的产物。
    const liveOpA = await hook.discoveryStateReadOps(REF_A as never, true);
    expect(stateOps.find(o => JSON.stringify(o.workKey) === JSON.stringify(liveOpA!.workKey))).toEqual(liveOpA);
    expect(stateOps.every(o => o.value === true && o.dimension === 'read' && o.baseRevision === 0)).toBe(true);
    // head：h1→title 1 条；h2→code+coverImage 2 条；partial 0 条。与实时钩子同矩阵。
    expect(observeOps).toHaveLength(3);
    const slots = observeOps.map(o => JSON.stringify((o as { sourceSlot: JcsValue[] }).sourceSlot)).sort();
    expect(slots).toContain(JSON.stringify(['field', 1, ['site', 1, 'javdb', 'movie', 'ABC123'], 'title', 'zh-Hans']));
    expect(slots).toContain(JSON.stringify(['field', 1, ['site', 1, 'javbus', 'movie', 'XYZ789'], 'code', 'und']));
    expect(slots).toContain(JSON.stringify(['field', 1, ['site', 1, 'javbus', 'movie', 'XYZ789'], 'coverImage', 'ja']));
    // 每 action ≤16 op（写钩子同一分批上限）。
    const actions = await dbApi.listSiteDataActions(ENDPOINT, {});
    for (const a of actions) {
      expect((JSON.parse(a.requestJson) as { operations: unknown[] }).operations.length).toBeLessThanOrEqual(hook.SITE_DATA_MAX_OPS_PER_ACTION);
    }
    // 计数 + 标记落盘。
    const counts = (result as { counts: backfill.BackfillCounts }).counts;
    expect(counts).toEqual({ moviesSeen: 5, movieOpsEnqueued: 3, movieOpsSkipped: 2, headsSeen: 2, headsProcessed: 2 });
    const state = await readBackfillState();
    expect(state).toMatchObject({ version: 1, done: true, paused: null, phase: 'head', movieCursor: null, headCursor: null });
    expect(state!.finishedAt).toBeTypeOf('number');
    expect(state!.counts).toEqual(counts);
  });

  it('二次调用零重复入队（done 标记短路）', async () => {
    setContext([]);
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    await putLocal('sourceHeads', headRow('h1', REF_A, { title: { value: 'T', coverage: 'complete' } }));
    expect((await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} })).status).toBe('done');
    const before = await dbApi.listSiteDataActions(ENDPOINT, {});
    backfill.__resetLocalBackupBackfillForTests(); // 模拟 SW 重启（内存态清空）
    const second = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(second.status).toBe('already-done');
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(before.length);
  });
});

describe('门槛与零副作用', () => {
  it('未登录/无 Cloud 配置：零入队、零扫描、零标记', async () => {
    runtimeBox.current = null;
    runtimeBox.sender = null;
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    await putLocal('sourceHeads', headRow('h1', REF_A, { title: { value: 'T', coverage: 'complete' } }));
    const result = await backfill.runLocalBackupBackfill({});
    expect(result).toEqual({ status: 'no-context' });
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
    expect(await readBackfillState()).toBeNull();
  });
});

describe('断点续跑与去重层', () => {
  /** 把 endpoints 行 controlActions 抬到指定值（上限 512）模拟 outbox 容量压力。
   *  注：set-discovery-state/observe 经 classifySiteDataActionKind 全部归 control 池（实时钩子同池）。 */
  async function inflateControlActions(value: number): Promise<void> {
    const rows = await dbApi.listSiteDataEndpoints();
    const store = h.getStore(SITE_DATA_DB, 'endpoints')!;
    for (const row of rows) {
      (row as unknown as { controlActions: number }).controlActions = value;
      await store.put(row as unknown as Record<string, unknown>);
    }
  }

  it('容量中断：paused=capacity + 断点持久化；腾空后续跑补齐且不重复', async () => {
    setContext([]);
    const refs = Array.from({ length: 5 }, (_, i) => ({ siteId: 'javdb', kind: 'movie', externalId: `VW${i}` }));
    for (const ref of refs) await putLocal('movieStates', movieRow(ref, 'viewed'));
    await inflateControlActions(511); // 仅剩 1 action 余量

    const first = await backfill.runLocalBackupBackfill({ batchSize: 2, yieldToEventLoop: async () => {} });
    expect(first.status).toBe('paused');
    expect((first as { paused: string }).paused).toBe('capacity');
    const paused = await readBackfillState();
    expect(paused!.done).toBe(false);
    expect(paused!.paused).toBe('capacity');
    expect(paused!.movieCursor).not.toBeNull(); // 断点已持久化
    const opsAfterFirst = await queuedOps();
    expect(opsAfterFirst.filter(o => o.op === 'set-discovery-state')).toHaveLength(2); // 第 1 批 2 op 已入队

    await inflateControlActions(10); // 腾空（下轮闹钟再触发）
    backfill.__resetLocalBackupBackfillForTests();
    const second = await backfill.runLocalBackupBackfill({ batchSize: 2, yieldToEventLoop: async () => {} });
    expect(second.status).toBe('done');
    const ops = await queuedOps();
    const stateOps = ops.filter(o => o.op === 'set-discovery-state');
    expect(stateOps).toHaveLength(5); // 无重复：总数恰 5
    expect(new Set(stateOps.map(o => JSON.stringify(o.workKey))).size).toBe(5);
    const counts = (second as { counts: backfill.BackfillCounts }).counts;
    expect(counts.movieOpsEnqueued).toBe(5); // 计数跨运行累计（首批 2 + 续跑 3）
    expect(counts.moviesSeen).toBe(7); // 中断批重扫（seen 累加）但入队不重复
  });

  it('pending 签名层：实时钩子已入队同键 op 时回填跳过（只补不改）', async () => {
    setContext([]);
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    // 模拟接线后实时钩子已为该键入队一条 pending mutation。
    await hook.noteSiteMovieStateChange({ ref: REF_A as never, previous: undefined, next: movieRow(REF_A, 'viewed') as never });
    const before = await queuedOps();
    expect(before).toHaveLength(1);
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    expect(await queuedOps()).toHaveLength(1); // 回填零新增
    const counts = (result as { counts: backfill.BackfillCounts }).counts;
    expect(counts.movieOpsSkipped).toBe(1);
    expect(counts.movieOpsEnqueued).toBe(0);
  });

  it('records 已管理键：同步记录存在（含 read=false）时不回填 true（防回滚云状态）', async () => {
    setContext([]);
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    const workKey = hook.workKeyArray(REF_A as never);
    await dbApi.putSiteDataRecord(ENDPOINT, {
      schemaVersion: 1, kind: 'discovery-state', key: makeSiteDataLogicalKey('discovery-state', [workKey, 'read']),
      revision: 7, deleted: false, payload: { value: false }, updatedAt: 1,
    });
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    expect(await queuedOps()).toHaveLength(0);
    expect((result as { counts: backfill.BackfillCounts }).counts.movieOpsSkipped).toBe(1);
  });
});

describe('stream 缺位挂起（head 阶段）', () => {
  it('无 streamId：movie 照回填，head 挂起 paused=stream 不 done；注册后续跑补齐 observe', async () => {
    setContext([], null);
    await putLocal('movieStates', movieRow(REF_A, 'viewed'));
    await putLocal('sourceHeads', headRow('h1', REF_A, { title: { value: 'T', coverage: 'complete' } }));

    const first = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(first.status).toBe('paused');
    expect((first as { paused: string }).paused).toBe('stream');
    const paused = await readBackfillState();
    expect(paused!.done).toBe(false);
    expect(paused!.headCursor).toBeNull();
    let ops = await queuedOps();
    expect(ops.filter(o => o.op === 'set-discovery-state')).toHaveLength(1);
    expect(ops.filter(o => o.op === 'observe')).toHaveLength(0);

    // stream 注册成功（同一 sender/ctx 形状，仅 streamId 到位）后续跑。
    runtimeBox.current = { ...(runtimeBox.current as object), streamId: STREAM_ID };
    backfill.__resetLocalBackupBackfillForTests();
    const second = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(second.status).toBe('done');
    ops = await queuedOps();
    expect(ops.filter(o => o.op === 'observe')).toHaveLength(1);
    expect(ops.filter(o => o.op === 'set-discovery-state')).toHaveLength(1); // movie 不重复
    expect((await readBackfillState())!.done).toBe(true);
  });
});
