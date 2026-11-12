/**
 * @file siteDataPartition.test.ts
 * @description 3.0 新域独立 IDB 分区：分区绑定、epoch 隔离、逻辑键/记录预算、outbox 容量（4a §1.1/§2.4/§4.5/§6.1，母本§7.4）
 * 假 IDB：vi.mock('idb') 内存 Map 实现（无 fake-indexeddb 依赖）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JcsValue } from '@javdb/sync-protocol';

const h = vi.hoisted(() => {
  // 内存假 IDB：从 openDB 的 upgrade 回调捕获 keyPath/index，行为对齐 idb 库语义。
  // 每行 put 都存独立快照，get 返回原对象（与真实 IDB 一致），便于断言与可变更新。
  const INDEX_PATHS: Record<string, string> = { 'by-partition': 'partitionId' };
  const keyToString = (key: unknown): string => JSON.stringify(key);

  interface FakeStore {
    rows: Map<string, Record<string, unknown>>;
    index(name: string): { getAll(key: unknown): Promise<Record<string, unknown>[]> };
    get(key: unknown): Promise<Record<string, unknown> | undefined>;
    getAll(): Promise<Record<string, unknown>[]>;
    put(row: Record<string, unknown>): Promise<void>;
    delete(key: unknown): Promise<void>;
  }

  const databases = new Map<string, Map<string, FakeStore>>();

  const createStore = (name: string, keyPath: string): FakeStore => {
    const rows = new Map<string, Record<string, unknown>>();
    return {
      rows,
      index: (indexName: string) => {
        const path = INDEX_PATHS[indexName] ?? indexName;
        return { getAll: async (key: unknown) => [...rows.values()].filter(row => row[path] === key) };
      },
      get: async (key: unknown) => rows.get(keyToString(key)),
      getAll: async () => [...rows.values()],
      put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), row); },
      delete: async (key: unknown) => { rows.delete(keyToString(key)); },
    };
  };

  const openDB = async (dbName: string, _version: number, config?: { upgrade?: (db: { createObjectStore: (name: string, opts?: { keyPath?: string }) => { createIndex: (name: string, path?: string | string[]) => { createIndex: () => { createIndex: () => {} } } } }) => void }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
      if (config?.upgrade) {
        config.upgrade({
          createObjectStore: (name, opts) => {
            const store = createStore(name, opts?.keyPath ?? 'key');
            dbStores!.set(name, store);
            return { createIndex: () => ({ createIndex: () => ({ createIndex: () => ({}) }) }) };
          },
        });
      }
    }
    const makeTransaction = (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const inTx = new Map(names.map(name => [name, dbStores!.get(name)]));
      const byName = (name: string) => {
        const store = inTx.get(name);
        if (!store) throw new Error(`store not in transaction: ${name}`);
        return store;
      };
      const tx: Record<string, unknown> = {
        store: names.length === 1 ? inTx.get(names[0]) : byName,
        objectStore: byName,
        done: Promise.resolve(),
        abort: () => { throw new Error('abort'); },
      };
      for (const name of names) tx[name] = inTx.get(name);
      return tx;
    };
    return {
      transaction: (storeNames: string | string[]) => makeTransaction(storeNames),
      close: async () => { databases.delete(dbName); },
    };
  };

  return {
    clearAll: () => { databases.clear(); },
    openDB,
  };
});
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

import type { SiteDataCloudEndpoint, SiteDataRecord } from '../../apps/extension/src/shared/protocols/siteDataPartition';
const {
  SITE_DATA_RECORD_MAX_BYTES,
  bytesToHex,
  jcsStats,
  makeSiteDataLogicalKey,
  normalizeCloudUrl,
  siteDataEndpointKey,
  siteDataPartitionId,
  validateSiteDataRecordBudget,
  SiteDataPartitionError,
} = await import('../../apps/extension/src/shared/protocols/siteDataPartition');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};
const endpointEpoch2: SiteDataCloudEndpoint = { ...endpoint, datasetEpoch: 'epoch-2' };

function candidateRecord(valueFingerprint: string): SiteDataRecord {
  // SourceSlot 成员是 SiteRef 逻辑键的嵌套数组（4a §1.1 逐字结构）。
  const sourceSlot: (string | number | unknown[])[] = ['field', 1, ['site', 1, 'javbus', 'movie', 'ABC-001'], 'favorite', 'zh-Hans'];
  const key = makeSiteDataLogicalKey('candidate', [sourceSlot, 'complete', valueFingerprint]);
  return {
    schemaVersion: 1,
    kind: 'source-candidate',
    key,
    revision: 1,
    deleted: false,
    payload: { value: { type: 'text', text: 'sample' } },
    updatedAt: 0,
  };
}

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
});

describe('normalizeCloudUrl / 分区绑定', () => {
  it('strips trailing slashes and keeps port', () => {
    expect(normalizeCloudUrl('https://cloud.example.com/')).toBe('https://cloud.example.com');
    expect(normalizeCloudUrl('https://cloud.example.com:8443/')).toBe('https://cloud.example.com:8443');
    expect(normalizeCloudUrl('  https://cloud.example.com/a  ')).toBe('https://cloud.example.com/a');
  });
  it('rejects non-http(s) and empty input', () => {
    expect(() => normalizeCloudUrl('ftp://cloud.example.com')).toThrow(SiteDataPartitionError);
    expect(() => normalizeCloudUrl('')).toThrow(SiteDataPartitionError);
  });
  it('partition id is the JCS literal of the six-tuple and deterministic', () => {
    const id = siteDataPartitionId(endpoint);
    expect(id).toBe('["id",1,"https://cloud.example.com","1","acct-1",1,"epoch-1"]');
    expect(siteDataPartitionId({ ...endpoint })).toBe(id);
    expect(siteDataEndpointKey(endpoint)).toBe('["endpoint",1,"https://cloud.example.com","1","acct-1","dev-1"]');
  });
  it('epoch change produces a new partition; other fields unchanged keeps it', () => {
    const id1 = siteDataPartitionId(endpoint);
    expect(siteDataPartitionId(endpointEpoch2)).not.toBe(id1);
    expect(siteDataPartitionId({ ...endpoint, deviceId: 'dev-2' })).toBe(id1);
  });
  it('rejects non-canonical url, bad instanceId, missing epoch/device', () => {
    expect(() => siteDataPartitionId({ ...endpoint, canonicalCloudUrl: 'https://cloud.example.com/' })).toThrow('non-canonical-cloud-url');
    expect(() => siteDataPartitionId({ ...endpoint, instanceId: '0' })).toThrow('instance-id');
    expect(() => siteDataPartitionId({ ...endpoint, datasetEpoch: '' })).toThrow('dataset-epoch');
    expect(() => siteDataPartitionId({ ...endpoint, deviceId: '' })).toThrow('device-id');
  });
});

describe('逻辑键（4a §1.1）', () => {
  it('builds the canonical array and canonical UTF-8 bytes/hex', () => {
    const key = makeSiteDataLogicalKey('site', ['javbus', 'movie', 'ABC-001']);
    expect(key.keyJson).toBe('["site",1,"javbus","movie","ABC-001"]');
    expect(key.keyHex).toBe(bytesToHex(new TextEncoder().encode(key.keyJson)));
    expect(key.sizeBytes).toBe(new TextEncoder().encode(key.keyJson).length);
  });
  it('enforces literal members per key family', () => {
    expect(makeSiteDataLogicalKey('legacy', ['video', 'V-1']).label).toBe('legacy');
    expect(() => makeSiteDataLogicalKey('legacy', ['actor', 'A-1'])).toThrow('logical-key-literal');
    expect(makeSiteDataLogicalKey('subscription', ['site:1', 'new-works']).keyJson).toContain('"new-works"');
    expect(() => makeSiteDataLogicalKey('subscription', ['site:1', 'top'])).toThrow('logical-key-literal');
    expect(() => makeSiteDataLogicalKey('discovery-state', ['work:1', 'done'])).toThrow('logical-key-literal');
    expect(() => makeSiteDataLogicalKey('decision', ['actor', 'x'])).toThrow('logical-key-literal');
    expect(() => makeSiteDataLogicalKey('candidate', ['slot:1', 'full', 'f'.repeat(64)])).toThrow('logical-key-literal');
  });
  it('enforces member counts and unknown labels', () => {
    expect(() => makeSiteDataLogicalKey('site', ['javbus'])).toThrow('logical-key-members');
    expect(() => makeSiteDataLogicalKey('bogus', ['x'])).toThrow('unknown-logical-key');
  });
  it('rejects keys over 4096 canonical bytes', () => {
    expect(() => makeSiteDataLogicalKey('site', ['javbus', 'movie', 'x'.repeat(5000)])).toThrow('logical-key-too-large');
  });
});

describe('记录预算（母本§2.1.2）', () => {
  it('jcsStats matches the strictJson counting semantics', () => {
    const stats = jcsStats({ a: 1, b: [2, 3] } as never);
    expect(stats).toEqual({ bytes: 17, depth: 2, nodes: 7 });
  });
  it('accepts a live record within budget', () => {
    validateSiteDataRecordBudget(candidateRecord('a'.repeat(64)));
  });
  it('rejects bad revision / unknown kind / missing payload', () => {
    const ok = candidateRecord('b'.repeat(64));
    expect(() => validateSiteDataRecordBudget({ ...ok, revision: 0 })).toThrow('revision');
    expect(() => validateSiteDataRecordBudget({ ...ok, revision: -1 })).toThrow('revision');
    expect(() => validateSiteDataRecordBudget({ ...ok, kind: 'bogus' as never })).toThrow('record-kind');
    expect(() => validateSiteDataRecordBudget({ ...ok, deleted: false, payload: null })).toThrow('payload-required');
  });
  it('keeps tombstone payload and accepts deleted=true', () => {
    const tomb = { ...candidateRecord('c'.repeat(64)), deleted: true };
    validateSiteDataRecordBudget(tomb);
  });
  it('rejects over-byte and over-depth records', () => {
    const ok = candidateRecord('d'.repeat(64));
    expect(() => validateSiteDataRecordBudget({ ...ok, payload: { big: 'x'.repeat(SITE_DATA_RECORD_MAX_BYTES) } })).toThrow('record-budget');
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 34; i++) deep = { next: deep };
    expect(() => validateSiteDataRecordBudget({ ...ok, payload: deep })).toThrow('record-budget');
  });
});

describe('独立 IDB 分区（javdb_sitedata_v1）', () => {
  it('creates endpoint and active partition exactly once', async () => {
    const partitionId = await dbApi.ensureSiteDataPartition(endpoint);
    await dbApi.ensureSiteDataPartition(endpoint);
    const endpoints = await dbApi.listSiteDataEndpoints();
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0].currentPartitionId).toBe(partitionId);
    const partitions = await dbApi.listSiteDataPartitions(endpoint);
    expect(partitions).toHaveLength(1);
    expect(partitions[0].status).toBe('active');
  });
  it('epoch change isolates the old partition without deleting its data', async () => {
    const record = candidateRecord('e'.repeat(64));
    await dbApi.putSiteDataRecord(endpoint, record);
    await dbApi.setSiteDataCursor(endpoint, 'transport', 'cursor-1');
    const oldPartitionId = await dbApi.ensureSiteDataPartition(endpoint);
    const newPartitionId = await dbApi.ensureSiteDataPartition(endpointEpoch2);
    expect(newPartitionId).not.toBe(oldPartitionId);
    const partitions = (await dbApi.listSiteDataPartitions(endpoint)).sort((a, b) => a.createdAt - b.createdAt);
    expect(partitions.map(p => p.status)).toEqual(['isolated', 'active']);
    // 旧分区记录保留，且不在新 epoch 受理。
    const current = await dbApi.getSiteDataRecord(endpointEpoch2, record.key);
    expect(current).toBeUndefined();
    const all = await dbApi.listSiteDataRecords(endpointEpoch2, { includeIsolatedPartitions: true });
    expect(all.map(row => row.partitionId)).toContain(oldPartitionId);
    // 旧 cursor 不在新 epoch 自动取用。
    expect(await dbApi.getSiteDataCursor(endpointEpoch2, 'transport')).toBeUndefined();
  });
  it('round-trips records within the current partition', async () => {
    const record = candidateRecord('f'.repeat(64));
    await dbApi.putSiteDataRecord(endpoint, record);
    const read = await dbApi.getSiteDataRecord(endpoint, record.key);
    expect(read).toEqual(expect.objectContaining({ kind: 'source-candidate', revision: 1, deleted: false }));
    await expect(dbApi.putSiteDataRecord(endpoint, { ...record, revision: 0 })).rejects.toThrow('revision');
  });
  it('stores opaque records for unknown sites verbatim', async () => {
    const unknownSiteRecord = {
      kind: 'site-anchor',
      key: ['site', 1, 'fixture-site', 'movie', 'F-1'],
      revision: 3,
      deleted: false,
      payload: { url: 'https://fixture.example/1' },
    };
    await dbApi.upsertSiteDataOpaque(endpoint, { siteId: 'fixture-site', record: unknownSiteRecord, cursor: 'tok-9' });
    const rows = await dbApi.listSiteDataOpaque(endpoint);
    expect(rows).toHaveLength(1);
    expect(rows[0].record.record).toEqual(unknownSiteRecord);
    expect(rows[0].record.cursor).toBe('tok-9');
  });
  it('keeps old-epoch outbox entries counted when switching epoch (no reset)', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'a-1', kind: 'normal', requestJson: '{"x":1}', sizeBytes: 100 });
    await dbApi.ensureSiteDataPartition(endpointEpoch2);
    const isolated = await dbApi.isolateSiteDataActions(endpointEpoch2);
    expect(isolated).toBe(1);
    const endpoints = await dbApi.listSiteDataEndpoints();
    expect(endpoints[0].normalActions).toBe(1);
    expect(endpoints[0].normalBytes).toBe(100);
    const current = await dbApi.listSiteDataActions(endpointEpoch2);
    expect(current).toHaveLength(0);
    const all = await dbApi.listSiteDataActions(endpointEpoch2, { includeIsolated: true });
    expect(all).toHaveLength(0);
    const oldPartition = (await dbApi.listSiteDataPartitions(endpoint)).find(p => p.status === 'isolated');
    expect(oldPartition).toBeDefined();
    const inOld = await dbApi.listSiteDataActions(endpointEpoch2, { partitionId: oldPartition!.partitionId, includeIsolated: true });
    expect(inOld.map(row => row.status)).toEqual(['isolated']);
  });
  it('enforces normal outbox byte and action budgets, rejects with zero half-write', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'a-full', kind: 'normal', requestJson: 'x', sizeBytes: 64 * 1024 * 1024 });
    await expect(dbApi.enqueueSiteDataAction(endpoint, { actionId: 'a-over', kind: 'normal', requestJson: 'y', sizeBytes: 1 }))
      .rejects.toThrow('outbox-capacity');
    const endpoints = await dbApi.listSiteDataEndpoints();
    expect(endpoints[0].normalActions).toBe(1);
    expect(endpoints[0].normalBytes).toBe(64 * 1024 * 1024);
  });
  it('enforces control outbox budget independently', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'c-full', kind: 'control', requestJson: 'x', sizeBytes: 8 * 1024 * 1024 });
    await expect(dbApi.enqueueSiteDataAction(endpoint, { actionId: 'c-over', kind: 'control', requestJson: 'y', sizeBytes: 1 }))
      .rejects.toThrow('outbox-capacity');
  });
  it('removes an action on ACK and restores capacity', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'ack-1', kind: 'normal', requestJson: '{}', sizeBytes: 42 });
    expect((await dbApi.listSiteDataActions(endpoint)).length).toBe(1);
    await dbApi.removeSiteDataAction(endpoint, 'ack-1');
    const endpoints = await dbApi.listSiteDataEndpoints();
    expect(endpoints[0].normalBytes).toBe(0);
    expect(endpoints[0].normalActions).toBe(0);
    expect((await dbApi.listSiteDataActions(endpoint)).length).toBe(0);
  });
  it('stores receipts per partition and finds old-epoch receipts by actionId', async () => {
    await dbApi.storeSiteDataReceipt(endpoint, 'act-1', { status: 'accepted', changeSeq: 7 });
    await dbApi.ensureSiteDataPartition(endpointEpoch2);
    const found = await dbApi.getSiteDataReceipt(endpointEpoch2, 'act-1');
    expect(found).toBeDefined();
    expect(found!.receipt).toEqual({ status: 'accepted', changeSeq: 7 });
    expect(found!.partitionId).not.toBe(siteDataPartitionId(endpointEpoch2));
  });
  it('keeps cursor writes per partition', async () => {
    await dbApi.setSiteDataCursor(endpoint, 'bootstrap', JSON.stringify({ done: true, watermark: 'H1' }));
    expect(await dbApi.getSiteDataCursor(endpoint, 'bootstrap')).toBe(JSON.stringify({ done: true, watermark: 'H1' }));
  });
});
