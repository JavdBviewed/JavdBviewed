/**
 * @file siteDataMessageRouter.test.ts
 * @description 3.0 新域消息路由（W4b slice 8 最小版）：
 * SITE_DATA:STATUS 分区清单+镜像计数+outbox 待发/隔离+transport 游标（含隔离分区只读）；
 * SITE_DATA:CONTROL_OP 只收八个控制操作、完整 4a 校验链（非法 op/字段校验失败/endpoint 非法均拒绝零写入）、
 * 控制池入队应答 seq+actionId（64-hex）、preconditions 进请求正文；
 * 非 SITE_DATA 消息不接管（return false）、payload 缺 endpoint 同步拒绝。
 * 假 IDB 与既有 siteData 测试同模式（无真实网络、无真实 IDB；endpoint 在消息 payload 中给出）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JcsValue } from '@javdb/sync-protocol';

const h = vi.hoisted(() => {
  const databases = new Map<string, Map<string, {
    rows: Map<string, Record<string, unknown>>;
    keyPath: string;
    index(name: string, path: string): { getAll(key: unknown): Promise<Record<string, unknown>[]> };
    get(key: unknown): Promise<Record<string, unknown> | undefined>;
    getAll(): Promise<Record<string, unknown>[]>;
    put(row: Record<string, unknown>): Promise<void>;
    delete(key: unknown): Promise<void>;
  }>>();
  const keyToString = (key: unknown): string => JSON.stringify(key);
  // 结构化克隆语义：put/get 传 JSON 深拷贝，避免行对象与调用方共享引用（真 IDB 行为）。
  const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
  type FakeUpgradeDb = {
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      createIndex: (name: string, path?: string) => { createIndex: (name: string, path?: string) => void };
    };
  };
  const openDB = async (dbName: string, _version: number, config?: { upgrade?: (db: FakeUpgradeDb) => void }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
      config?.upgrade?.({
        createObjectStore: (name, opts) => {
          const keyPath = opts?.keyPath ?? 'key';
          const rows = new Map<string, Record<string, unknown>>();
          const indexes = new Map<string, string>();
          const store = {
            rows,
            keyPath,
            index: (indexName: string, path?: string) => {
              const lookup = indexes.get(indexName) ?? path ?? 'partitionId';
              return { getAll: async (key: unknown) => [...rows.values()].filter(row => row[lookup] === key).map(row => clone(row)) };
            },
            get: async (key: unknown) => clone(rows.get(keyToString(key)) as Record<string, unknown> | undefined),
            getAll: async () => [...rows.values()].map(row => clone(row)),
            put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), clone(row)); },
            delete: async (key: unknown) => { rows.delete(keyToString(key)); },
          };
          dbStores.set(name, store);
          const makeIndex = (n: string, p?: string) => {
            if (p) indexes.set(n, p);
            return { createIndex: (n2: string, p2?: string) => { if (p2) indexes.set(n2, p2); return { createIndex: () => ({}) }; } };
          };
          return { createIndex: makeIndex };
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
import { siteDataKeyForReceivedRecord } from '../../apps/extension/src/features/siteData/siteDataReceive';
import { registerSiteDataMessageRouter } from '../../apps/extension/src/apps/background/siteDataMessageRouter';
import { buildSiteDataStatus, collectAllSiteDataStatuses } from '../../apps/extension/src/features/siteData/siteDataStatusSummary';
import * as dbApi from '../../apps/extension/src/platform/storage/siteDataDatabase';

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};
const oldEpochEndpoint: SiteDataCloudEndpoint = { ...endpoint, datasetEpoch: 'epoch-0' };
const MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'];
const WORK = ['work', 1, [...MOVIE]] as unknown as JcsValue[];
const DISC_KEY = ['discovery', 1, [...MOVIE], ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works']] as unknown as JcsValue[];
const DISC_STATE_KEY = ['discovery-state', 1, [...WORK], 'read'] as JcsValue[];
const NOW = 1_700_000_000_000;

function localRecord(kind: string, key: unknown, revision: number, payload: unknown, deleted = false): SiteDataRecord {
  const logical = siteDataKeyForReceivedRecord(kind, key).logical;
  return {
    schemaVersion: 1,
    kind: kind as SiteDataRecord['kind'],
    key: logical,
    revision,
    deleted,
    payload: payload as JcsValue | null,
    updatedAt: NOW - 1,
  };
}

async function seedCurrentPartition(): Promise<void> {
  await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', MOVIE, 1, { workKey: [...WORK] }));
  await dbApi.upsertSiteDataOpaque(endpoint, {
    siteId: 'fixture',
    record: { kind: 'site-anchor', key: ['site', 1, 'fixture', 'movie', 'F-1'], revision: 3, deleted: false, payload: { workKey: [...WORK] } },
    cursor: 'H-5',
    committedAt: NOW - 2,
  });
  await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'act-n', kind: 'normal', requestJson: '{"op":"observe"}', sizeBytes: 42 });
  await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'act-c', kind: 'control', requestJson: '{"op":"restore"}', sizeBytes: 30 });
  await dbApi.setSiteDataCursor(endpoint, 'transport', 'H-100');
  await dbApi.setSiteDataCursor(endpoint, 'consumer:fixture', 'C-9');
}

/** 旧 epoch 分区一条待发并隔离（epoch 切换的标准流程）。 */
async function seedIsolatedPartition(): Promise<void> {
  await dbApi.enqueueSiteDataAction(oldEpochEndpoint, { actionId: 'act-old', kind: 'normal', requestJson: '{"op":"observe"}', sizeBytes: 20 });
  await dbApi.isolateSiteDataActions(endpoint);
}

