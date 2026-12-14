/**
 * @file siteDataLibrarySync.test.ts
 * @description WebDAV 备份/恢复接入 javdb_sitedata_v1 本地镜像段：
 * 导出段计数与本地库一致、恢复读回（换设备）、旧备份缺段跳过不报错、预览/选项计数正确。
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

const mocks = vi.hoisted(() => {
  const storage = new Map<string, unknown>();
  const state = { settings: { webdav: { backupRange: {} } } as Record<string, any> };
  return {
    storage,
    state,
    getSettings: vi.fn(async () => state.settings),
    getValue: vi.fn(async (key: string, fallback: unknown) => (storage.has(key) ? storage.get(key) : fallback)),
    saveSettings: vi.fn(async () => undefined),
    setValue: vi.fn(async (key: string, value: unknown) => { storage.set(key, value); }),
    initDB: vi.fn(),
    logsGetAll: vi.fn(async () => []),
    logsBulkAdd: vi.fn(async () => undefined),
    logsClear: vi.fn(async () => undefined),
    magnetPushLogsGetAll: vi.fn(async () => []),
    magnetPushLogsBulkAdd: vi.fn(async () => undefined),
    viewedGetAll: vi.fn(async () => []),
    viewedReplaceAll: vi.fn(async () => 0),
    readSourceLibraryBackup: vi.fn(async () => ({})),
    parseSourceLibraryBackup: vi.fn(() => undefined),
    importSourceLibraryBackup: vi.fn(async () => ({ addedStates: 0, addedSources: 0, addedObservations: 0 })),
    performWebDAVUpload: vi.fn(async () => undefined),
  };
});

vi.mock('../../../utils/storage', () => ({
  getSettings: mocks.getSettings,
  getValue: mocks.getValue,
  saveSettings: mocks.saveSettings,
  setValue: mocks.setValue,
}));

vi.mock('../../../platform/storage/indexedDb', () => ({
  initDB: mocks.initDB,
  logsGetAll: mocks.logsGetAll,
  logsBulkAdd: mocks.logsBulkAdd,
  logsClear: mocks.logsClear,
  magnetPushLogsGetAll: mocks.magnetPushLogsGetAll,
  magnetPushLogsBulkAdd: mocks.magnetPushLogsBulkAdd,
  viewedGetAll: mocks.viewedGetAll,
  viewedReplaceAll: mocks.viewedReplaceAll,
}));

vi.mock('../../../platform/storage/sourceBackupStore', () => ({
  readSourceLibraryBackup: mocks.readSourceLibraryBackup,
  importSourceLibraryBackup: mocks.importSourceLibraryBackup,
}));

vi.mock('../../workMetadata/backup', () => ({
  parseSourceLibraryBackup: mocks.parseSourceLibraryBackup,
}));

vi.mock('./uploadService', () => ({
  performWebDAVUpload: mocks.performWebDAVUpload,
}));

import type { SiteDataCloudEndpoint, SiteDataRecord } from '../../../shared/protocols/siteDataPartition';
import { siteDataPartitionId } from '../../../shared/protocols/siteDataPartition';
import { siteDataKeyForReceivedRecord } from '../../siteData/siteDataReceive';
import { exportSiteDataLocalBackup } from '../../siteData/siteDataLocalBackup';
import * as dbApi from '../../../platform/storage/siteDataDatabase';
import { collectBackupData } from './backupCollector';
import { applyImportDataDirect } from './restoreService';
import { buildBackupPreview } from './restorePreview';
import { parseFullBackupJson } from './sourceLibrarySection';
import { buildRestoreOptionViewModels } from '../../../dashboard/webdavRestore/restoreOptionsModel';

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};
const otherDevice: SiteDataCloudEndpoint = { ...endpoint, deviceId: 'dev-2' };

const NOW = 1_700_000_000_000;
const H = 'H-100';
const STREAM_ID = 'ab'.repeat(16);
const BUS_MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'];
const FIX_MOVIE = ['site', 1, 'fixture', 'movie', 'F-1'];
const SLOT = ['field', 1, [...BUS_MOVIE], 'favorite', 'zh-Hans'] as JcsValue[];
const OPACITY_KEY = ['work', 1, [...BUS_MOVIE]] as JcsValue[];

const ONLY_SITE_DATA: Record<string, boolean> = {
  siteDataLibrary: true,
  sourceLibrary: false,
  settings: false,
  userProfile: false,
  importStats: false,
  viewed: false,
  actors: false,
  newWorks: false,
  lists: false,
  magnets: false,
  logs: false,
  magnetPushLogs: false,
};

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

/** 当前分区完整种子（记录+墓碑+opaque+待发两池+游标+回执+流+槽）。 */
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

