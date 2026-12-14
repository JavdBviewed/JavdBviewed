/**
 * @file siteDataSourceCloud.test.ts
 * @description sourceSubscriptions / sourceWorks 写入接到既有 site-data 通道：
 * put-subscription、ensure-discovery、set-discovery-state 与失败/去重语义。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const databases = new Map<string, Map<string, {
    rows: Map<string, Row>;
    keyPath: string;
    get(key: unknown): Promise<Row | undefined>;
    getAll(): Promise<Row[]>;
    put(row: Row): Promise<void>;
    delete(key: unknown): Promise<void>;
  }>>();
  const keyToString = (key: unknown): string => JSON.stringify(key);
  const openDB = async (dbName: string, _version: number, config?: { upgrade?: (db: unknown) => void }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
      config?.upgrade?.({
        createObjectStore: (name: string, opts?: { keyPath?: string }) => {
          const keyPath = opts?.keyPath ?? 'key';
          const rows = new Map<string, Row>();
          const store = {
            rows,
            keyPath,
            get: async (key: unknown) => rows.get(keyToString(key)),
            getAll: async () => [...rows.values()],
            put: async (row: Row) => { rows.set(keyToString(row[keyPath]), row); },
            delete: async (key: unknown) => { rows.delete(keyToString(key)); },
          };
          dbStores!.set(name, store);
          return { createIndex: () => ({ createIndex: () => undefined }) };
        },
      });
    }
    const makeTransaction = (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const inTx = new Map(names.map(name => [name, dbStores!.get(name)]));
      const byName = (name: string) => {
        const store = inTx.get(name);
        if (!store) throw new Error(`store not in transaction: ${name}`);
        return store;
      };
      return { store: byName(names[0]), objectStore: byName, done: Promise.resolve() };
    };
    return {
      transaction: (storeNames: string | string[]) => makeTransaction(storeNames),
      close: () => Promise.resolve(),
    };
  };
  return {
    clearAll: () => { databases.clear(); },
    openDB,
    putStoreRow: (dbName: string, storeName: string, row: Row) => {
      const store = databases.get(dbName)?.get(storeName);
      if (!store) throw new Error(`missing fake store ${dbName}/${storeName}`);
      store.rows.set(keyToString(row[store.keyPath]), row);
    },
  };
});
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

// 只给本地多站点库一个内存事务实现；写入函数本身与真实代码一致。
const multisite = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const stores = new Map<string, Map<string, Row>>();
  const ensureStore = (name: string) => {
    let table = stores.get(name);
    if (!table) { table = new Map(); stores.set(name, table); }
    return table;
  };
  const makeTransaction = (storeNames: string | string[]) => {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const storeApi = (name: string) => {
      const rows = ensureStore(name);
      return {
        get: async (key: unknown) => rows.get(JSON.stringify(key)),
        put: async (row: Row) => { rows.set(JSON.stringify(row.key), row); },
      };
    };
    return { store: storeApi(names[0]), objectStore: storeApi, done: Promise.resolve(), abort: () => undefined };
  };
  return {
    reset: () => stores.clear(),
    put: (name: string, row: Row) => { ensureStore(name).set(JSON.stringify(row.key), row); },
    get: (name: string, key: string) => ensureStore(name).get(JSON.stringify(key)),
    open: async () => ({ transaction: (names: string | string[]) => makeTransaction(names) }),
  };
});
vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: () => multisite.open(),
}));

const runtimeBox = vi.hoisted(() => ({ current: null as unknown, sender: null as unknown, warm: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  peekSiteDataRuntimeContext: () => runtimeBox.current,
  getSiteDataSenderForWrite: () => runtimeBox.sender,
  warmSiteDataRuntime: (reason: string) => runtimeBox.warm(reason),
  registerSiteDataReplayFlush: () => undefined,
}));

const { SiteDataMutationSender } = await import('../../apps/extension/src/features/siteData/siteDataMutation');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');
const store = await import('../../apps/extension/src/platform/storage/sourceSubscriptionStore');
const { actorKey } = await import('../../apps/extension/src/shared/protocols/sourceSubscription');
const { siteMovieKey } = await import('../../apps/extension/src/shared/protocols/siteMovie');
const { makeSiteDataLogicalKey, siteDataPartitionId } = await import('../../apps/extension/src/shared/protocols/siteDataPartition');
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import type { SourceSubscription, SourceDiscoveredWork } from '../../apps/extension/src/shared/protocols/sourceSubscription';

const ENDPOINT: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42',
  schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1',
};
const ACTOR = { siteId: 'javbus', kind: 'actor' as const, externalId: 'actor-1' };
const MOVIE = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-1' };
const SUB_KEY_ARRAY = ['subscription', 1, ['site', 1, 'javbus', 'actor', 'actor-1'], 'new-works'];
const WORK_KEY_ARRAY = ['work', 1, ['site', 1, 'javbus', 'movie', 'ABC-1']];

function subscription(revision = 1): SourceSubscription {
  return {
    key: actorKey(ACTOR), schemaVersion: 1, ref: ACTOR, name: '演员A',
    url: 'https://www.javbus.com/star/actor-1', revision, enabled: true, createdAt: 1, updatedAt: 1,
  };
}

function work(overrides: Partial<SourceDiscoveredWork> = {}): SourceDiscoveredWork {
  return {
    key: siteMovieKey(MOVIE), schemaVersion: 1,
    movie: {
      ref: MOVIE, localeHint: 'zh-Hans', sourceUrl: 'https://www.javbus.com/ABC-1', fields: {} as never,
    },
    sources: [{ subscriptionKey: actorKey(ACTOR), ref: ACTOR, name: '演员A', discoveredAt: 1 }],
    discoveredAt: 1, updatedAt: 1, isRead: false, isHidden: false, stateRevision: 0,
    ...overrides,
  };
}

function memoryTransport(status = 599) {
  return { postTransactions: async () => ({ status, bodyBytes: new Uint8Array() }) };
}

function setContext(transport = memoryTransport()) {
  runtimeBox.current = { endpoint: ENDPOINT, capabilities: [], streamId: '0123456789abcdef0123456789abcdef', updatedAt: Date.now() };
  runtimeBox.sender = new SiteDataMutationSender(ENDPOINT, transport, { sleep: async () => undefined });
  return runtimeBox.sender as InstanceType<typeof SiteDataMutationSender>;
}

async function settle(rounds = 120): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function queuedOps(): Promise<Record<string, unknown>[]> {
  const actions = await dbApi.listSiteDataActions(ENDPOINT, {});
  return actions.flatMap(a => (JSON.parse(a.requestJson) as { operations: Record<string, unknown>[] }).operations);
}

function seedMirrorRecord(kind: string, members: unknown[], revision: number): void {
  const logical = makeSiteDataLogicalKey(kind, members as never);
  h.putStoreRow('javdb_sitedata_v1', 'records', {
    key: [siteDataPartitionId(ENDPOINT), logical.keyHex],
    partitionId: siteDataPartitionId(ENDPOINT),
    record: { schemaVersion: 1, kind, key: logical, revision, deleted: false, payload: {}, updatedAt: 1 },
  });
}

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
  multisite.reset();
  runtimeBox.current = null;
  runtimeBox.sender = null;
  await dbApi.ensureSiteDataPartition(ENDPOINT);
});

describe('sourceSubscriptions → put-subscription', () => {
  it('本地写订阅成功并入队 put-subscription', async () => {
    setContext();
    const sub = await store.updateSourceSubscription(ACTOR, () => subscription());
    expect(sub.revision).toBe(1);
    await settle();
    const ops = await queuedOps();
    expect(ops).toEqual([{
      op: 'put-subscription',
      subscriptionKey: SUB_KEY_ARRAY,
      enabled: true,
      displayName: '演员A',
      baseRevision: 0,
    }]);
  });

  it('baseRevision 取本地 site-data 镜像记录 revision', async () => {
    setContext();
    seedMirrorRecord('subscription', [['site', 1, 'javbus', 'actor', 'actor-1'], 'new-works'], 4);
    await store.updateSourceSubscription(ACTOR, () => subscription());
    await settle();
    const ops = await queuedOps();
    expect(ops[0]).toMatchObject({ op: 'put-subscription', baseRevision: 4 });
  });

  it('重复写同一订阅不产生重复任务', async () => {
    setContext();
    await store.updateSourceSubscription(ACTOR, () => subscription(1));
    await settle();
    const previous = multisite.get('sourceSubscriptions', actorKey(ACTOR)) as unknown as SourceSubscription;
    await store.updateSourceSubscription(ACTOR, old => ({ ...old!, revision: 2, updatedAt: 2 }));
    await settle();
    expect(previous.revision).toBe(1);
    expect(await queuedOps()).toHaveLength(1);
  });

  it('云侧发送失败：本地写入仍成功，任务留在 outbox 等待重试', async () => {
    const sender = setContext(memoryTransport(599));
    const sub = await store.updateSourceSubscription(ACTOR, () => subscription());
    expect(sub.name).toBe('演员A');
    expect(multisite.get('sourceSubscriptions', actorKey(ACTOR))).toMatchObject({ name: '演员A' });
    await settle();
    await sender.pump(8);
    const actions = await dbApi.listSiteDataActions(ENDPOINT, {});
    expect(actions).toHaveLength(1);
    expect(actions[0].status).toBe('pending');
  });

  it('入队钩子失败不影响本地写入完成', async () => {
    runtimeBox.current = { endpoint: ENDPOINT, capabilities: [], streamId: null, updatedAt: Date.now() };
    runtimeBox.sender = { enqueueAction: async () => { throw new Error('synthetic-outbox-failure'); } };
    await expect(store.updateSourceSubscription(ACTOR, () => subscription())).resolves.toMatchObject({ name: '演员A' });
    await settle();
    expect(multisite.get('sourceSubscriptions', actorKey(ACTOR))).toMatchObject({ name: '演员A' });
  });
});

describe('sourceWorks → ensure-discovery / set-discovery-state', () => {
  it('commitSourceDiscoveryPage 新发现作品入队 ensure-discovery', async () => {
    setContext();
    multisite.put('sourceSubscriptions', subscription() as unknown as Record<string, unknown>);
    const movieInput = work().movie;
    await store.commitSourceDiscoveryPage(ACTOR, [movieInput], (sub, previous) => ({
      subscription: sub,
      works: previous.map((_, i) => work()),
    }));
    await settle();
    const ops = await queuedOps();
    expect(ops).toEqual([{
      op: 'ensure-discovery',
      discoveryKey: ['discovery', 1, ['site', 1, 'javbus', 'movie', 'ABC-1'], SUB_KEY_ARRAY],
      subscriptionRevision: 1,
      baseRevision: 0,
    }]);
  });

  it('ensure-discovery 带本地订阅 revision 与发现边镜像 baseRevision', async () => {
    setContext();
    multisite.put('sourceSubscriptions', subscription(3) as unknown as Record<string, unknown>);
    seedMirrorRecord('discovery', [['site', 1, 'javbus', 'movie', 'ABC-1'], SUB_KEY_ARRAY], 4);
    await store.commitSourceDiscoveryPage(ACTOR, [work().movie], (sub, previous) => ({
      subscription: { ...sub, revision: 3 },
      works: previous.map(() => work()),
    }));
    await settle();
    const ops = await queuedOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'ensure-discovery', subscriptionRevision: 3, baseRevision: 4 });
  });

  it('标记已读/隐藏按 isRead/isHidden 映射为 read/hidden 的 set-discovery-state', async () => {
    setContext();
    const row = work();
    multisite.put('sourceWorks', row as unknown as Record<string, unknown>);
    await store.updateSourceDiscovery(row.key, previous => ({
      ...previous, isRead: true, isHidden: true,
      stateChoices: { isRead: true, isHidden: true }, stateRevision: 1, updatedAt: 2,
    }));
    await settle();
    expect(await queuedOps()).toEqual([
      { op: 'set-discovery-state', workKey: WORK_KEY_ARRAY, dimension: 'read', value: true, baseRevision: 0 },
      { op: 'set-discovery-state', workKey: WORK_KEY_ARRAY, dimension: 'hidden', value: true, baseRevision: 0 },
    ]);
  });

  it('set-discovery-state 的 baseRevision 取本地状态记录镜像 revision', async () => {
    setContext();
    const row = work();
    multisite.put('sourceWorks', row as unknown as Record<string, unknown>);
    seedMirrorRecord('discovery-state', [WORK_KEY_ARRAY, 'hidden'], 5);
    await store.updateSourceDiscovery(row.key, previous => ({
      ...previous, isHidden: true, stateChoices: { isHidden: true }, stateRevision: 1, updatedAt: 2,
    }));
    await settle();
    const ops = await queuedOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'set-discovery-state', dimension: 'hidden', value: true, baseRevision: 5 });
  });

  it('只切换隐藏时仅发 hidden；同值重复写不再追加任务', async () => {
    setContext();
    const readRow = work({ isRead: true, stateChoices: { isRead: true }, stateRevision: 1 });
    multisite.put('sourceWorks', readRow as unknown as Record<string, unknown>);
    await store.updateSourceDiscovery(readRow.key, previous => ({
      ...previous, isHidden: true, stateChoices: { ...previous.stateChoices, isHidden: true }, stateRevision: 2, updatedAt: 2,
    }));
    await settle();
    let ops = await queuedOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'set-discovery-state', dimension: 'hidden', value: true });

    const hiddenRow = multisite.get('sourceWorks', readRow.key) as unknown as SourceDiscoveredWork;
    await store.updateSourceDiscovery(hiddenRow.key, previous => ({
      ...previous, isHidden: true, stateChoices: { ...previous.stateChoices, isHidden: true }, stateRevision: 3, updatedAt: 3,
    }));
    await settle();
    ops = await queuedOps();
    expect(ops).toHaveLength(1);
  });
});
