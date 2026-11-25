/**
 * @file siteDataPurge.test.ts
 * @description 失效服务端身份的本地状态清理（工单 2026-11-25-ticket-site-data-outbox-stranding）
 * 假 IDB：vi.mock('idb') 内存 Map 实现（与 siteDataPartition.test.ts 同一 harness，无 fake-indexeddb 依赖）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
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

  return { clearAll: () => { databases.clear(); }, openDB };
});
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

import type { SiteDataCloudEndpoint, SiteDataRecord } from '../../apps/extension/src/shared/protocols/siteDataPartition';
const { makeSiteDataLogicalKey } = await import('../../apps/extension/src/shared/protocols/siteDataPartition');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');

const endpointA: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud-a.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};
const endpointB: SiteDataCloudEndpoint = { ...endpointA, canonicalCloudUrl: 'https://cloud-b.example.com' };
const endpointSameUrlOtherAccount: SiteDataCloudEndpoint = { ...endpointA, accountId: 'acct-2' };

function candidateRecord(valueFingerprint: string): SiteDataRecord {
  const sourceSlot: (string | number | unknown[])[] = ['field', 1, ['site', 1, 'javbus', 'movie', 'ABC-001'], 'favorite', 'zh-Hans'];
  return {
    schemaVersion: 1,
    kind: 'source-candidate',
    key: makeSiteDataLogicalKey('candidate', [sourceSlot, 'complete', valueFingerprint]),
    revision: 1,
    deleted: false,
    payload: { value: { type: 'text', text: 'sample' } },
    updatedAt: 0,
  };
}

/** 流 id 必须是 128bit hex（4a §1.1），这里按用例名派生确定值。 */
function streamIdFor(seed: string): string {
  return Array.from(seed).map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').padEnd(32, '0').slice(0, 32);
}

/** 给某个服务端身份铺满各store的行：分区、待发（含 pending 与 isolated）、记录、游标、回执、流、观察槽。 */
async function seed(endpoint: SiteDataCloudEndpoint, actionId: string): Promise<void> {
  const partitionId = await dbApi.ensureSiteDataPartition(endpoint);
  await dbApi.enqueueSiteDataAction(endpoint, { actionId, kind: 'normal', requestJson: '{"op":"x"}', sizeBytes: 10 });
  await dbApi.putSiteDataRecord(endpoint, candidateRecord(`${actionId}-rec`));
  await dbApi.setSiteDataCursor(endpoint, 'transport', 'cursor-1');
  await dbApi.storeSiteDataReceipt(endpoint, actionId, { ok: true });
  await dbApi.registerSiteDataProducerStream(endpoint, streamIdFor(actionId));
  expect(partitionId).toBeTruthy();
}

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
});

describe('purgeSiteDataEndpointsExcept 失效服务端身份清理', () => {
  it('丢掉非当前身份的全部状态，并如实回报滞留的 pending 条数', async () => {
    await seed(endpointA, 'act-a');
    await seed(endpointB, 'act-b');

    const res = await dbApi.purgeSiteDataEndpointsExcept(endpointA);

    expect(res).toEqual({
      removedEndpoints: 1,
      removedPartitions: 1,
      removedRecords: 1,
      removedActions: 1,
      strandedPending: 1,
      staleHosts: ['cloud-b.example.com'],
    });
    // 当前身份毫发无损
    expect(await dbApi.listSiteDataEndpoints()).toHaveLength(1);
    expect((await dbApi.listSiteDataEndpoints())[0].accountId).toBe('acct-1');
    expect(await dbApi.listSiteDataActions(endpointA)).toHaveLength(1);
    expect(await dbApi.getSiteDataRecord(endpointA, candidateRecord('act-a-rec').key)).toBeDefined();
    expect(await dbApi.getSiteDataCursor(endpointA, 'transport')).toBe('cursor-1');
    expect(await dbApi.getSiteDataReceipt(endpointA, 'act-a')).toBeDefined();
    // 旧身份的行真没了（按其分区口径查）
    expect(await dbApi.listSiteDataActions(endpointB)).toHaveLength(0);
    expect(await dbApi.listSiteDataPartitions(endpointB)).toHaveLength(0);
  });

  it('同 URL 换账号也算失效身份（endpointKey 含 accountId）', async () => {
    await seed(endpointA, 'act-a');
    await seed(endpointSameUrlOtherAccount, 'act-other');

    const res = await dbApi.purgeSiteDataEndpointsExcept(endpointA);

    expect(res.removedEndpoints).toBe(1);
    expect(res.staleHosts).toEqual(['cloud-a.example.com']);
    expect(await dbApi.listSiteDataEndpoints()).toHaveLength(1);
    expect(await dbApi.listSiteDataActions(endpointSameUrlOtherAccount)).toHaveLength(0);
  });

  it('当前身份自己的隔离分区保留（4a §2.4 待对账，不在本次清理范围）', async () => {
    await seed(endpointA, 'act-epoch1');
    const epoch1Partition = await dbApi.ensureSiteDataPartition(endpointA);
    const epoch2 = { ...endpointA, datasetEpoch: 'epoch-2' } as SiteDataCloudEndpoint;
    await dbApi.ensureSiteDataPartition(epoch2);
    // 换 epoch 只把旧分区行标 isolated；待发行状态由 bootstrap 侧显式 isolate（同 endpointKey 内）
    expect(await dbApi.isolateSiteDataActions(epoch2)).toBe(1);

    const res = await dbApi.purgeSiteDataEndpointsExcept(epoch2);

    expect(res).toMatchObject({ removedEndpoints: 0, removedPartitions: 0, removedActions: 0, strandedPending: 0 });
    expect(await dbApi.listSiteDataPartitions(epoch2)).toHaveLength(2);
    const carried = await dbApi.listSiteDataActions(epoch2, { partitionId: epoch1Partition, includeIsolated: true });
    expect(carried.map(row => row.status)).toEqual(['isolated']);
  });

  it('无滞留时早退：不改动任何行，也不抛错', async () => {
    await seed(endpointA, 'act-a');
    const before = await dbApi.listSiteDataEndpoints();

    const res = await dbApi.purgeSiteDataEndpointsExcept(endpointA);

    expect(res.removedEndpoints).toBe(0);
    expect(res.staleHosts).toEqual([]);
    expect(await dbApi.listSiteDataEndpoints()).toEqual(before);
    expect(await dbApi.listSiteDataActions(endpointA)).toHaveLength(1);
  });
});
