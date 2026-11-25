/**
 * @file siteDataDatabase.ts
 * @description 3.0 新域独立本地库（javdb_sitedata_v1）：与旧 javdb_multisite_v1 / javdb_v1 零共享（D12，母本§3.2/§9.2）。
 * 分区 = 规范 Cloud 地址 + instanceId + accountId + schemaVersion + datasetEpoch（4a §2.4）；
 * epoch 变化开新分区，旧分区完整保留不删除；本地 outbox 容量按同一 endpoint（跨 epoch 含隔离队列）合计（母本§7.4）。
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { jcsCanonicalBytes, jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';
import {
  SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS,
  SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
  SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS,
  SITE_DATA_OUTBOX_NORMAL_MAX_BYTES,
  SiteDataPartitionError,
  bytesToHex,
  siteDataEndpointKey,
  siteDataPartitionId,
  validateSiteDataRecordBudget,
  type SiteDataCloudEndpoint,
  type SiteDataLogicalKey,
  type SiteDataOpaqueRecord,
  type SiteDataRecord,
} from '../../shared/protocols/siteDataPartition';
import {
  appendLocalObservation,
  newObservationSlotState,
  updateLocalParticipation,
  validateObservationSlotState,
  type SiteDataObservationInput,
  type SiteDataObservationResult,
  type SiteDataObservationSlotState,
} from '../../shared/protocols/siteDataObservation';

/** 本地 outbox 限额（母本§7.4 建议值，4a §8-3 待实测；各取先达到者）。 */
export {
  SITE_DATA_OUTBOX_NORMAL_MAX_BYTES,
  SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS,
  SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
  SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS,
} from '../../shared/protocols/siteDataPartition';

const DATABASE_NAME = 'javdb_sitedata_v1';
const DATABASE_VERSION = 1;

export interface SiteDataEndpointRow {
  endpointKey: string;
  canonicalCloudUrl: string;
  instanceId: string;
  accountId: string;
  deviceId: string;
  schemaVersion: 1;
  currentPartitionId: string;
  currentDatasetEpoch: string;
  /** outbox 计数（同一 endpoint 跨 epoch 合计，含隔离队列，换 epoch 不重置，母本§7.4）。 */
  actionSeq: number;
  normalBytes: number;
  normalActions: number;
  controlBytes: number;
  controlActions: number;
  updatedAt: number;
}

export interface SiteDataPartitionRow {
  partitionId: string;
  endpointKey: string;
  canonicalCloudUrl: string;
  instanceId: string;
  accountId: string;
  schemaVersion: 1;
  datasetEpoch: string;
  deviceId: string;
  /** active=当前；isolated=epoch 已换、隔离待对账（不清空、不自动贴新 epoch，4a §2.4/§9.4）。 */
  status: 'active' | 'isolated';
  createdAt: number;
}

export interface SiteDataRecordRow {
  /** [partitionId, keyHex]：分区 + 逻辑键规范字节 hex。 */
  key: [string, string];
  partitionId: string;
  record: SiteDataRecord;
}

export interface SiteDataOpaqueRecordRow {
  /** [partitionId, siteId, keyHex]：未知站点完整规范记录（4a §6.1 第 1 行）。 */
  key: [string, string, string];
  partitionId: string;
  record: SiteDataOpaqueRecord;
}

export type SiteDataActionKind = 'normal' | 'control';
export type SiteDataActionStatus = 'pending' | 'isolated';

export interface SiteDataOutboxActionRow {
  /** [endpointKey, actionSeq]：FIFO 队列，跨分区；行内 partitionId 标归属。 */
  key: [string, number];
  endpointKey: string;
  partitionId: string;
  actionId: string;
  kind: SiteDataActionKind;
  sizeBytes: number;
  /** 规范请求正文（JCS 文本），幂等 hash 与重发用。 */
  requestJson: string;
  status: SiteDataActionStatus;
  createdAt: number;
}

export interface SiteDataCursorRow {
  /** [partitionId, name]：transport/bootstrap/consumer:{siteId} 等。 */
  key: [string, string];
  partitionId: string;
  name: string;
  /** 不透明字符串（cursor token 或 JSON 标记，如 bootstrap 完成标记）。 */
  value: string;
  updatedAt: number;
}

export interface SiteDataReceiptRow {
  /** [partitionId, actionId]。 */
  key: [string, string];
  partitionId: string;
  actionId: string;
  /** 服务端回执（完整规范应答对象）。 */
  receipt: unknown;
  storedAt: number;
}

/** 生产流注册（streamId 客户端 128bit 随机，注册后绑定 account+device+epoch，4a §1.1）。 */
export interface SiteDataProducerStreamRow {
  /** [endpointKey, streamId]：流归属 endpoint（含 deviceId）。 */
  key: [string, string];
  endpointKey: string;
  partitionId: string;
  streamId: string;
  registeredAt: number;
}

/** 每 (streamId, sourceSlot) 的观察槽本地态（母本§4.1/§4.3/§4.5）。 */
export interface SiteDataObservationSlotRow {
  /** [endpointKey, streamId, slotHex]：slotHex = SourceSlot 逻辑键规范字节 hex。 */
  key: [string, string, string];
  endpointKey: string;
  partitionId: string;
  streamId: string;
  /** 源槽 JCS 文本（["field",1,...]）。 */
  sourceSlotJson: string;
  state: SiteDataObservationSlotState;
  updatedAt: number;
}

export interface SiteDataDatabase extends DBSchema {
  endpoints: { key: string; value: SiteDataEndpointRow };
  partitions: { key: string; value: SiteDataPartitionRow };
  records: { key: [string, string]; value: SiteDataRecordRow; indexes: { 'by-partition': string } };
  opaque: { key: [string, string, string]; value: SiteDataOpaqueRecordRow; indexes: { 'by-partition': string } };
  outbox: { key: [string, number]; value: SiteDataOutboxActionRow; indexes: { 'by-partition': string } };
  cursors: { key: [string, string]; value: SiteDataCursorRow };
  receipts: { key: [string, string]; value: SiteDataReceiptRow };
  producerStreams: { key: [string, string]; value: SiteDataProducerStreamRow };
  observationSlots: { key: [string, string, string]; value: SiteDataObservationSlotRow };
}

let database: Promise<IDBPDatabase<SiteDataDatabase>> | undefined;

export function openSiteDataDatabase(): Promise<IDBPDatabase<SiteDataDatabase>> {
  if (!database) {
    database = openDB<SiteDataDatabase>(DATABASE_NAME, DATABASE_VERSION, {
      upgrade(db) {
        db.createObjectStore('endpoints', { keyPath: 'endpointKey' });
        db.createObjectStore('partitions', { keyPath: 'partitionId' });
        db.createObjectStore('records', { keyPath: 'key' }).createIndex('by-partition', 'partitionId');
        db.createObjectStore('opaque', { keyPath: 'key' }).createIndex('by-partition', 'partitionId');
        db.createObjectStore('outbox', { keyPath: 'key' }).createIndex('by-partition', 'partitionId');
        db.createObjectStore('cursors', { keyPath: 'key' });
        db.createObjectStore('receipts', { keyPath: 'key' });
        db.createObjectStore('producerStreams', { keyPath: 'key' });
        db.createObjectStore('observationSlots', { keyPath: 'key' });
      },
      blocking() { void closeSiteDataDatabase(); },
      terminated() { database = undefined; },
    }).catch(error => { database = undefined; throw error; });
  }
  return database;
}

