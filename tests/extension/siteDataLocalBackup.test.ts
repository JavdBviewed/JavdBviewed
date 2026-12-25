/**
 * @file siteDataLocalBackup.test.ts
 * @description 3.0 新域设备本地备份（母本§9.5 设备本地备份段）：
 * 全分区镜像导出（记录含墓碑/opaque 完整信封/outbox 含隔离队列/游标水位/回执/流/观察槽，
 * 完整性声明=完成标记+transport 水位，不完整=资料保留但不宣称有效 cursor）、
 * 同身份恢复（URL/instance/account/schemaVersion 绑定，deviceId 允许不同=换设备；
 * 分区身份按目标+epoch 重建不信任包内自称）、冲突整分区零半写（同 revision 不同正文/
 * 同 committedAt 不同 cursor/槽键重复）、更低 revision 不覆盖、旧 pending 原状态保留
 * 且不出现在当前分区（恢复不赋写权）、outbox seq 全局单调与容量重算。
 * 假 IDB 与既有 siteData 测试同模式（无真实网络、无真实 IDB）。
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
import {
  SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
  siteDataPartitionId,
} from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { siteDataKeyForReceivedRecord } from '../../apps/extension/src/features/siteData/siteDataReceive';
import {
  SITE_DATA_LOCAL_BACKUP_FORMAT,
  exportSiteDataLocalBackup,
  importSiteDataLocalBackup,
  type SiteDataLocalBackup,
} from '../../apps/extension/src/features/siteData/siteDataLocalBackup';
import * as dbApi from '../../apps/extension/src/platform/storage/siteDataDatabase';

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};
const otherDevice: SiteDataCloudEndpoint = { ...endpoint, deviceId: 'dev-2' };
const oldEpochEndpoint: SiteDataCloudEndpoint = { ...endpoint, datasetEpoch: 'epoch-0' };

const NOW = 1_700_000_000_000;
const H = 'H-100';
const STREAM_ID = 'ab'.repeat(16);
const BUS_MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'];
const FIX_MOVIE = ['site', 1, 'fixture', 'movie', 'F-1'];
const SLOT = ['field', 1, [...BUS_MOVIE], 'favorite', 'zh-Hans'] as JcsValue[];
const OPACITY_KEY = ['work', 1, [...BUS_MOVIE]] as JcsValue[];

function localRecord(kind: string, key: unknown, revision: number, payload: unknown, deleted = false): SiteDataRecord {
  const logical = siteDataKeyForReceivedRecord(kind, key).logical;
  return {
    schemaVersion: 1,
    kind: kind as SiteDataRecord['kind'],
    key: logical,
    revision,
    deleted,
    payload: payload as JcsValue | null, // 墓碑本地保留原值（仅规范正文比较时归一 null，siteDataLocalBackup.canonicalBody 同口径）
    updatedAt: NOW - 1,
  };
}

/** 完整镜像的当前分区种子（记录+墓碑+opaque+outbox+游标+回执+流+槽）。 */
async function seedCompletePartition(): Promise<void> {
  await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
  await dbApi.putSiteDataRecord(endpoint, localRecord('source-candidate', ['candidate', 1, [...SLOT], 'complete', 'd'.repeat(64)], 2, { typedValue: { c: 1 } }, true));
  await dbApi.upsertSiteDataOpaque(endpoint, {
    siteId: 'fixture',
    record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } },
    cursor: 'H-5',
    committedAt: NOW - 2,
  });
  await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'act-1', kind: 'normal', requestJson: '{"op":"observe"}', sizeBytes: 42 });
  await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'act-2', kind: 'control', requestJson: '{"op":"restore"}', sizeBytes: 30 });
  await dbApi.setSiteDataCursor(endpoint, 'transport', H);
  await dbApi.setSiteDataCursor(endpoint, 'bootstrap-completed', JSON.stringify({ epoch: 'epoch-1', watermark: H, completedAt: NOW - 3 }));
  await dbApi.setSiteDataCursor(endpoint, 'consumer:fixture', 'C-9');
  await dbApi.storeSiteDataReceipt(endpoint, 'act-1', { status: 'ok', changeSeq: 7 });
  await dbApi.registerSiteDataProducerStream(endpoint, STREAM_ID);
  await dbApi.appendSiteDataObservation(endpoint, STREAM_ID, SLOT, { coverage: 'complete', valueFingerprint: 'c'.repeat(64) });
}

beforeEach(async () => {
  h.clearAll();
  await dbApi.closeSiteDataDatabase();
});

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