/** 派发异步接管的消息并等待 sendResponse（listener 必须 return true）。 */
function dispatch(message: unknown): Promise<Record<string, unknown>> {
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
  if (!listener) throw new Error('site-data listener was not registered');
  return new Promise((resolve) => {
    const returned = listener(message as never, {} as chrome.runtime.MessageSender, (res?: unknown) => resolve((res ?? {}) as Record<string, unknown>));
    expect(returned).toBe(true);
  });
}

beforeEach(async () => {
  vi.resetModules();
  h.clearAll();
  await dbApi.closeSiteDataDatabase();
});

describe('SITE_DATA:STATUS', () => {
  it('返回分区清单：记录/opaque 计数、outbox 待发与隔离计数、transport 游标', async () => {
    // 先旧 epoch（建旧分区+旧待发），再 epoch 切换隔离，最后写当前分区。
    await seedIsolatedPartition();
    await seedCurrentPartition();
    registerSiteDataMessageRouter();
    const res = await dispatch({ type: 'SITE_DATA:STATUS', payload: { endpoint } });
    expect(res.success).toBe(true);
    const partitions = res.partitions as Array<Record<string, unknown>>;
    expect(partitions).toHaveLength(2);
    const active = partitions.find((p) => p.status === 'active')!;
    const isolated = partitions.find((p) => p.status === 'isolated')!;
    expect(active.datasetEpoch).toBe('epoch-1');
    expect(active.records).toBe(1);
    expect(active.opaque).toBe(1);
    expect(active.outboxPending).toBe(2);
    expect(active.outboxIsolated).toBe(0);
    expect(active.transportCursor).toBe('H-100');
    expect(res.currentPartitionId).toBe(active.partitionId);
    expect(isolated.datasetEpoch).toBe('epoch-0');
    expect(isolated.outboxPending).toBe(0);
    expect(isolated.outboxIsolated).toBe(1);
    expect(isolated.transportCursor).toBeUndefined();
    expect(isolated.records).toBe(0);
  });

  it('空库返回空分区清单（零写入合法空态，D11）', async () => {
    registerSiteDataMessageRouter();
    const res = await dispatch({ type: 'SITE_DATA:STATUS', payload: { endpoint } });
    expect(res).toEqual({ success: true, endpoint: { canonicalCloudUrl: 'https://cloud.example.com', instanceId: '1', accountId: 'acct-1', schemaVersion: 1, datasetEpoch: 'epoch-1' }, currentPartitionId: expect.any(String), partitions: [], drops: { total: 0, byReason: {} } });
  });

  it('endpoint 非法（instanceId 非正十进制字面）拒绝且零写入', async () => {
    registerSiteDataMessageRouter();
    const bad = { ...endpoint, instanceId: '01' };
    const res = await dispatch({ type: 'SITE_DATA:STATUS', payload: { endpoint: bad } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/instance-id/);
    expect(await dbApi.listSiteDataPartitions(endpoint)).toEqual([]);
  });

  it('payload 缺 endpoint 同步拒绝', async () => {
    registerSiteDataMessageRouter();
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0]!;
    let responded: unknown;
    const returned = listener({ type: 'SITE_DATA:STATUS' }, {} as chrome.runtime.MessageSender, (res: unknown) => { responded = res; });
    expect(returned).toBe(false);
    expect(responded).toEqual({ success: false, error: 'site-data: payload.endpoint required' });
  });
});