export async function closeSiteDataDatabase(): Promise<void> {
  const existing = database;
  database = undefined;
  (await existing)?.close();
}

// ---------------------------------------------------------------------------
// 分区与 endpoint 绑定
// ---------------------------------------------------------------------------

/**
 * 确保 endpoint 与当前分区行存在；epoch 变化时开新分区并把旧分区标为 isolated（不清空、不删除，4a §2.4/§9.4）。
 * 返回当前分区 id。
 */
export async function ensureSiteDataPartition(endpoint: SiteDataCloudEndpoint): Promise<string> {
  const db = await openSiteDataDatabase();
  const endpointKey = siteDataEndpointKey(endpoint);
  const partitionId = siteDataPartitionId(endpoint);
  const tx = db.transaction(['endpoints', 'partitions'], 'readwrite');
  const existing = await tx.objectStore('endpoints').get(endpointKey);
  if (!existing) {
    await tx.objectStore('endpoints').put({
      endpointKey,
      canonicalCloudUrl: endpoint.canonicalCloudUrl,
      instanceId: endpoint.instanceId,
      accountId: endpoint.accountId,
      deviceId: endpoint.deviceId,
      schemaVersion: 1,
      currentPartitionId: partitionId,
      currentDatasetEpoch: endpoint.datasetEpoch,
      actionSeq: 0,
      normalBytes: 0,
      normalActions: 0,
      controlBytes: 0,
      controlActions: 0,
      updatedAt: Date.now(),
    });
  } else if (existing.currentPartitionId !== partitionId) {
    // epoch 变化：旧分区隔离，新分区激活；旧分区记录/cursor/回执原样保留。
    const old = await tx.objectStore('partitions').get(existing.currentPartitionId);
    if (old && old.status === 'active') old.status = 'isolated';
    if (old) await tx.objectStore('partitions').put(old);
    existing.currentPartitionId = partitionId;
    existing.currentDatasetEpoch = endpoint.datasetEpoch;
    existing.updatedAt = Date.now();
    await tx.objectStore('endpoints').put(existing);
  }
  const partition = await tx.objectStore('partitions').get(partitionId);
  if (!partition) {
    await tx.objectStore('partitions').put({
      partitionId,
      endpointKey,
      canonicalCloudUrl: endpoint.canonicalCloudUrl,
      instanceId: endpoint.instanceId,
      accountId: endpoint.accountId,
      schemaVersion: 1,
      datasetEpoch: endpoint.datasetEpoch,
      deviceId: endpoint.deviceId,
      status: 'active',
      createdAt: Date.now(),
    });
  }
  await tx.done;
  return partitionId;
}

/** 批量操作同一分区的原子入口（调用方决定跨 store 写）。 */
export async function withSiteDataPartition<T>(endpoint: SiteDataCloudEndpoint, fn: (db: IDBPDatabase<SiteDataDatabase>, partitionId: string) => Promise<T>): Promise<T> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  return fn(await openSiteDataDatabase(), partitionId);
}

export async function listSiteDataEndpoints(): Promise<SiteDataEndpointRow[]> {
  const db = await openSiteDataDatabase();
  return db.transaction('endpoints', 'readonly').store.getAll();
}

export async function listSiteDataPartitions(endpoint: SiteDataCloudEndpoint): Promise<SiteDataPartitionRow[]> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('partitions', 'readonly');
  return (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey);
}

// ---------------------------------------------------------------------------
// 规范记录读写（分区 + 逻辑键规范字节 唯一）
// ---------------------------------------------------------------------------

export async function putSiteDataRecord(endpoint: SiteDataCloudEndpoint, record: SiteDataRecord): Promise<void> {
  validateSiteDataRecordBudget(record);
  const partitionId = await ensureSiteDataPartition(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('records', 'readwrite');
  await tx.store.put({
    key: [partitionId, record.key.keyHex],
    partitionId,
    record: { ...record, updatedAt: Date.now() },
  });
  await tx.done;
}

/** 只读当前分区（4a §2.4：旧 epoch 分区记录不在新 epoch 受理；旧分区经 listSiteDataRecords includeIsolatedPartitions 显式读）。 */
export async function getSiteDataRecord(endpoint: SiteDataCloudEndpoint, key: SiteDataLogicalKey): Promise<SiteDataRecord | undefined> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('records', 'readonly');
  const row = await tx.store.get([partitionId, key.keyHex]);
  return row?.record;
}

export async function listSiteDataRecords(endpoint: SiteDataCloudEndpoint, opts: { includeIsolatedPartitions?: boolean } = {}): Promise<SiteDataRecordRow[]> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  if (!opts.includeIsolatedPartitions) {
    const tx = db.transaction('records', 'readonly');
    return tx.store.index('by-partition').getAll(partitionId);
  }
  // 事务生命周期：真实 IndexedDB 在没有待处理请求且微任务队列排空后会自动结束事务，
  // 因此跨分区清单必须在开事务之前取（旧写法在事务建立后再 await 其它开库函数，
  // 后续 tx.store 会抛 "The transaction has finished"；假 IDB 夹具不模拟该生命周期，单测抓不到）。
  const partitions = await listSiteDataPartitions(endpoint);
  const tx = db.transaction('records', 'readonly');
  const rows: SiteDataRecordRow[] = [];
  for (const partition of partitions) rows.push(...await tx.store.index('by-partition').getAll(partition.partitionId));
  return rows;
}

// ---------------------------------------------------------------------------
// opaque 区：未适配站点完整规范记录（4a §6.1 第 1 行，母本§6.1）
// ---------------------------------------------------------------------------

export async function upsertSiteDataOpaque(endpoint: SiteDataCloudEndpoint, opaque: Omit<SiteDataOpaqueRecord, 'schemaVersion' | 'committedAt'> & { committedAt?: number }): Promise<void> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('opaque', 'readwrite');
  const keyHex = opaqueKeyHex(opaque.record);
  await tx.store.put({
    key: [partitionId, opaque.siteId, keyHex],
    partitionId,
    record: { schemaVersion: 1, siteId: opaque.siteId, record: opaque.record, cursor: opaque.cursor, committedAt: opaque.committedAt ?? Date.now() },
  });
  await tx.done;
}