const EXPECTED_COUNTS = {
  records: 2,
  opaque: 1,
  outbox: 2,
  cursors: 3,
  receipts: 1,
  producerStreams: 1,
  observationSlots: 1,
};

beforeEach(async () => {
  h.clearAll();
  await dbApi.closeSiteDataDatabase();
  mocks.storage.clear();
  mocks.state.settings = { webdav: { backupRange: {} } };
  mocks.initDB.mockResolvedValue({
    getAll: vi.fn(async () => []),
    transaction: vi.fn(() => ({
      objectStore: vi.fn(() => ({ clear: vi.fn(async () => undefined), put: vi.fn(async () => undefined) })),
      complete: Promise.resolve(),
    })),
  });
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ version: '9.9.9' }) },
    storage: { local: { get: (_keys: unknown, cb: (value: Record<string, unknown>) => void) => cb({}) } },
  });
});

describe('WebDAV 备份导出 siteDataLibrary 段', () => {
  it('原样导出本地镜像，outbox/观察记录等字段计数与本地库一致', async () => {
    await seedCompletePartition();
    const snapshot = await collectBackupData();

    expect(snapshot.siteDataLibrary).toBeTruthy();
    expect(snapshot.siteDataLibrary.format).toBe(1);
    expect(snapshot.siteDataLibrary.source).toMatchObject({
      canonicalCloudUrl: endpoint.canonicalCloudUrl,
      instanceId: endpoint.instanceId,
      accountId: endpoint.accountId,
      schemaVersion: 1,
      deviceId: endpoint.deviceId,
    });
    expect(snapshot.siteDataLibrary.partitions).toHaveLength(1);
    const partition = snapshot.siteDataLibrary.partitions[0];
    expect(partition.partitionId).toBe(siteDataPartitionId(endpoint));
    expect(partition.records).toHaveLength(EXPECTED_COUNTS.records);
    expect(partition.opaque).toHaveLength(EXPECTED_COUNTS.opaque);
    expect(partition.outbox).toHaveLength(EXPECTED_COUNTS.outbox);
    expect(partition.outbox.map((row: any) => row.actionId).sort()).toEqual(['act-1', 'act-2']);
    expect(partition.outbox.every((row: any) => row.status === 'pending')).toBe(true);
    expect(partition.cursors).toHaveLength(EXPECTED_COUNTS.cursors);
    expect(partition.receipts).toHaveLength(EXPECTED_COUNTS.receipts);
    expect(partition.producerStreams).toHaveLength(EXPECTED_COUNTS.producerStreams);
    expect(partition.observationSlots).toHaveLength(EXPECTED_COUNTS.observationSlots);
    expect(partition.complete).toBe(true);
    expect(snapshot.stats.siteDataLibrary).toMatchObject({
      partitions: 1,
      ...EXPECTED_COUNTS,
      outboxPending: 2,
      outboxIsolated: 0,
      complete: true,
    });
  });

  it('核心数据未勾选时不收集该段', async () => {
    await seedCompletePartition();
    mocks.state.settings = { webdav: { backupRange: { coreData: false } } };
    const snapshot = await collectBackupData();
    expect(snapshot.siteDataLibrary).toBeUndefined();
    expect(snapshot.sourceLibrary).toBeUndefined();
  });
});