describe('exportSiteDataLocalBackup（全分区镜像+完整性声明）', () => {
  it('空库导出：无分区、不完整、身份正确', async () => {
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.format).toBe(SITE_DATA_LOCAL_BACKUP_FORMAT);
    expect(backup.partitions).toEqual([]);
    expect(backup.complete).toBe(false);
    expect(backup.source).toEqual({
      canonicalCloudUrl: 'https://cloud.example.com',
      instanceId: '1',
      accountId: 'acct-1',
      schemaVersion: 1,
      deviceId: 'dev-1',
    });
  });

  it('完整镜像导出：全 store 保全+完成标记+水位声明', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.partitions).toHaveLength(1);
    const partition = backup.partitions[0];
    expect(partition.partitionId).toBe(siteDataPartitionId(endpoint));
    expect(partition.status).toBe('active');
    expect(partition.complete).toBe(true);
    expect(partition.watermark).toBe(H);
    expect(backup.complete).toBe(true);
    // 记录含墓碑（deleted 与 payload 保全）
    expect(partition.records).toHaveLength(2);
    const tombstone = partition.records.find(item => item.record.deleted);
    expect(tombstone?.record.kind).toBe('source-candidate');
    expect(tombstone?.record.revision).toBe(2);
    // opaque 完整信封（siteId/cursor/committedAt 原样）
    expect(partition.opaque).toEqual([
      { siteId: 'fixture', record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } }, cursor: 'H-5', committedAt: NOW - 2 },
    ]);
    // outbox 含 control/normal 两池
    expect(partition.outbox.map(row => row.actionId).sort()).toEqual(['act-1', 'act-2']);
    // 游标三类保全
    expect(partition.cursors.map(cursor => cursor.name).sort()).toEqual(['bootstrap-completed', 'consumer:fixture', 'transport']);
    expect(partition.receipts).toHaveLength(1);
    expect(partition.producerStreams).toEqual([{ streamId: STREAM_ID, registeredAt: expect.any(Number) }]);
    expect(partition.observationSlots).toHaveLength(1);
    expect(partition.observationSlots[0].streamId).toBe(STREAM_ID);
  });

  it('缺 transport 水位 → 分区不完整（资料仍在）', async () => {
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
    await dbApi.setSiteDataCursor(endpoint, 'bootstrap-completed', JSON.stringify({ epoch: 'epoch-1', watermark: H, completedAt: NOW }));
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.partitions[0].complete).toBe(false);
    expect(backup.partitions[0].watermark).toBeNull();
    expect(backup.partitions[0].records).toHaveLength(1);
    expect(backup.complete).toBe(false);
  });

  it('多 epoch 导出：旧分区隔离态保全+各自水位声明', async () => {
    await dbApi.putSiteDataRecord(oldEpochEndpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
    await dbApi.enqueueSiteDataAction(oldEpochEndpoint, { actionId: 'old-act', kind: 'normal', requestJson: '{}', sizeBytes: 8 });
    await dbApi.setSiteDataCursor(oldEpochEndpoint, 'transport', 'H-old');
    await dbApi.setSiteDataCursor(oldEpochEndpoint, 'bootstrap-completed', JSON.stringify({ epoch: 'epoch-0', watermark: 'H-old', completedAt: NOW - 9 }));
    await seedCompletePartition();
    await dbApi.isolateSiteDataActions(endpoint); // epoch 已换：旧 pending 标 isolated
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.partitions).toHaveLength(2);
    const oldPartition = backup.partitions.find(partition => partition.datasetEpoch === 'epoch-0');
    const currentPartition = backup.partitions.find(partition => partition.datasetEpoch === 'epoch-1');
    expect(oldPartition?.status).toBe('isolated');
    expect(oldPartition?.complete).toBe(true);
    expect(oldPartition?.watermark).toBe('H-old');
    expect(oldPartition?.outbox).toEqual([expect.objectContaining({ actionId: 'old-act', status: 'isolated' })]);
    expect(currentPartition?.status).toBe('active');
    expect(backup.complete).toBe(true);
    // 两个分区互不串行
    expect(oldPartition?.records).toHaveLength(1);
    expect(currentPartition?.records).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 恢复
// ---------------------------------------------------------------------------

describe('importSiteDataLocalBackup（同身份写回+零半写）', () => {
  it('空目标恢复：全 store 写回+分区行激活', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    const total = await importSiteDataLocalBackup(backup, otherDevice, { now: NOW }); // 换设备=同分区
    expect(total).toEqual({ partitions: [siteDataPartitionId(endpoint)], records: 2, opaque: 1, outbox: 2, cursors: 3, receipts: 1, producerStreams: 1, observationSlots: 1 });
    const restored = await dbApi.getSiteDataRecord(otherDevice, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical);
    expect(restored?.revision).toBe(1);
    expect(await dbApi.getSiteDataCursor(otherDevice, 'transport')).toBe(H);
    expect(await dbApi.getSiteDataCursor(otherDevice, 'consumer:fixture')).toBe('C-9');
    const partitions = await dbApi.listSiteDataPartitions(otherDevice);
    expect(partitions).toHaveLength(1);
    expect(partitions[0].status).toBe('active');
    expect(partitions[0].deviceId).toBe('dev-2'); // 行归属目标设备
    // outbox 状态原样（pending），回执保全
    const actions = await dbApi.listSiteDataActions(otherDevice);
    expect(actions.map(row => row.actionId).sort()).toEqual(['act-1', 'act-2']);
    expect(actions.every(row => row.status === 'pending')).toBe(true);
    expect(await dbApi.getSiteDataReceipt(otherDevice, 'act-1')).toEqual(expect.objectContaining({ receipt: { status: 'ok', changeSeq: 7 } }));
  });

  it('身份不符（账号）→ backup-identity 零写', async () => {
    const backup = await (async () => {
      await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    const foreign = { ...endpoint, accountId: 'acct-9' };
    await expect(importSiteDataLocalBackup(backup, foreign, { now: NOW })).rejects.toThrow('backup-identity');
    expect(await dbApi.listSiteDataRecords(foreign)).toEqual([]);
  });

  it('分区身份篡改（partitionId 与目标+epoch 不一致）→ backup-partition 零写', async () => {
    const backup = await (async () => {
      await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    backup.partitions[0].partitionId = 'tampered-partition';
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-partition');
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
  });

  it('重复分区段 → backup-partition', async () => {
    const backup = await (async () => {
      await seedCompletePartition();
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    backup.partitions.push({ ...backup.partitions[0] });
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-partition');
  });

  it('同键同 revision 不同正文 → backup-integrity 整分区零半写', async () => {
    // 本地确认态：仅 site-anchor BUS_MOVIE rev1（OPACITY_KEY）
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
    // 手工构造备份段：同键同 revision 不同正文（冲突）+ 本地没有的兄弟记录 + 本地没有的游标
    const backup: SiteDataLocalBackup = {
      format: SITE_DATA_LOCAL_BACKUP_FORMAT,
      exportedAt: NOW,
      source: { canonicalCloudUrl: endpoint.canonicalCloudUrl, instanceId: endpoint.instanceId, accountId: endpoint.accountId, schemaVersion: 1, deviceId: endpoint.deviceId },
      partitions: [{
        partitionId: siteDataPartitionId(endpoint),
        datasetEpoch: endpoint.datasetEpoch,
        status: 'active',
        records: [
          { record: localRecord('site-anchor', BUS_MOVIE, 1, { workKey: ['work', 1, [...FIX_MOVIE]] as JcsValue }) }, // 同键同 revision 不同正文
          { record: localRecord('site-anchor', FIX_MOVIE, 1, { workKey: OPACITY_KEY }) }, // 本地无的兄弟记录
        ],
        opaque: [],
        outbox: [],
        cursors: [{ name: 'transport', value: 'H-999', updatedAt: NOW }], // 本地无的游标
        receipts: [],
        producerStreams: [],
        observationSlots: [],
        complete: false,
        watermark: null,
      }],
      complete: false,
    };
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-integrity');
    // 零半写：本地原记录不变；兄弟记录、游标均未写入（冲突段任何 store 都无写）
    const local = await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical);
    expect(local?.payload).toEqual({ workKey: OPACITY_KEY });
    expect(await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', FIX_MOVIE).logical)).toBeUndefined();
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
  });

  it('更低 revision 不覆盖本地确认态；更高 revision 覆盖', async () => {
    // 备份快照（更早时刻的镜像）：anchor rev1 + subscription rev3
    const backup = await (async () => {
      await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
      await dbApi.putSiteDataRecord(endpoint, localRecord('subscription', ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works'], 3, { status: 'active' }));
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    // 本地当前确认态：anchor 已推进到 rev2；subscription 停在 rev2
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 2, { workKey: OPACITY_KEY, rev: 2 }));
    await dbApi.putSiteDataRecord(endpoint, localRecord('subscription', ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works'], 2, { status: 'retired' }));
    await importSiteDataLocalBackup(backup, endpoint, { now: NOW });
    const anchor = await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical);
    expect(anchor?.revision).toBe(2); // 备份 rev1 低于本地 rev2 → 不覆盖
    expect(anchor?.payload).toEqual({ workKey: OPACITY_KEY, rev: 2 });
    const sub = await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('subscription', ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works']).logical);
    expect(sub?.revision).toBe(3); // 备份 rev3 高于本地 rev2 → 覆盖
    expect(sub?.payload).toEqual({ status: 'active' });
  });

  it('旧 epoch 分区 pending 原状态写回且不属于当前分区（恢复不赋写权）', async () => {
    const backup = await (async () => {
      await dbApi.enqueueSiteDataAction(oldEpochEndpoint, { actionId: 'old-pending', kind: 'normal', requestJson: '{}', sizeBytes: 8 });
      return exportSiteDataLocalBackup(oldEpochEndpoint, { now: NOW });
    })();
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    await importSiteDataLocalBackup(backup, endpoint, { now: NOW }); // 目标当前 epoch=epoch-1
    const currentActions = await dbApi.listSiteDataActions(endpoint);
    expect(currentActions).toEqual([]);
    const oldActions = await dbApi.listSiteDataActions(endpoint, { partitionId: siteDataPartitionId(oldEpochEndpoint), includeIsolated: true });
    expect(oldActions).toEqual([expect.objectContaining({ actionId: 'old-pending', status: 'pending' })]);
    // 旧分区行以 isolated 重建
    const partitions = await dbApi.listSiteDataPartitions(endpoint);
    expect(partitions.find(partition => partition.partitionId === siteDataPartitionId(oldEpochEndpoint))?.status).toBe('isolated');
  });

  it('outbox seq 全局单调（同 endpoint 跨分区）且端点计数重算', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'local-1', kind: 'normal', requestJson: '{}', sizeBytes: 10 });
    const backup = await (async () => {
      h.clearAll();
      await dbApi.closeSiteDataDatabase();
      await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'bak-1', kind: 'normal', requestJson: '{}', sizeBytes: 20 });
      await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'bak-2', kind: 'control', requestJson: '{}', sizeBytes: 5 });
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    // 本地重建：local-1 先入队（seq 1），再导入备份（bak-1/bak-2 → seq 2/3）
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'local-1', kind: 'normal', requestJson: '{}', sizeBytes: 10 });
    await importSiteDataLocalBackup(backup, endpoint, { now: NOW });
    const actions = await dbApi.listSiteDataActions(endpoint);
    expect(actions.map(row => [row.actionId, row.key[1]])).toEqual([
      ['local-1', 1],
      ['bak-1', 2],
      ['bak-2', 3],
    ]);
    const [endpointRow] = await dbApi.listSiteDataEndpoints();
    expect(endpointRow?.normalActions).toBe(2);
    expect(endpointRow?.controlActions).toBe(1);
    expect(endpointRow?.normalBytes).toBe(30);
    expect(endpointRow?.controlBytes).toBe(5);
  });

  it('导入后 outbox 超容量 → outbox-capacity 零半写', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, {
      actionId: 'big-control',
      kind: 'control',
      requestJson: 'x'.repeat(100),
      sizeBytes: SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
    });
    const backup = await (async () => {
      h.clearAll();
      await dbApi.closeSiteDataDatabase();
      await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'more-control', kind: 'control', requestJson: '{}', sizeBytes: 1 });
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    await dbApi.enqueueSiteDataAction(endpoint, {
      actionId: 'big-control',
      kind: 'control',
      requestJson: 'x'.repeat(100),
      sizeBytes: SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
    });
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('outbox-capacity');
    const actions = await dbApi.listSiteDataActions(endpoint);
    expect(actions.map(row => row.actionId)).toEqual(['big-control']); // 备份行未写
    expect(await dbApi.listSiteDataRecords(endpoint)).toEqual([]); // 同段记录也未写
  });

  it('opaque 同 committedAt 不同 cursor → backup-integrity 零半写', async () => {
    await dbApi.upsertSiteDataOpaque(endpoint, { siteId: 'fixture', record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } }, cursor: 'H-1', committedAt: 100 });
    const backup = await (async () => {
      h.clearAll();
      await dbApi.closeSiteDataDatabase();
      await dbApi.upsertSiteDataOpaque(endpoint, { siteId: 'fixture', record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } }, cursor: 'H-2', committedAt: 100 });
      return exportSiteDataLocalBackup(endpoint, { now: NOW });
    })();
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    await dbApi.upsertSiteDataOpaque(endpoint, { siteId: 'fixture', record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } }, cursor: 'H-1', committedAt: 100 });
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-integrity');
    const opaque = await dbApi.listSiteDataOpaque(endpoint);
    expect(opaque).toHaveLength(1);
    expect(opaque[0].record.cursor).toBe('H-1');
  });

  it('不完整镜像恢复：资料保全（记录+游标仍写回）', async () => {
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: OPACITY_KEY }));
    // 无完成标记/无水位 → 不完整
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.partitions[0].complete).toBe(false);
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    await importSiteDataLocalBackup(backup, endpoint, { now: NOW });
    expect(await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical)).toBeDefined();
    // 资料保全不附带"有效 cursor"——库里没有 transport 水位
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
  });

  it('段内重复观察槽 → backup-shape 零半写', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    const slot = backup.partitions[0].observationSlots[0];
    backup.partitions[0].observationSlots.push({ ...slot });
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-shape');
    expect(await dbApi.listSiteDataObservationSlots(endpoint, STREAM_ID)).toHaveLength(1);
  });

  it('形状违规（records 非数组/流 id 非法）→ backup-shape', async () => {
    const backup: SiteDataLocalBackup = {
      format: SITE_DATA_LOCAL_BACKUP_FORMAT,
      exportedAt: NOW,
      source: { canonicalCloudUrl: 'https://cloud.example.com', instanceId: '1', accountId: 'acct-1', schemaVersion: 1, deviceId: 'dev-1' },
      partitions: [{
        partitionId: siteDataPartitionId(endpoint),
        datasetEpoch: 'epoch-1',
        status: 'active',
        records: 'nope' as never,
        opaque: [],
        outbox: [],
        cursors: [],
        receipts: [],
        producerStreams: [],
        observationSlots: [],
        complete: false,
        watermark: null,
      }],
      complete: false,
    };
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-shape');
    backup.partitions[0].records = [];
    backup.partitions[0].producerStreams = [{ streamId: 'nothex', registeredAt: NOW }];
    await expect(importSiteDataLocalBackup(backup, endpoint, { now: NOW })).rejects.toThrow('backup-shape');
    expect(await dbApi.listSiteDataRecords(endpoint)).toEqual([]);
  });

  it('墓碑原样保全（deleted=true 且 payload 保留原值）', async () => {
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 2, { workKey: OPACITY_KEY }, true));
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    await importSiteDataLocalBackup(backup, endpoint, { now: NOW });
    const restored = await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical);
    expect(restored?.deleted).toBe(true);
    expect(restored?.revision).toBe(2);
    expect(restored?.payload).toEqual({ workKey: OPACITY_KEY }); // 墓碑保留原值（非 null 归一）
  });
});