export async function listSiteDataOpaque(endpoint: SiteDataCloudEndpoint, opts: { includeIsolatedPartitions?: boolean } = {}): Promise<SiteDataOpaqueRecordRow[]> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  if (!opts.includeIsolatedPartitions) {
    const tx = db.transaction('opaque', 'readonly');
    return tx.store.index('by-partition').getAll(partitionId);
  }
  // 事务生命周期：真实 IndexedDB 在没有待处理请求且微任务队列排空后会自动结束事务，
  // 因此跨分区清单必须在开事务之前取（旧写法在事务建立后再 await 其它开库函数，
  // 后续 tx.store 会抛 "The transaction has finished"；假 IDB 夹具不模拟该生命周期，单测抓不到）。
  const partitions = await listSiteDataPartitions(endpoint);
  const tx = db.transaction('opaque', 'readonly');
  const rows: SiteDataOpaqueRecordRow[] = [];
  for (const partition of partitions) rows.push(...await tx.store.index('by-partition').getAll(partition.partitionId));
  return rows;
}

/** 记录信封键数组的规范 UTF-8 字节 hex（4a §6.1：依赖引用与定位用；与 records 区 keyHex 同口径）。 */
function opaqueKeyHex(record: SiteDataOpaqueRecord['record']): string {
  try {
    const key = record && typeof record === 'object' && !Array.isArray(record) ? (record as { key?: unknown }).key : undefined;
    if (Array.isArray(key)) return bytesToHex(jcsCanonicalBytes(key as JcsValue));
  } catch {
    // fallthrough
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// outbox：本地待发（同一 endpoint 跨 epoch 容量合计，母本§7.4）
// ---------------------------------------------------------------------------

export interface SiteDataActionInput {
  actionId: string;
  kind: SiteDataActionKind;
  requestJson: string;
  sizeBytes: number;
}

/** 入队：容量预检与写入同事务；超限明确拒绝且零半写（4a §8-3）。 */
export async function enqueueSiteDataAction(endpoint: SiteDataCloudEndpoint, action: SiteDataActionInput): Promise<number> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['endpoints', 'outbox'], 'readwrite');
  const row = (await tx.objectStore('endpoints').get(endpointKey))!;
  const isNormal = action.kind === 'normal';
  const bytes = isNormal ? row.normalBytes : row.controlBytes;
  const count = isNormal ? row.normalActions : row.controlActions;
  const maxBytes = isNormal ? SITE_DATA_OUTBOX_NORMAL_MAX_BYTES : SITE_DATA_OUTBOX_CONTROL_MAX_BYTES;
  const maxActions = isNormal ? SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS : SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS;
  if (bytes + action.sizeBytes > maxBytes || count + 1 > maxActions) {
    throw new SiteDataPartitionError('outbox-capacity', `${action.kind} outbox over budget (bytes ${bytes}+${action.sizeBytes}/${maxBytes}, actions ${count}+1/${maxActions})`);
  }
  const seq = row.actionSeq + 1;
  await tx.objectStore('outbox').put({
    key: [endpointKey, seq],
    endpointKey,
    partitionId,
    actionId: action.actionId,
    kind: action.kind,
    sizeBytes: action.sizeBytes,
    requestJson: action.requestJson,
    status: 'pending',
    createdAt: Date.now(),
  });
  row.actionSeq = seq;
  if (isNormal) row.normalBytes += action.sizeBytes; else row.controlBytes += action.sizeBytes;
  if (isNormal) row.normalActions += 1; else row.controlActions += 1;
  row.updatedAt = Date.now();
  await tx.objectStore('endpoints').put(row);
  await tx.done;
  return seq;
}

export interface SiteDataActionListOptions {
  /** 只取指定分区；缺省=当前分区。 */
  partitionId?: string;
  /** 含隔离队列（旧 epoch 分区归属），缺省 false。 */
  includeIsolated?: boolean;
}

export async function listSiteDataActions(endpoint: SiteDataCloudEndpoint, opts: SiteDataActionListOptions = {}): Promise<SiteDataOutboxActionRow[]> {
  const currentPartitionId = siteDataPartitionId(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const target = opts.partitionId ?? currentPartitionId;
  const db = await openSiteDataDatabase();
  const tx = db.transaction('outbox', 'readonly');
  const rows = (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey);
  return rows.filter(row => row.partitionId === target)
    .filter(row => (opts.includeIsolated ? true : row.status === 'pending'))
    .sort((a, b) => a.key[1] - b.key[1]);
}

/** epoch 已确认变化时调用：把旧分区归属的待发标为 isolated（原记录改归属状态，不复制、不删除，4a §2.4/母本§7.4）。 */
export async function isolateSiteDataActions(endpoint: SiteDataCloudEndpoint): Promise<number> {
  const currentPartitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('outbox', 'readwrite');
  const rows = (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey && row.partitionId !== currentPartitionId && row.status === 'pending');
  for (const row of rows) {
    row.status = 'isolated';
    await tx.store.put(row);
  }
  await tx.done;
  return rows.length;
}

/** ACK 后移除已确认 action 并回补容量计数（单事务）。 */
export async function removeSiteDataAction(endpoint: SiteDataCloudEndpoint, actionId: string): Promise<void> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['endpoints', 'outbox'], 'readwrite');
  const rows = (await tx.objectStore('outbox').getAll()).filter(row => row.endpointKey === endpointKey);
  const row = rows.find(candidate => candidate.actionId === actionId);
  if (!row) return;
  await tx.objectStore('outbox').delete(row.key);
  const endpointRow = await tx.objectStore('endpoints').get(endpointKey);
  if (endpointRow) {
    if (row.kind === 'normal') {
      endpointRow.normalBytes = Math.max(0, endpointRow.normalBytes - row.sizeBytes);
      endpointRow.normalActions = Math.max(0, endpointRow.normalActions - 1);
    } else {
      endpointRow.controlBytes = Math.max(0, endpointRow.controlBytes - row.sizeBytes);
      endpointRow.controlActions = Math.max(0, endpointRow.controlActions - 1);
    }
    endpointRow.updatedAt = Date.now();
    await tx.objectStore('endpoints').put(endpointRow);
  }
  await tx.done;
}

// ---------------------------------------------------------------------------
// 游标（transport / bootstrap 完成标记 / 站点 consumer 标记，4a §4.5）
// ---------------------------------------------------------------------------

export interface SiteDataEndpointPurgeResult {
  removedEndpoints: number;
  removedPartitions: number;
  removedRecords: number;
  removedActions: number;
  /** 被删掉的待发记录里处于 pending 的条数（= 用户已改但从未送达服务端的变更）。 */
  strandedPending: number;
  /** 失效服务端的主机名（不含路径与任何业务标识），供一条聚合留痕用。 */
  staleHosts: string[];
}

/**
 * 清掉「不属于当前服务端身份」的全部本地站点数据状态，一次事务原子完成。
 *
 * 存在的理由（工单 2026-11-25-ticket-site-data-outbox-stranding）：待发队列按 endpointKey
 * （URL+实例+账号+设备）分账，发送侧只捞当前身份（siteDataMutation 三处调用都不带
 * partitionId 且 includeIsolated=false），而 isolateSiteDataActions 只处理同一 endpointKey 内
 * 换 epoch 的旧分区 —— 于是换地址/换账号/换设备之后，旧身份的 pending 行既不重发也不隔离，
 * 永久滞留且界面上看不见。这里选择丢弃而不是继续背着：旧服务端不可达时这些变更已无意义，
 * 留着还会在「切回同一服务端」时用旧 epoch 的 precondition 重放。
 * 当前身份不受影响（其 isolated 旧分区仍按 4a §2.4 保留待对账）。
 */