describe('SITE_DATA:CONTROL_OP', () => {
  it('有效 set-discovery-state 走完整校验入控制池，应答 seq+64hex actionId', async () => {
    await seedCurrentPartition();
    registerSiteDataMessageRouter();
    const res = await dispatch({
      type: 'SITE_DATA:CONTROL_OP',
      payload: { endpoint, op: { op: 'set-discovery-state', workKey: [...WORK], dimension: 'hidden', value: true, baseRevision: 0 } },
    });
    expect(res.success).toBe(true);
    expect(res.seq).toBe(3);
    expect(res.kind).toBe('control');
    expect(typeof res.actionId).toBe('string');
    expect(res.actionId).toMatch(/^[0-9a-f]{64}$/);
    const actions = await dbApi.listSiteDataActions(endpoint);
    expect(actions).toHaveLength(3);
    const row = actions.at(-1)!;
    expect(row.kind).toBe('control');
    expect(row.status).toBe('pending');
    expect(row.requestJson).toContain('"op":"set-discovery-state"');
    expect(row.requestJson).toContain('"dimension":"hidden"');
    expect(row.requestJson).toContain('"datasetEpoch":"epoch-1"');
  });

  it('preconditions 归一后进入请求正文', async () => {
    registerSiteDataMessageRouter();
    const res = await dispatch({
      type: 'SITE_DATA:CONTROL_OP',
      payload: {
        endpoint,
        op: { op: 'set-discovery-state', workKey: [...WORK], dimension: 'read', value: false, baseRevision: 0 },
        preconditions: [{ kind: 'discovery-state', key: [...DISC_STATE_KEY], expectedRevision: 4 }],
      },
    });
    expect(res.success).toBe(true);
    const [row] = await dbApi.listSiteDataActions(endpoint);
    expect(row.requestJson).toContain('"expectedRevision":4');
    expect(row.requestJson).toContain('"kind":"discovery-state"');
  });

  it('非控制操作拒绝（observe 属普通池，不得经控制通道入队）', async () => {
    registerSiteDataMessageRouter();
    const res = await dispatch({
      type: 'SITE_DATA:CONTROL_OP',
      payload: { endpoint, op: { op: 'observe', streamId: 'ab'.repeat(16), sourceSlot: ['field', 1, [...MOVIE], 'code', 'und'], candidate: { coverage: 'complete', value: { type: 'text', text: 'x' }, valueFingerprint: 'c'.repeat(64), validationVersion: 1, evidence: { kind: 'screenshot', profile: 'v1' } }, observedAt: NOW } },
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/control operation/);
    expect(await dbApi.listSiteDataActions(endpoint)).toEqual([]);
  });

  it('未知 op 拒绝', async () => {
    registerSiteDataMessageRouter();
    const res = await dispatch({ type: 'SITE_DATA:CONTROL_OP', payload: { endpoint, op: { op: 'bogus' } } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/control operation/);
    expect(await dbApi.listSiteDataActions(endpoint)).toEqual([]);
  });

  it('控制操作字段校验失败拒绝且零写入（retire-discovery 缺 baseRevision）', async () => {
    registerSiteDataMessageRouter();
    const res = await dispatch({ type: 'SITE_DATA:CONTROL_OP', payload: { endpoint, op: { op: 'retire-discovery', discoveryKey: [...DISC_KEY] } } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/baseRevision/);
    expect(await dbApi.listSiteDataActions(endpoint)).toEqual([]);
    expect(await dbApi.listSiteDataPartitions(endpoint)).toEqual([]);
  });

  it('endpoint 非法（缺 accountId）拒绝', async () => {
    registerSiteDataMessageRouter();
    const bad = { ...endpoint, accountId: '' };
    const res = await dispatch({ type: 'SITE_DATA:CONTROL_OP', payload: { endpoint: bad, op: { op: 'set-discovery-state', workKey: [...WORK], dimension: 'read', value: true, baseRevision: 0 } } });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/account-id/);
    expect(await dbApi.listSiteDataActions(endpoint)).toEqual([]);
  });

  it('非 SITE_DATA 消息不接管（return false，不调 sendResponse）', async () => {
    registerSiteDataMessageRouter();
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0]!;
    let responded: unknown = 'never';
    const returned = listener({ type: 'DB:VIEWED_PUT', payload: {} }, {} as chrome.runtime.MessageSender, (res: unknown) => { responded = res; });
    expect(returned).toBe(false);
    expect(responded).toBe('never');
  });
});

describe('SITE_DATA:STATUS_ALL 与汇总模块', () => {
  /** 长标识身份：用来验「只出尾标」这条隐私口径（`acct-1` 太短，尾标等于全值，量不出来）。 */
  const farEndpoint = {
    canonicalCloudUrl: 'https://other.example.org',
    instanceId: '7',
    accountId: 'u_8877665544332211',
    deviceId: 'device-ffffffff0000',
    schemaVersion: 1 as const,
    datasetEpoch: 'epoch-9',
  };

  it('消息版：枚举本机所有身份，只给主机名与尾标', async () => {
    await seedCurrentPartition();
    await dbApi.ensureSiteDataPartition(farEndpoint);
    await dbApi.enqueueSiteDataAction(farEndpoint, { actionId: 'act-far', kind: 'normal', requestJson: '{"op":"observe"}', sizeBytes: 20 });
    registerSiteDataMessageRouter();
    const res = await dispatch({ type: 'SITE_DATA:STATUS_ALL' });
    expect(res.success).toBe(true);
    expect(res.runtimeReady).toBe(false);
    const rows = res.endpoints as Array<Record<string, any>>;
    expect(rows.map((r) => r.host).sort()).toEqual(['cloud.example.com', 'other.example.org']);
    const far = rows.find((r) => r.host === 'other.example.org')!;
    expect(far.totals.outboxPending).toBe(1);
    expect(far.accountIdTail).toBe('332211');
    expect(far.deviceIdTail).toBe('ff0000');
    expect(far.isCurrent).toBeNull();
    // 隐私：完整账号 id / 设备 id 不得出现在应答里
    const dumped = JSON.stringify(res);
    expect(dumped).not.toContain('u_8877665544332211');
    expect(dumped).not.toContain('device-ffffffff0000');
    // 当前那路（endpoint）两条待发（normal + control），与 STATUS 同口径
    const cur = rows.find((r) => r.host === 'cloud.example.com')!;
    expect(cur.totals.outboxPending).toBe(2);
    expect(cur.totals.records).toBe(1);
    expect(cur.totals.opaque).toBe(1);
    // 分区键里嵌完整账号 id：面板视图必须只给尾标（这条是被自己的隐私断言抓出来的）
    expect(far.partitions[0].partitionRef).toHaveLength(8);
    expect(far.partitions[0].partitionRef).not.toContain('u_8877665544332211');
    expect(far.partitions[0].hasTransportCursor).toBe(false);
    expect(cur.partitions[0].hasTransportCursor).toBe(true);
  });

  it('给定当前身份时标 isCurrent，并把它排到最前', async () => {
    await dbApi.ensureSiteDataPartition(farEndpoint);
    await dbApi.ensureSiteDataPartition(endpoint);
    const rows = await collectAllSiteDataStatuses(endpoint);
    expect(rows.map((r) => r.host)).toEqual(['cloud.example.com', 'other.example.org']);
    expect(rows[0].isCurrent).toBe(true);
    expect(rows[1].isCurrent).toBe(false);
    // epoch 是否与运行时一致：这里当前身份是 epoch-1，far 是 epoch-9
    expect(rows[0].epochMatchesRuntime).toBe(true);
    expect(rows[1].epochMatchesRuntime).toBe(false);
  });

  it('模块与消息共用同一份算法（同身份同读数）', async () => {
    await seedCurrentPartition();
    const direct = await buildSiteDataStatus(endpoint);
    registerSiteDataMessageRouter();
    const viaMessage = await dispatch({ type: 'SITE_DATA:STATUS', payload: { endpoint } });
    expect(viaMessage.partitions).toEqual(direct.partitions);
    expect(viaMessage.currentPartitionId).toBe(direct.currentPartitionId);
  });
});