describe('未授权错误覆盖防护（旧备份不回放已确认动作/不回退已提交 opaque）', () => {
  it('本地已确认并移出 outbox 的动作，恢复旧备份后不复活；既有本地 pending 保留', async () => {
    await seedCompletePartition();
    const oldBackup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(oldBackup.partitions[0].outbox.map(row => row.actionId).sort()).toEqual(['act-1', 'act-2']);
    await dbApi.storeSiteDataReceipt(endpoint, 'act-2', { status: 'ok', changeSeq: 8 });
    await dbApi.removeSiteDataAction(endpoint, 'act-2');
    await importSiteDataLocalBackup(oldBackup, endpoint, { now: NOW + 1000 });
    const after = await exportSiteDataLocalBackup(endpoint, { now: NOW + 1000 });
    expect(after.partitions[0].outbox.map(row => row.actionId)).toEqual(['act-1']);
  });

  it('本地已提交更新的 opaque，旧备份恢复后保持本地较新游标与 committedAt', async () => {
    await seedCompletePartition();
    const oldBackup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    await dbApi.upsertSiteDataOpaque(endpoint, {
      siteId: 'fixture',
      record: { kind: 'site-anchor', key: [...FIX_MOVIE], revision: 3, deleted: false, payload: { workKey: OPACITY_KEY } },
      cursor: 'H-9-local-newer',
      committedAt: NOW + 500,
    });
    await importSiteDataLocalBackup(oldBackup, endpoint, { now: NOW + 1000 });
    const after = await exportSiteDataLocalBackup(endpoint, { now: NOW + 1000 });
    expect(after.partitions[0].opaque).toEqual([
      expect.objectContaining({ siteId: 'fixture', cursor: 'H-9-local-newer', committedAt: NOW + 500 }),
    ]);
  });
});