export async function purgeSiteDataEndpointsExcept(endpoint: SiteDataCloudEndpoint): Promise<SiteDataEndpointPurgeResult> {
  const activeKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(
    ['endpoints', 'partitions', 'records', 'opaque', 'outbox', 'cursors', 'receipts', 'producerStreams', 'observationSlots'],
    'readwrite',
  );
  const result: SiteDataEndpointPurgeResult = {
    removedEndpoints: 0, removedPartitions: 0, removedRecords: 0,
    removedActions: 0, strandedPending: 0, staleHosts: [],
  };
  const endpointRows: SiteDataEndpointRow[] = await tx.objectStore('endpoints').getAll();
  const stale = endpointRows.filter(row => row.endpointKey !== activeKey);
  if (stale.length === 0) {
    await tx.done;
    return result;
  }
  const staleKeys = new Set(stale.map(row => row.endpointKey));
  const hosts = new Set<string>();
  for (const row of stale) {
    try {
      hosts.add(new URL(row.canonicalCloudUrl).host || 'unknown');
    } catch {
      hosts.add('unknown');
    }
  }
  result.staleHosts = [...hosts];

  const partitionRows: SiteDataPartitionRow[] = await tx.objectStore('partitions').getAll();
  const stalePartitionIds = partitionRows.filter(row => staleKeys.has(row.endpointKey)).map(row => row.partitionId);
  const stalePartitionSet = new Set(stalePartitionIds);

  for (const partitionId of stalePartitionIds) {
    const store = tx.objectStore('records');
    for (const row of await store.index('by-partition').getAll(partitionId)) {
      result.removedRecords += 1;
      await store.delete(row.key);
    }
  }
  for (const partitionId of stalePartitionIds) {
    const store = tx.objectStore('opaque');
    for (const row of await store.index('by-partition').getAll(partitionId)) {
      result.removedRecords += 1;
      await store.delete(row.key);
    }
  }
  for (const partitionId of stalePartitionIds) {
    const store = tx.objectStore('outbox');
    for (const row of await store.index('by-partition').getAll(partitionId) as SiteDataOutboxActionRow[]) {
      result.removedActions += 1;
      if (row.status === 'pending') result.strandedPending += 1;
      await store.delete(row.key);
    }
  }
  // 游标/回执主键是 [partitionId, …]，流/观察槽是 [endpointKey, …]：均无索引可用，行数受分区数约束，直接筛。
  const cursorStore = tx.objectStore('cursors');
  for (const row of await cursorStore.getAll()) {
    if (stalePartitionSet.has(row.partitionId)) await cursorStore.delete(row.key);
  }
  const receiptStore = tx.objectStore('receipts');
  for (const row of await receiptStore.getAll()) {
    if (stalePartitionSet.has(row.partitionId)) await receiptStore.delete(row.key);
  }
  const streamStore = tx.objectStore('producerStreams');
  for (const row of await streamStore.getAll()) {
    if (staleKeys.has(row.endpointKey)) await streamStore.delete(row.key);
  }
  const slotStore = tx.objectStore('observationSlots');
  for (const row of await slotStore.getAll()) {
    if (staleKeys.has(row.endpointKey)) await slotStore.delete(row.key);
  }
  const partitionStore = tx.objectStore('partitions');
  for (const row of partitionRows) {
    if (staleKeys.has(row.endpointKey)) {
      result.removedPartitions += 1;
      await partitionStore.delete(row.partitionId);
    }
  }
  const endpointStore = tx.objectStore('endpoints');
  for (const row of stale) {
    result.removedEndpoints += 1;
    await endpointStore.delete(row.endpointKey);
  }
  await tx.done;
  return result;
}

export async function setSiteDataCursor(endpoint: SiteDataCloudEndpoint, name: string, value: string): Promise<void> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readwrite');
  await tx.store.put({ key: [partitionId, name], partitionId, name, value, updatedAt: Date.now() });
  await tx.done;
}

/** 只读当前分区（4a §2.4：旧 cursor 不在新 epoch 受理；cursor 断裂走受控 bootstrap 修复，不自动取旧分区值）。 */
export async function getSiteDataCursor(endpoint: SiteDataCloudEndpoint, name: string): Promise<string | undefined> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readonly');
  const row = await tx.store.get([partitionId, name]);
  return row?.value;
}

// ---------------------------------------------------------------------------
// 回执（action 回执持久化，4a §3.3；本地容量计费 4b-TBD）
// ---------------------------------------------------------------------------

export async function storeSiteDataReceipt(endpoint: SiteDataCloudEndpoint, actionId: string, receipt: unknown): Promise<void> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('receipts', 'readwrite');
  await tx.store.put({ key: [partitionId, actionId], partitionId, actionId, receipt, storedAt: Date.now() });
  await tx.done;
}

export async function getSiteDataReceipt(endpoint: SiteDataCloudEndpoint, actionId: string): Promise<SiteDataReceiptRow | undefined> {
  const db = await openSiteDataDatabase();
  const partitions = await listSiteDataPartitions(endpoint);
  const tx = db.transaction('receipts', 'readonly');
  for (const partition of partitions) {
    const row = await tx.store.get([partition.partitionId, actionId]);
    if (row) return row;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 观察链本地态（母本§4.1/§4.3/§4.5，4a §1.2.2/§1.2.3/§1.2.4）
// ---------------------------------------------------------------------------

/** 注册生产流（streamId 128bit 随机，注册后绑定 account+device+epoch；幂等）。 */
export async function registerSiteDataProducerStream(endpoint: SiteDataCloudEndpoint, streamId: string): Promise<void> {
  if (!/^[0-9a-f]{32}$/i.test(streamId)) {
    throw new SiteDataPartitionError('stream-id', `streamId must be 128bit hex (32-hex), got ${streamId}`);
  }
  const partitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('producerStreams', 'readwrite');
  const existing = await tx.store.get([endpointKey, streamId]);
  if (!existing) {
    await tx.store.put({ key: [endpointKey, streamId], endpointKey, partitionId, streamId, registeredAt: Date.now() });
  }
  await tx.done;
}

/** SourceSlot 逻辑键数组 → 规范字节 hex（主键位）；非 field 槽拒绝。 */
function slotHexFor(sourceSlot: readonly JcsValue[]): string {
  const [label, ...rest] = sourceSlot as readonly JcsValue[];
  // SourceSlot = ["field",1,siteRef,field,locale]：剥离 label 后剩 4 成员
  if (label !== 'field' || rest.length !== 4) {
    throw new SiteDataPartitionError('source-slot', 'sourceSlot must be a SourceSlot logical key array');
  }
  return bytesToHex(jcsCanonicalBytes(sourceSlot as JcsValue));
}

/** 读观察槽本地态（只读当前 endpoint；无记录=未建立）。 */
export async function getSiteDataObservationSlot(endpoint: SiteDataCloudEndpoint, streamId: string, sourceSlot: readonly JcsValue[]): Promise<SiteDataObservationSlotState | undefined> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const slotHex = slotHexFor(sourceSlot);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('observationSlots', 'readonly');
  const row = await tx.store.get([endpointKey, streamId, slotHex]);
  if (!row) return undefined;
  validateObservationSlotState(row.state);
  return row.state;
}

/** 列出某流在本 endpoint 的全部槽（streamId 下）。 */
export async function listSiteDataObservationSlots(endpoint: SiteDataCloudEndpoint, streamId: string): Promise<SiteDataObservationSlotState[]> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('observationSlots', 'readonly');
  const rows = (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey && row.streamId === streamId);
  rows.sort((a, b) => (a.key[2] < b.key[2] ? -1 : 1));
  for (const row of rows) validateObservationSlotState(row.state);
  return rows.map(row => row.state);
}