describe('WebDAV 恢复 siteDataLibrary 段', () => {
  it('换设备恢复能读回记录、待发队列、opaque、游标、回执、流与观察槽', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    h.clearAll();
    await dbApi.closeSiteDataDatabase();
    mocks.storage.set('cloud_sync_settings_v1', { deviceId: 'dev-2' });

    const result = await applyImportDataDirect(
      { siteDataLibrary: backup },
      { categories: ONLY_SITE_DATA, categoryModes: {} },
    );

    expect(result.success).toBe(true);
    const category = result.summary?.categories?.siteDataLibrary;
    expect(category).toMatchObject({ mode: 'merge', ...EXPECTED_COUNTS });
    expect(category.written).toBe(2 + 1 + 2 + 3 + 1 + 1 + 1);

    const restored = await dbApi.getSiteDataRecord(
      otherDevice,
      siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical,
    );
    expect(restored?.revision).toBe(1);
    expect(await dbApi.getSiteDataCursor(otherDevice, 'transport')).toBe(H);
    const actions = await dbApi.listSiteDataActions(otherDevice);
    expect(actions.map(row => row.actionId).sort()).toEqual(['act-1', 'act-2']);
    expect(actions.every(row => row.status === 'pending')).toBe(true);
    expect(await dbApi.getSiteDataReceipt(otherDevice, 'act-1')).toEqual(
      expect.objectContaining({ receipt: { status: 'ok', changeSeq: 7 } }),
    );
    const partitions = await dbApi.listSiteDataPartitions(otherDevice);
    expect(partitions).toHaveLength(1);
    expect(partitions[0].deviceId).toBe('dev-2');
    expect(partitions[0].status).toBe('active');
  });

  it('旧备份缺该段：跳过并标记 missing，不报错也不触碰本地站点数据', async () => {
    await seedCompletePartition();
    const result = await applyImportDataDirect(
      { version: '2.1', data: {}, idb: {} },
      { categories: ONLY_SITE_DATA, categoryModes: {} },
    );

    expect(result.success).toBe(true);
    expect(result.summary?.categories?.siteDataLibrary).toMatchObject({ mode: 'merge', reason: 'missing' });
    const record = await dbApi.getSiteDataRecord(
      endpoint,
      siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical,
    );
    expect(record?.revision).toBe(1);
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(2);
  });

  it('该段只支持补充导入：replace 在写入前被拒绝', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    const result = await applyImportDataDirect(
      { siteDataLibrary: backup },
      { categories: ONLY_SITE_DATA, categoryModes: { siteDataLibrary: 'replace' } },
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('站点数据本地镜像仅支持补充导入');
  });

  it('段存在但损坏时报错，不降级为空', async () => {
    const result = await applyImportDataDirect(
      { siteDataLibrary: { format: 1, source: {}, partitions: 'broken' } },
      { categories: ONLY_SITE_DATA, categoryModes: {} },
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('站点数据本地备份段无效');
  });

  it('空分区段：不写库、标记 empty', async () => {
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(backup.partitions).toEqual([]);
    const result = await applyImportDataDirect(
      { siteDataLibrary: backup },
      { categories: ONLY_SITE_DATA, categoryModes: {} },
    );
    expect(result.success).toBe(true);
    expect(result.summary?.categories?.siteDataLibrary).toMatchObject({ mode: 'merge', reason: 'empty' });
    expect(await dbApi.listSiteDataEndpoints()).toEqual([]);
  });
});

describe('恢复预览与选项计数', () => {
  it('buildBackupPreview 输出该段计数与字节数', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    const preview = buildBackupPreview({ siteDataLibrary: backup });
    expect(preview.counts.siteDataLibrary).toBe(
      EXPECTED_COUNTS.records + EXPECTED_COUNTS.opaque + EXPECTED_COUNTS.outbox
      + EXPECTED_COUNTS.cursors + EXPECTED_COUNTS.receipts
      + EXPECTED_COUNTS.producerStreams + EXPECTED_COUNTS.observationSlots,
    );
    expect(preview.counts.siteDataLibraryPartitions).toBe(1);
    expect(preview.bytes.siteDataLibrary).toBeGreaterThan(0);

    const oldPreview = buildBackupPreview({});
    expect(oldPreview.counts.siteDataLibrary).toBe(0);
    expect(oldPreview.counts.siteDataLibraryPartitions).toBe(0);
  });

  it('恢复选项模型：段可用时显示计数说明，旧备份缺段时不可用', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    const viewModels = buildRestoreOptionViewModels({ siteDataLibrary: backup });
    const option = viewModels.find(item => item.id === 'webdavRestoreSiteDataLibrary');
    expect(option).toMatchObject({ state: 'available', disabled: false, checked: true });
    expect(option?.statsText).toBe('分区 1 · 记录 2 · 其他 1 · 待发 2（隔离 0） · 观察槽 1');

    const oldViewModels = buildRestoreOptionViewModels({});
    const oldOption = oldViewModels.find(item => item.id === 'webdavRestoreSiteDataLibrary');
    expect(oldOption).toMatchObject({ state: 'unavailable', disabled: true, checked: false });
  });

  it('备份 JSON 解析：带该段可解析，缺段旧文件照常解析，损坏段被拒绝', async () => {
    await seedCompletePartition();
    const backup = await exportSiteDataLocalBackup(endpoint, { now: NOW });
    expect(parseFullBackupJson(JSON.stringify({ version: '2.1', data: {}, siteDataLibrary: backup }))).toMatchObject({
      siteDataLibrary: { format: 1 },
    });
    expect(parseFullBackupJson(JSON.stringify({ version: '2.1', data: {} }))).toMatchObject({ version: '2.1' });
    expect(() => parseFullBackupJson(JSON.stringify({ siteDataLibrary: { format: 2 } }))).toThrow('备份文件格式无效');
  });
});