// ---------------------------------------------------------------------------
// 分区级只读列表（本机镜像备份导出/恢复用；按 partitionId 显式圈定，不跨分区）
// ---------------------------------------------------------------------------

/** 列出指定分区的生产流注册（备份导出用；分区行已含归属，这里只读流）。 */
export async function listSiteDataProducerStreamsByPartition(endpoint: SiteDataCloudEndpoint, partitionId: string): Promise<SiteDataProducerStreamRow[]> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('producerStreams', 'readonly');
  return (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey && row.partitionId === partitionId);
}

/** 列出指定分区的观察槽（备份导出用；含状态校验，坏态抛错不导出）。 */
export async function listSiteDataObservationSlotsByPartition(endpoint: SiteDataCloudEndpoint, partitionId: string): Promise<SiteDataObservationSlotRow[]> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('observationSlots', 'readonly');
  const rows = (await tx.store.getAll()).filter(row => row.endpointKey === endpointKey && row.partitionId === partitionId);
  rows.sort((a, b) => (a.key[2] < b.key[2] ? -1 : 1));
  for (const row of rows) validateObservationSlotState(row.state);
  return rows;
}

/** 列出指定分区的全部游标行（transport / bootstrap 完成标记 / consumer 标记；备份导出用）。 */
export async function listSiteDataCursorsByPartition(endpoint: SiteDataCloudEndpoint, partitionId: string): Promise<SiteDataCursorRow[]> {
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readonly');
  return (await tx.store.getAll()).filter(row => row.partitionId === partitionId);
}

/** 列出指定分区的全部回执行（备份导出用）。 */
export async function listSiteDataReceiptsByPartition(endpoint: SiteDataCloudEndpoint, partitionId: string): Promise<SiteDataReceiptRow[]> {
  const db = await openSiteDataDatabase();
  const tx = db.transaction('receipts', 'readonly');
  return (await tx.store.getAll()).filter(row => row.partitionId === partitionId);
}

/**
 * 本地追加一条观察（单写者原子：读槽 → 状态机 → 写回，同事务）。
 * 返回与纯函数同形状的结果；noop 不写库。
 */
export async function appendSiteDataObservation(endpoint: SiteDataCloudEndpoint, streamId: string, sourceSlot: readonly JcsValue[], input: SiteDataObservationInput): Promise<SiteDataObservationResult> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const partitionId = await ensureSiteDataPartition(endpoint);
  const slotHex = slotHexFor(sourceSlot);
  const slotArray = sourceSlot as JcsValue[];
  const db = await openSiteDataDatabase();
  const tx = db.transaction('observationSlots', 'readwrite');
  const existing = await tx.store.get([endpointKey, streamId, slotHex]);
  const state = existing ? existing.state : newObservationSlotState(streamId, slotArray);
  const result = appendLocalObservation(state, input);
  if (result.status === 'appended') {
    await tx.store.put({
      key: [endpointKey, streamId, slotHex],
      endpointKey,
      partitionId,
      streamId,
      sourceSlotJson: JSON.stringify(slotArray),
      state,
      updatedAt: Date.now(),
    });
  }
  await tx.done;
  return result;
}

export interface SiteDataObserveEnqueueInput {
  streamId: string;
  /** SourceSlot 逻辑键数组（["field",1,...]）。 */
  sourceSlot: readonly JcsValue[];
  coverage: 'complete' | 'partial';
  valueFingerprint: string;
  proofFingerprint?: string | null;
  /** 事务信封（4a §1.4；requestJson 取 JCS 规范文本由调用方传入）。 */
  envelope: { actionId: string; requestJson: string };
}

export type SiteDataObserveEnqueueOutcome =
  | { status: 'enqueued'; seq: number; actionId: string; sampleSeq: number; observationId: string }
  | { status: 'deduped'; actionId: string; sampleSeq: number; observationId: string };

/**
 * 观察事件原子落盘（母本§4.4「队尾去重/seq 与 outbox 原子落盘」）：
 * 单事务内完成 槽状态推进 + outbox 入队。
 * - 与**持久 outbox 队尾（含未 ACK）**同 observationSignature → 不分配 seq、不生成待发项（noop 不入队）；
 * - outbox 超容量则整事务抛 'outbox-capacity'（事务未 commit，槽状态不持久化，零半写）；
 * - 同 actionId 重入（已 pending）→ 不重复入队。
 */
export async function enqueueSiteDataObserve(
  endpoint: SiteDataCloudEndpoint,
  input: SiteDataObserveEnqueueInput,
): Promise<SiteDataObserveEnqueueOutcome> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const slotHex = slotHexFor(input.sourceSlot as JcsValue[]);
  const sizeBytes = new TextEncoder().encode(input.envelope.requestJson).length;
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['observationSlots', 'outbox', 'endpoints'], 'readwrite');
  const existing = await tx.objectStore('observationSlots').get([endpointKey, input.streamId, slotHex]);
  const state = existing?.state ?? newObservationSlotState(input.streamId, input.sourceSlot as JcsValue[]);
  const applied = appendLocalObservation(state, {
    coverage: input.coverage,
    valueFingerprint: input.valueFingerprint,
    proofFingerprint: input.proofFingerprint ?? null,
  });
  if (applied.status === 'noop') {
    // 队尾同 signature 连续重复：槽不变、不入队（母本§4.1.1/§4.4）。
    await tx.done;
    return { status: 'deduped', actionId: input.envelope.actionId, sampleSeq: state.headSampleSeq, observationId: state.headObservationId ?? '' };
  }
  // 同 actionId 重入（已 pending，含未 ACK）→ 不重复入队（幂等，母本§7.2）。
  const existingActions = (await tx.objectStore('outbox').getAll()).filter(row => row.endpointKey === endpointKey);
  const alreadyQueued = existingActions.some(row => row.actionId === input.envelope.actionId && row.status === 'pending');
  // 全部前置检查通过后才写（容量检查先于任何写入；真实 IDB 未 commit 即整体回滚，零半写）。
  const row = await tx.objectStore('endpoints').get(endpointKey);
  if (!row) {
    throw new SiteDataPartitionError('endpoint-missing', 'endpoint row not found for observe enqueue');
  }
  if (row.normalBytes + sizeBytes > SITE_DATA_OUTBOX_NORMAL_MAX_BYTES || row.normalActions + 1 > SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS) {
    throw new SiteDataPartitionError('outbox-capacity', `observe enqueue over budget (bytes ${row.normalBytes}+${sizeBytes}/${SITE_DATA_OUTBOX_NORMAL_MAX_BYTES}, actions ${row.normalActions}+1/${SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS})`);
  }
  await tx.objectStore('observationSlots').put({
    key: [endpointKey, input.streamId, slotHex],
    endpointKey,
    partitionId,
    streamId: input.streamId,
    sourceSlotJson: JSON.stringify(input.sourceSlot as JcsValue[]),
    state,
    updatedAt: Date.now(),
  });
  if (alreadyQueued) {
    await tx.done;
    return { status: 'deduped', actionId: input.envelope.actionId, sampleSeq: applied.sampleSeq, observationId: applied.observationId };
  }
  const seq = row.actionSeq + 1;
  await tx.objectStore('outbox').put({
    key: [endpointKey, seq],
    endpointKey,
    partitionId,
    actionId: input.envelope.actionId,
    kind: 'normal',
    sizeBytes,
    requestJson: input.envelope.requestJson,
    status: 'pending',
    createdAt: Date.now(),
  });
  row.actionSeq = seq;
  row.normalBytes += sizeBytes;
  row.normalActions += 1;
  row.updatedAt = Date.now();
  await tx.objectStore('endpoints').put(row);
  await tx.done;
  return { status: 'enqueued', seq, actionId: input.envelope.actionId, sampleSeq: applied.sampleSeq, observationId: applied.observationId };
}

/** 本地更新参与模式（mode 变化/首次建立时记录服务端 revision；不变则原样）。 */
export async function updateSiteDataParticipation(endpoint: SiteDataCloudEndpoint, streamId: string, sourceSlot: readonly JcsValue[], mode: 'active' | 'retired', revision: number): Promise<boolean> {
  const endpointKey = siteDataEndpointKey(endpoint);
  const partitionId = await ensureSiteDataPartition(endpoint);
  const slotHex = slotHexFor(sourceSlot);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('observationSlots', 'readwrite');
  const existing = await tx.store.get([endpointKey, streamId, slotHex]);
  const state = existing?.state ?? newObservationSlotState(streamId, sourceSlot as JcsValue[]);
  const changed = updateLocalParticipation(state, mode, revision);
  if (changed) {
    await tx.store.put({
      key: [endpointKey, streamId, slotHex],
      endpointKey,
      partitionId,
      streamId,
      sourceSlotJson: JSON.stringify(sourceSlot as JcsValue[]),
      state,
      updatedAt: Date.now(),
    });
  }
  await tx.done;
  return changed;
}

// ---------------------------------------------------------------------------
// 接收层原子提交（母本§7.2.1 提交范围：记录更新 + 回执 + outbox 状态 单事务）
// ---------------------------------------------------------------------------

export interface SiteDataReceiveWireRecord {
  kind: string;
  key: unknown;
  revision: number;
  deleted: boolean;
  payload: unknown;
}

export interface SiteDataReceiveCommitInput {
  /** 已通过严格 JSON/schema/预算校验的完整记录（母本§7.2.1 前置校验）。 */
  records: SiteDataReceiveWireRecord[];
  /**
   * 本事务提交前读到的本地确认记录（调用方在**同一事务**内以 keyHex 读取；
   * 不能在网络应答到达时刻读旧版本、网络返回后直接覆盖 rev2）。
   * 缺失 = 本地未建立。
   */
  locals: Map<string, SiteDataRecord>;
  /** 五规则判定结果（features/siteData/siteDataReceive 产出；判定失败不得进入本函数）。 */
  dispositions: { status: 'save' | 'idempotent' | 'skipped-lower'; record?: SiteDataRecord }[];
  /** 本事务确认的 participation 模式更新（应用 observationSlots；槽不存在则不创建）。 */
  participationUpdates?: { streamId: string; sourceSlot: readonly JcsValue[]; mode: 'active' | 'retired'; revision: number }[];
  /** 回执（完整规范应答对象）：写入 receipts 区。 */
  receipt: unknown;
  actionId: string;
  /** 确认后移除的待发 action（通常 = actionId；回执确认与原 action 移除同事务）。 */
  removeActionId?: string;
  /** 未知 site 的 opaque 记录（完整信封 + siteId + cursor），与记录更新同事务。 */
  opaque?: { siteId: string; record: JcsValue; cursor: string }[];
  /** 首次 ACK 围栏触发（元数据记录用；隔离语义由调用方对事件链执行，不在此伪造事件变更）。 */
  firstAckFenced?: boolean;
  now?: number;
}

export interface SiteDataReceiveCommitResult {
  savedCount: number;
  idempotentCount: number;
  skippedLower: number;
  opaqueCount: number;
  actionRemoved: boolean;
  firstAckFenced: boolean;
}

/**
 * 单事务原子提交：records + opaque + receipts + outbox + endpoints + observationSlots。
 * 写入顺序（全部预检由调用方判定完成，本函数只按判定结果落盘）：
 *  1. 按 keyHex 逐条核对 dispositions 与 locals 一致（防调用方传错索引）；
 *  2. save 记录写入 records 区；opaque 写入 opaque 区；
 *  3. participation 更新应用到已有观察槽（updateLocalParticipation 幂等语义）；
 *  4. 回执写入 receipts 区；
 *  5. removeActionId 从 outbox 移除并回补 endpoint 容量计数。
 * 任一异常 → 未 commit，IDB 整体回滚（零半写）；pending 原 action 保留供只读诊断与回执复查，
 * 不得换 actionId 重试。游标不在此推进（ACK 的提交水位只证明该 action，母本§7.2.1 游标规则）。
 */
export async function receiveSiteDataResponseRecords(endpoint: SiteDataCloudEndpoint, input: SiteDataReceiveCommitInput): Promise<SiteDataReceiveCommitResult> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['records', 'opaque', 'receipts', 'outbox', 'endpoints', 'observationSlots'], 'readwrite');
  const now = input.now ?? Date.now();

  if (input.records.length !== input.dispositions.length) {
    throw new SiteDataPartitionError('receive-shape', 'records/dispositions length mismatch');
  }
  let savedCount = 0;
  let idempotentCount = 0;
  let skippedLower = 0;
  for (let i = 0; i < input.dispositions.length; i++) {
    const disposition = input.dispositions[i];
    if (!disposition) throw new SiteDataPartitionError('receive-shape', `missing disposition at index ${i}`);
    if (disposition.status === 'save' && disposition.record) {
      const keyHex = disposition.record.key.keyHex;
      const local = input.locals.get(keyHex);
      // 预检复核：与调用方同事务读到的本地版本一致性（本地无，或 revision 比较方向与判定一致）。
      if (local && local.revision === disposition.record.revision) {
        throw new SiteDataPartitionError('receive-shape', `save disposition conflicts with local revision ${local.revision} at ${keyHex}`);
      }
      await tx.objectStore('records').put({
        key: [partitionId, keyHex],
        partitionId,
        record: { ...disposition.record, updatedAt: now },
      });
      savedCount += 1;
    } else if (disposition.status === 'idempotent') {
      idempotentCount += 1;
    } else {
      skippedLower += 1;
    }
  }

  let opaqueCount = 0;
  for (const item of input.opaque ?? []) {
    const keyHex = receiveOpaqueKeyHex(item.record);
    await tx.objectStore('opaque').put({
      key: [partitionId, item.siteId, keyHex],
      partitionId,
      record: { schemaVersion: 1, siteId: item.siteId, record: item.record, cursor: item.cursor, committedAt: now },
    });
    opaqueCount += 1;
  }

  for (const update of input.participationUpdates ?? []) {
    const slotHex = slotHexFor(update.sourceSlot as JcsValue[]);
    const existing = await tx.objectStore('observationSlots').get([endpointKey, update.streamId, slotHex]);
    if (!existing) continue; // 槽不存在不创建（槽由 observe 出站建立；围栏记录仍在 records 区）。
    const changed = updateLocalParticipation(existing.state, update.mode, update.revision);
    if (changed) {
      await tx.objectStore('observationSlots').put({ ...existing, state: existing.state, updatedAt: now });
    }
  }

  // 回执确认（跨分区可读；只证明该 action 的提交，不推进任何连续游标/完成标记）。
  await tx.objectStore('receipts').put({ key: [partitionId, input.actionId], partitionId, actionId: input.actionId, receipt: input.receipt, storedAt: now });

  // outbox 移除 + 容量回补（同一事务；回执确认与原 action 移除原子）。
  let actionRemoved = false;
  const removeId = input.removeActionId ?? input.actionId;
  const endpointRow = await tx.objectStore('endpoints').get(endpointKey);
  if (endpointRow) {
    const all = await tx.objectStore('outbox').getAll();
    const row = all.find(candidate => candidate.endpointKey === endpointKey && candidate.actionId === removeId);
    if (row) {
      await tx.objectStore('outbox').delete(row.key);
      if (row.kind === 'normal') {
        endpointRow.normalBytes = Math.max(0, endpointRow.normalBytes - row.sizeBytes);
        endpointRow.normalActions = Math.max(0, endpointRow.normalActions - 1);
      } else {
        endpointRow.controlBytes = Math.max(0, endpointRow.controlBytes - row.sizeBytes);
        endpointRow.controlActions = Math.max(0, endpointRow.controlActions - 1);
      }
      endpointRow.updatedAt = now;
      await tx.objectStore('endpoints').put(endpointRow);
      actionRemoved = true;
    }
  }

  await tx.done;
  return {
    savedCount,
    idempotentCount,
    skippedLower,
    opaqueCount,
    actionRemoved,
    firstAckFenced: input.firstAckFenced === true,
  };
}

/** opaque 记录键 hex（与 records 区 keyHex 同口径；不可解析时 'unknown'）。 */
function receiveOpaqueKeyHex(record: JcsValue): string {
  try {
    const key = record && typeof record === 'object' && !Array.isArray(record) ? (record as { key?: unknown }).key : undefined;
    if (Array.isArray(key)) return bytesToHex(jcsCanonicalBytes(key as JcsValue));
    if (typeof key === 'string') return `o:${bytesToHex(new TextEncoder().encode(key))}`;
  } catch {
    // fallthrough
  }
  return 'unknown';
}

// ---------------------------------------------------------------------------
// bootstrap/changes 接收页原子提交（4a §1.6/§3.2/§4.5，母本§9.1）
// ---------------------------------------------------------------------------

export interface SiteDataBootstrapSession {
  bootstrapId: string;
  epoch: string;
  /** H=一致快照水位（POST 应答 watermark）。 */
  watermark: string;
  committedAt: number;
}

/**
 * bootstrap 会话原子落盘（POST /v1/site-data/bootstrap 成功应答后立即调用）：
 * cursor 名 'bootstrap' = {bootstrapId, epoch, watermark} JSON 标记。
 * 只写 cursors 区，不触碰 records/opaque/outbox（staging 不覆盖 outbox，母本§9.1）。
 */
export async function commitSiteDataBootstrapSession(endpoint: SiteDataCloudEndpoint, session: Omit<SiteDataBootstrapSession, 'committedAt'> & { committedAt?: number }): Promise<void> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readwrite');
  await tx.store.put({
    key: [partitionId, 'bootstrap'],
    partitionId,
    name: 'bootstrap',
    value: JSON.stringify({ bootstrapId: session.bootstrapId, epoch: session.epoch, watermark: session.watermark, committedAt: session.committedAt ?? Date.now() }),
    updatedAt: Date.now(),
  });
  await tx.done;
}

export async function readSiteDataBootstrapSession(endpoint: SiteDataCloudEndpoint): Promise<SiteDataBootstrapSession | undefined> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readonly');
  const row = await tx.store.get([partitionId, 'bootstrap']);
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.value) as Partial<SiteDataBootstrapSession>;
    if (typeof parsed.bootstrapId !== 'string' || typeof parsed.epoch !== 'string' || typeof parsed.watermark !== 'string') return undefined;
    return { bootstrapId: parsed.bootstrapId, epoch: parsed.epoch, watermark: parsed.watermark, committedAt: typeof parsed.committedAt === 'number' ? parsed.committedAt : 0 };
  } catch {
    return undefined;
  }
}

/**
 * 丢弃 bootstrap 会话（410 过期 / 404 not-found / 受控重拉起点）：只删本分区 'bootstrap' cursor 行，
 * 不清 records/opaque（「丢本轮临时页，重新 bootstrap；不清旧库」，4a §4.3 410 行）。
 */
export async function clearSiteDataBootstrapSession(endpoint: SiteDataCloudEndpoint): Promise<void> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readwrite');
  const row = await tx.store.get([partitionId, 'bootstrap']);
  if (row) await tx.store.delete([partitionId, 'bootstrap']);
  await tx.done;
}

export interface SiteDataPullPageCommitInput {
  /** 已通过五规则判定的处置（与 records 同序；判定失败不得进入本函数）。 */
  dispositions: { status: 'save' | 'idempotent' | 'skipped-lower'; record?: SiteDataRecord }[];
  /** 未适配 site 的 opaque 记录（完整信封 + siteId + 本页 cursor），同事务持久化后才算「可推进游标」（4a §6.1 第 1 行）。 */
  opaque?: { siteId: string; record: JcsValue; cursor: string }[];
  /** 本页确认的 participation 模式更新（应用到已有观察槽；槽不存在不创建）。 */
  participationUpdates?: { streamId: string; sourceSlot: JcsValue[]; mode: 'active' | 'retired'; revision: number }[];
  /**
   * transport cursor 推进值（changes 页 = nextCursor；bootstrap 末页 = changesCursor=H）。
   * 缺省 = 不推进（页提交失败/页内不完整时游标保持原值，重拉从原 token 开始，母本§9.1 同页重试幂等）。
   */
  cursor?: string;
  /** bootstrap 完成标记（末页置位：epoch + H）；与 cursor 推进同事务（「切换后…完成标记」母本§9.2）。 */
  bootstrapCompletion?: { epoch: string; watermark: string };
  now?: number;
}

export interface SiteDataPullPageCommitResult {
  savedCount: number;
  idempotentCount: number;
  skippedLower: number;
  opaqueCount: number;
  cursorAdvanced: boolean;
  bootstrapCompleted: boolean;
}

/**
 * bootstrap/changes 接收页的单事务原子提交：records + opaque + observationSlots + cursors。
 * 任一失败整体回滚（IDB 事务语义）→ 零半写、游标不动，重拉同页（服务端同页重试内容相同，4a §1.6）。
 * 与 receiveSiteDataResponseRecords（mutation ACK）的区别：无回执/outbox（拉取无 actionId），
 * 游标推进与记录写入同事务（「同事务持久化原始记录和 transport cursor 后可推进游标」4a §6.1）。
 */
export async function commitSiteDataPullPage(endpoint: SiteDataCloudEndpoint, input: SiteDataPullPageCommitInput): Promise<SiteDataPullPageCommitResult> {
  const partitionId = await ensureSiteDataPartition(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['records', 'opaque', 'observationSlots', 'cursors'], 'readwrite');
  const now = input.now ?? Date.now();

  let savedCount = 0;
  let idempotentCount = 0;
  let skippedLower = 0;
  for (const disposition of input.dispositions) {
    if (disposition.status === 'save' && disposition.record) {
      await tx.objectStore('records').put({
        key: [partitionId, disposition.record.key.keyHex],
        partitionId,
        record: { ...disposition.record, updatedAt: now },
      });
      savedCount += 1;
    } else if (disposition.status === 'idempotent') {
      idempotentCount += 1;
    } else {
      skippedLower += 1;
    }
  }

  let opaqueCount = 0;
  for (const item of input.opaque ?? []) {
    const keyHex = receiveOpaqueKeyHex(item.record);
    await tx.objectStore('opaque').put({
      key: [partitionId, item.siteId, keyHex],
      partitionId,
      record: { schemaVersion: 1, siteId: item.siteId, record: item.record, cursor: item.cursor, committedAt: now },
    });
    opaqueCount += 1;
  }

  for (const update of input.participationUpdates ?? []) {
    const slotHex = slotHexFor(update.sourceSlot as JcsValue[]);
    const existing = await tx.objectStore('observationSlots').get([endpointKey, update.streamId, slotHex]);
    if (!existing) continue; // 槽不存在不创建（槽由 observe 出站建立）。
    const changed = updateLocalParticipation(existing.state, update.mode, update.revision);
    if (changed) {
      await tx.objectStore('observationSlots').put({ ...existing, state: existing.state, updatedAt: now });
    }
  }

  let cursorAdvanced = false;
  if (input.cursor !== undefined) {
    await tx.objectStore('cursors').put({ key: [partitionId, 'transport'], partitionId, name: 'transport', value: input.cursor, updatedAt: now });
    cursorAdvanced = true;
  }
  let bootstrapCompleted = false;
  if (input.bootstrapCompletion) {
    await tx.objectStore('cursors').put({
      key: [partitionId, 'bootstrap-completed'],
      partitionId,
      name: 'bootstrap-completed',
      value: JSON.stringify({ epoch: input.bootstrapCompletion.epoch, watermark: input.bootstrapCompletion.watermark, completedAt: now }),
      updatedAt: now,
    });
    bootstrapCompleted = true;
  }

  await tx.done;
  return { savedCount, idempotentCount, skippedLower, opaqueCount, cursorAdvanced, bootstrapCompleted };
}

/** bootstrap 完成标记（4a §4.5 第3列「bootstrap 完成标记」；cursor 名 'bootstrap-completed'）。 */
export async function readSiteDataBootstrapCompletion(endpoint: SiteDataCloudEndpoint): Promise<{ epoch: string; watermark: string; completedAt: number } | undefined> {
  const partitionId = siteDataPartitionId(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction('cursors', 'readonly');
  const row = await tx.store.get([partitionId, 'bootstrap-completed']);
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.value) as { epoch?: unknown; watermark?: unknown; completedAt?: unknown };
    if (typeof parsed.epoch !== 'string' || typeof parsed.watermark !== 'string') return undefined;
    return { epoch: parsed.epoch, watermark: parsed.watermark, completedAt: typeof parsed.completedAt === 'number' ? parsed.completedAt : 0 };
  } catch {
    return undefined;
  }
}

/**
 * 当前分区 pending 控制 action 数（母本§7.2.1 首次 ACK 围栏「无 pending 控制 action」检查）。
 */
export async function countSiteDataPendingControlActions(endpoint: SiteDataCloudEndpoint): Promise<number> {
  const rows = await listSiteDataActions(endpoint, { includeIsolated: false });
  return rows.filter(row => row.kind === 'control').length;
}

/**
 * 读取接收判定所需的全部本地态（单事务一致读；母本§7.2.1「不能在网络应答到达时读旧版本」）。
 * 注意：返回的是判定输入，提交必须走 receiveSiteDataResponseRecords（与判定结果同形）。
 */
export async function readSiteDataReceiveSnapshot(endpoint: SiteDataCloudEndpoint, keysHex: readonly string[]): Promise<{
  locals: Map<string, SiteDataRecord>;
  slots: Map<string, SiteDataObservationSlotState>;
}> {
  const partitionId = siteDataPartitionId(endpoint);
  const endpointKey = siteDataEndpointKey(endpoint);
  const db = await openSiteDataDatabase();
  const tx = db.transaction(['records', 'observationSlots'], 'readonly');
  const locals = new Map<string, SiteDataRecord>();
  for (const keyHex of keysHex) {
    const row = await tx.objectStore('records').get([partitionId, keyHex]);
    if (row) locals.set(keyHex, row.record);
  }
  const slots = new Map<string, SiteDataObservationSlotState>();
  const slotRows = (await tx.objectStore('observationSlots').getAll()).filter(row => row.endpointKey === endpointKey);
  for (const row of slotRows) {
    validateObservationSlotState(row.state);
    slots.set(siteDataSlotMapKey(row.streamId, row.state.sourceSlot), row.state);
  }
  return { locals, slots };
}

/** 观察槽索引键（"streamId\u0000slotJcs"，与 features/siteData/siteDataReceive 一致）。 */
function siteDataSlotMapKey(streamId: string, sourceSlot: readonly JcsValue[]): string {
  return `${streamId}\u0000${jcsCanonicalize(sourceSlot as JcsValue)}`;
}


