/**
 * @file siteDataLocalBackup.ts
 * @description 3.0 新域「设备本地备份」：§6.1 持久镜像/outbox 的保全，不是向 Cloud 导入权威状态（母本§9.5）。
 * 导出 endpoint 身份（规范 URL+instanceId+accountId+schemaVersion）下的全部分区（含隔离旧 epoch）：
 * 记录（含墓碑）/opaque（完整信封）/outbox（含隔离队列，状态原样）/游标（transport 水位+bootstrap 完成标记+
 * consumer 标记）/回执/流注册/观察槽。备份包必须声明镜像是否完整及绑定水位。
 * 恢复写回同身份目标 endpoint 的对应分区（换设备=同分区：deviceId 只换 endpointKey 行归属，不跨账号/实例/epoch 身份）。
 * 冲突（同键同 revision 不同正文、opaque 同提交时刻不同 cursor、流/槽键重复）整分区回滚零半写；
 * 旧 pending 原状态写回，恢复本身不赋予任何写权（写权只来自当前分区+当前 epoch 的正常通道，4a §4.5/§9.4）。
 */
import { jcsCanonicalBytes, jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';
import {
  SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS,
  SITE_DATA_OUTBOX_CONTROL_MAX_BYTES,
  SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS,
  SITE_DATA_OUTBOX_NORMAL_MAX_BYTES,
  bytesToHex,
  SiteDataPartitionError,
  siteDataEndpointKey,
  siteDataPartitionId,
  validateSiteDataRecordBudget,
  type SiteDataCloudEndpoint,
  type SiteDataRecord,
} from '../../shared/protocols/siteDataPartition';
import { validateObservationSlotState } from '../../shared/protocols/siteDataObservation';
import {
  ensureSiteDataPartition,
  listSiteDataActions,
  listSiteDataCursorsByPartition,
  listSiteDataObservationSlotsByPartition,
  listSiteDataOpaque,
  listSiteDataPartitions,
  listSiteDataProducerStreamsByPartition,
  listSiteDataReceiptsByPartition,
  listSiteDataRecords,
  openSiteDataDatabase,
  type SiteDataObservationSlotRow,
  type SiteDataOutboxActionRow,
  type SiteDataRecordRow,
} from '../../platform/storage/siteDataDatabase';

/** 本地备份格式版本（本机备份专用，非 wire 契约字面；Cloud 归档是 site-data-archive/1，两者不互认）。 */
export const SITE_DATA_LOCAL_BACKUP_FORMAT = 1;

export interface SiteDataLocalBackupPartition {
  partitionId: string;
  datasetEpoch: string;
  status: 'active' | 'isolated';
  records: { record: SiteDataRecord }[];
  opaque: { siteId: string; record: JcsValue; cursor: string; committedAt: number }[];
  outbox: Pick<SiteDataOutboxActionRow, 'actionId' | 'kind' | 'sizeBytes' | 'requestJson' | 'status' | 'createdAt'>[];
  cursors: { name: string; value: string; updatedAt: number }[];
  receipts: { actionId: string; receipt: unknown; storedAt: number }[];
  producerStreams: { streamId: string; registeredAt: number }[];
  observationSlots: Pick<SiteDataObservationSlotRow, 'streamId' | 'sourceSlotJson' | 'state' | 'updatedAt'>[];
  /** 分区镜像完整性声明：bootstrap 完成标记与 transport 水位齐备（隔离旧分区同口径，缺任一则不完整）。 */
  complete: boolean;
  /** 绑定水位（transport cursor 值；无则 null）。 */
  watermark: string | null;
}

export interface SiteDataLocalBackup {
  format: 1;
  exportedAt: number;
  /** 导出端身份（恢复时校验 URL/instance/account/schemaVersion；deviceId 允许不同=换设备）。 */
  source: {
    canonicalCloudUrl: string;
    instanceId: string;
    accountId: string;
    schemaVersion: 1;
    deviceId: string;
  };
  partitions: SiteDataLocalBackupPartition[];
  /** 整体完整声明：备份包含当前分区且全部分区 complete。 */
  complete: boolean;
}

/** 完整性判定（母本§9.5：本机备份必须明确镜像是否完整及绑定水位；不完整=资料保留但不能宣称有效 cursor）。 */
function partitionCompleteness(cursors: { name: string; value: string }[]): { complete: boolean; watermark: string | null } {
  const hasCompletion = cursors.some(cursor => cursor.name === 'bootstrap-completed');
  const watermark = cursors.find(cursor => cursor.name === 'transport')?.value ?? null;
  return { complete: hasCompletion && watermark !== null, watermark };
}

/** 导出 endpoint 的全部分区镜像（含隔离旧 epoch；顺序稳定=partitionId 字典序）。 */
export async function exportSiteDataLocalBackup(
  endpoint: SiteDataCloudEndpoint,
  opts: { now?: number } = {},
): Promise<SiteDataLocalBackup> {
  const now = opts.now ?? Date.now();
  const partitions = (await listSiteDataPartitions(endpoint)).slice().sort((a, b) =>
    a.partitionId < b.partitionId ? -1 : 1,
  );
  const recordRows = await listSiteDataRecords(endpoint, { includeIsolatedPartitions: true });
  const opaqueRows = await listSiteDataOpaque(endpoint, { includeIsolatedPartitions: true });
  const partitionsOut: SiteDataLocalBackupPartition[] = [];
  for (const partition of partitions) {
    const cursors = await listSiteDataCursorsByPartition(endpoint, partition.partitionId);
    const outbox = await listSiteDataActions(endpoint, { partitionId: partition.partitionId, includeIsolated: true });
    const { complete, watermark } = partitionCompleteness(cursors);
    partitionsOut.push({
      partitionId: partition.partitionId,
      datasetEpoch: partition.datasetEpoch,
      status: partition.status,
      records: recordRows.filter(row => row.partitionId === partition.partitionId)
        .map(row => ({ record: row.record })),
      opaque: opaqueRows.filter(row => row.partitionId === partition.partitionId)
        .map(row => ({ siteId: row.record.siteId, record: row.record.record, cursor: row.record.cursor, committedAt: row.record.committedAt })),
      outbox: outbox.map(row => ({ actionId: row.actionId, kind: row.kind, sizeBytes: row.sizeBytes, requestJson: row.requestJson, status: row.status, createdAt: row.createdAt })),
      cursors: cursors.map(cursor => ({ name: cursor.name, value: cursor.value, updatedAt: cursor.updatedAt })),
      receipts: (await listSiteDataReceiptsByPartition(endpoint, partition.partitionId))
        .map(row => ({ actionId: row.actionId, receipt: row.receipt, storedAt: row.storedAt })),
      producerStreams: (await listSiteDataProducerStreamsByPartition(endpoint, partition.partitionId))
        .map(row => ({ streamId: row.streamId, registeredAt: row.registeredAt })),
      observationSlots: (await listSiteDataObservationSlotsByPartition(endpoint, partition.partitionId))
        .map(row => ({ streamId: row.streamId, sourceSlotJson: row.sourceSlotJson, state: row.state, updatedAt: row.updatedAt })),
      complete,
      watermark,
    });
  }
  const currentPartitionId = siteDataPartitionId(endpoint);
  const hasCurrent = partitionsOut.some(partition => partition.partitionId === currentPartitionId);
  return {
    format: SITE_DATA_LOCAL_BACKUP_FORMAT,
    exportedAt: now,
    source: {
      canonicalCloudUrl: endpoint.canonicalCloudUrl,
      instanceId: endpoint.instanceId,
      accountId: endpoint.accountId,
      schemaVersion: 1,
      deviceId: endpoint.deviceId,
    },
    partitions: partitionsOut,
    complete: hasCurrent && partitionsOut.every(partition => partition.complete),
  };
}

// ---------------------------------------------------------------------------
// 恢复（同身份写回；每分区单事务原子写，冲突整分区零半写）
// ---------------------------------------------------------------------------

export interface SiteDataLocalBackupImportResult {
  partitions: string[];
  records: number;
  opaque: number;
  outbox: number;
  cursors: number;
  receipts: number;
  producerStreams: number;
  observationSlots: number;
}

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SiteDataPartitionError('backup-shape', `backup ${what} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function requireArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new SiteDataPartitionError('backup-shape', `backup ${what} must be an array`);
  }
  return value;
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SiteDataPartitionError('backup-shape', `backup ${what} must be a non-empty string`);
  }
  return value;
}

function requireNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SiteDataPartitionError('backup-shape', `backup ${what} must be a finite number`);
  }
  return value;
}

/** 预检：格式版本与身份绑定（URL/instance/account/schemaVersion；deviceId 允许不同=换设备恢复）。 */
function validateBackupIdentity(backup: SiteDataLocalBackup, target: SiteDataCloudEndpoint): void {
  if (backup.format !== SITE_DATA_LOCAL_BACKUP_FORMAT) {
    throw new SiteDataPartitionError('backup-format', `unsupported backup format: ${String(backup.format)}`);
  }
  const { source } = backup;
  if (
    source.canonicalCloudUrl !== target.canonicalCloudUrl
    || source.instanceId !== target.instanceId
    || source.accountId !== target.accountId
    || source.schemaVersion !== target.schemaVersion
  ) {
    throw new SiteDataPartitionError('backup-identity', 'backup identity (url/instance/account/schemaVersion) does not match target endpoint');
  }
}

/** 校验单个分区段（形状+记录预算+槽状态）；key 归属在写回时按目标重写，这里只做数据级校验。 */
function validatePartitionSection(section: unknown, index: number): SiteDataLocalBackupPartition {
  const raw = requireObject(section, `partitions[${index}]`);
  const partitionId = requireString(raw.partitionId, `partitions[${index}].partitionId`);
  const datasetEpoch = requireString(raw.datasetEpoch, `partitions[${index}].datasetEpoch`);
  const status = raw.status;
  if (status !== 'active' && status !== 'isolated') {
    throw new SiteDataPartitionError('backup-shape', `partitions[${index}].status must be active|isolated`);
  }
  const records = requireArray(raw.records, `partitions[${index}].records`).map((row, i) => {
    const wrapped = requireObject(row, `partitions[${index}].records[${i}]`);
    const record = requireObject(wrapped.record, `partitions[${index}].records[${i}].record`);
    validateSiteDataRecordBudget(record as never);
    const key = record.key as { keyHex?: unknown };
    if (typeof key?.keyHex !== 'string') throw new SiteDataPartitionError('backup-shape', `partitions[${index}].records[${i}].record.key.keyHex must be a string`);
    return { record: record as unknown as SiteDataRecordRow['record'] };
  });
  const opaque = requireArray(raw.opaque, `partitions[${index}].opaque`).map((row, i) => {
    const item = requireObject(row, `partitions[${index}].opaque[${i}]`);
    return {
      siteId: requireString(item.siteId, `partitions[${index}].opaque[${i}].siteId`),
      record: item.record as JcsValue,
      cursor: requireString(item.cursor, `partitions[${index}].opaque[${i}].cursor`),
      committedAt: requireNumber(item.committedAt, `partitions[${index}].opaque[${i}].committedAt`),
    };
  });
  const outbox = requireArray(raw.outbox, `partitions[${index}].outbox`).map((row, i) => {
    const action = requireObject(row, `partitions[${index}].outbox[${i}]`);
    const kind = action.kind;
    if (kind !== 'normal' && kind !== 'control') throw new SiteDataPartitionError('backup-shape', `partitions[${index}].outbox[${i}].kind must be normal|control`);
    const actionStatus = action.status;
    if (actionStatus !== 'pending' && actionStatus !== 'isolated') throw new SiteDataPartitionError('backup-shape', `partitions[${index}].outbox[${i}].status must be pending|isolated`);
    return {
      actionId: requireString(action.actionId, `partitions[${index}].outbox[${i}].actionId`),
      kind: kind as 'normal' | 'control',
      sizeBytes: requireNumber(action.sizeBytes, `partitions[${index}].outbox[${i}].sizeBytes`),
      requestJson: requireString(action.requestJson, `partitions[${index}].outbox[${i}].requestJson`),
      status: actionStatus as 'pending' | 'isolated',
      createdAt: requireNumber(action.createdAt, `partitions[${index}].outbox[${i}].createdAt`),
    };
  });
  const cursors = requireArray(raw.cursors, `partitions[${index}].cursors`).map((row, i) => {
    const cursor = requireObject(row, `partitions[${index}].cursors[${i}]`);
    return {
      name: requireString(cursor.name, `partitions[${index}].cursors[${i}].name`),
      value: requireString(cursor.value, `partitions[${index}].cursors[${i}].value`),
      updatedAt: requireNumber(cursor.updatedAt, `partitions[${index}].cursors[${i}].updatedAt`),
    };
  });
  const receipts = requireArray(raw.receipts, `partitions[${index}].receipts`).map((row, i) => {
    const receipt = requireObject(row, `partitions[${index}].receipts[${i}]`);
    return {
      actionId: requireString(receipt.actionId, `partitions[${index}].receipts[${i}].actionId`),
      receipt: receipt.receipt as unknown,
      storedAt: requireNumber(receipt.storedAt, `partitions[${index}].receipts[${i}].storedAt`),
    };
  });
  const producerStreams = requireArray(raw.producerStreams, `partitions[${index}].producerStreams`).map((row, i) => {
    const stream = requireObject(row, `partitions[${index}].producerStreams[${i}]`);
    const streamId = requireString(stream.streamId, `partitions[${index}].producerStreams[${i}].streamId`);
    if (!/^[0-9a-f]{32}$/i.test(streamId)) throw new SiteDataPartitionError('backup-shape', `partitions[${index}].producerStreams[${i}].streamId must be 128bit hex`);
    return { streamId, registeredAt: requireNumber(stream.registeredAt, `partitions[${index}].producerStreams[${i}].registeredAt`) };
  });
  const observationSlots = requireArray(raw.observationSlots, `partitions[${index}].observationSlots`).map((row, i) => {
    const slot = requireObject(row, `partitions[${index}].observationSlots[${i}]`);
    const streamId = requireString(slot.streamId, `partitions[${index}].observationSlots[${i}].streamId`);
    if (!/^[0-9a-f]{32}$/i.test(streamId)) throw new SiteDataPartitionError('backup-shape', `partitions[${index}].observationSlots[${i}].streamId must be 128bit hex`);
    const sourceSlotJson = requireString(slot.sourceSlotJson, `partitions[${index}].observationSlots[${i}].sourceSlotJson`);
    try {
      JSON.parse(sourceSlotJson);
    } catch {
      throw new SiteDataPartitionError('backup-shape', `partitions[${index}].observationSlots[${i}].sourceSlotJson must be JSON`);
    }
    const state = requireObject(slot.state, `partitions[${index}].observationSlots[${i}].state`);
    try {
      validateObservationSlotState(state as never);
    } catch (error) {
      throw new SiteDataPartitionError('backup-shape', `partitions[${index}].observationSlots[${i}].state invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { streamId, sourceSlotJson, state: state as unknown as SiteDataObservationSlotRow['state'], updatedAt: requireNumber(slot.updatedAt, `partitions[${index}].observationSlots[${i}].updatedAt`) };
  });
  return {
    partitionId,
    datasetEpoch,
    status: status as 'active' | 'isolated',
    records,
    opaque,
    outbox,
    cursors,
    receipts,
    producerStreams,
    observationSlots,
    complete: raw.complete === true,
    watermark: typeof raw.watermark === 'string' ? raw.watermark : null,
  };
}

/**
 * 恢复本地备份到目标 endpoint（同身份；每分区单事务原子写，冲突整分区零半写）。
 * 语义（母本§9.5 设备本地备份）：
 *  - 分区身份按目标 URL/instance/account/schemaVersion+备份段 datasetEpoch 重建，必须与段内 partitionId 一致（不信任包内自称身份）。
 *  - 同键同 revision 不同正文 → backup-integrity 整分区回滚；更低 revision 不覆盖（不回滚本地确认态）。
 *  - 旧 pending 原状态写回：恢复不赋予新 epoch/新设备写权（写权只来自当前分区+当前 epoch 正常通道）。
 *  - 不完整镜像（complete=false）仍写回全部资料；调用方不得据此宣称可恢复有效 cursor——
 *    有效 cursor 必须由受控 bootstrap 重新建立。
 */
export async function importSiteDataLocalBackup(
  backup: SiteDataLocalBackup,
  target: SiteDataCloudEndpoint,
  opts: { now?: number } = {},
): Promise<SiteDataLocalBackupImportResult> {
  const parsed = requireObject(backup, 'backup') as unknown as SiteDataLocalBackup;
  validateBackupIdentity(parsed, target);
  const now = opts.now ?? Date.now();
  const endpointKey = siteDataEndpointKey(target);
  const db = await openSiteDataDatabase();
  const total: SiteDataLocalBackupImportResult = {
    partitions: [], records: 0, opaque: 0, outbox: 0, cursors: 0, receipts: 0, producerStreams: 0, observationSlots: 0,
  };
  try {
    // 确保当前分区存在（endpoint 行/分区行初始化，不写业务数据）。
    await ensureSiteDataPartition(target);
    const sections = requireArray(parsed.partitions, 'partitions');
    const seenPartitionIds = new Set<string>();
    const partitionSections: SiteDataLocalBackupPartition[] = [];
    for (let i = 0; i < sections.length; i += 1) {
      const rawSection = requireObject(sections[i], `partitions[${i}]`);
      const declaredPartitionId = requireString(rawSection.partitionId, `partitions[${i}].partitionId`);
      if (seenPartitionIds.has(declaredPartitionId)) {
        throw new SiteDataPartitionError('backup-partition', `duplicate partition section for ${declaredPartitionId}`);
      }
      // 分区身份重建：目标 endpoint 身份 + 备份段 datasetEpoch → 必须与段内 partitionId 一致。
      const epoch = requireString(rawSection.datasetEpoch, `partitions[${i}].datasetEpoch`);
      const rebuilt = siteDataPartitionId({ ...target, datasetEpoch: epoch });
      if (rebuilt !== declaredPartitionId) {
        throw new SiteDataPartitionError('backup-partition', `partitions[${i}].partitionId does not derive from target identity + datasetEpoch`);
      }
      seenPartitionIds.add(declaredPartitionId);
      const validated = validatePartitionSection(sections[i], i);
      partitionSections.push(validated);
      total.partitions.push(declaredPartitionId);
      total.records += validated.records.length;
      total.opaque += validated.opaque.length;
      total.outbox += validated.outbox.length;
      total.cursors += validated.cursors.length;
      total.receipts += validated.receipts.length;
      total.producerStreams += validated.producerStreams.length;
      total.observationSlots += validated.observationSlots.length;
    }
    // 分区段已全部通过身份/形状校验：逐段写回（段间失败不影响已提交段；每段自身零半写）。
    for (const section of partitionSections) {
      await importPartition(db, target, endpointKey, section, now);
    }
    return total;
  } finally {
    // 连接收敛由调用方/DB 模块缓存负责（closeSiteDataDatabase）；这里不关闭，保证后续读写复用同一实例。
  }
}

/**
 * 单分区原子写回（冲突整分区零半写；key 全部重写为目标分区+目标 endpointKey）。
 * 两阶段：先只读校验（kind 换/同 revision 不同正文/同 committedAt 不同 cursor/outbox 容量/槽键重复），
 * 全通过后才进入写阶段——校验失败时该分区任何 store 都无写（fake IDB 的 abort 不回滚已 put 行，
 * 故冲突检查必须在写之前完成，不能依赖事务回滚）。
 */
async function importPartition(
  db: Awaited<ReturnType<typeof openSiteDataDatabase>>,
  target: SiteDataCloudEndpoint,
  endpointKey: string,
  partition: SiteDataLocalBackupPartition,
  now: number,
): Promise<void> {
  const partitionId = partition.partitionId;
  const currentPartitionId = siteDataPartitionId(target);
  const tx = db.transaction(
    ['records', 'opaque', 'outbox', 'cursors', 'receipts', 'producerStreams', 'observationSlots', 'endpoints', 'partitions'],
    'readwrite',
  );
  // ---- 阶段 1：只读校验（任何冲突 → 抛错，本分区零写） ----
  // 段内同键多行（不同 revision）合法：预计算每键写入行（段内取最高 revision；
  // 同 revision 不同正文=段内冲突）。写阶段只写"高于本地"的键，低者不写（资料保全不产生回滚）。
  const recordWinner = new Map<string, SiteDataRecordRow['record']>();
  for (const { record } of partition.records) {
    const keyHex: string = (record.key as { keyHex: string }).keyHex;
    const localRow = await tx.objectStore('records').get([partitionId, keyHex]);
    if (localRow) {
      if (localRow.record.kind !== record.kind) {
        throw new SiteDataPartitionError('backup-integrity', `record kind changed for same key: ${localRow.record.kind} -> ${record.kind}`);
      }
      if (localRow.record.revision === record.revision && canonicalBody(localRow.record) !== canonicalBody(record)) {
        throw new SiteDataPartitionError('backup-integrity', `same revision ${record.revision} with different canonical body for kind=${record.kind} key=${keyHex}`);
      }
    }
    const winner = recordWinner.get(keyHex);
    if (!winner) {
      recordWinner.set(keyHex, record);
      continue;
    }
    if (winner.revision === record.revision && canonicalBody(winner) !== canonicalBody(record)) {
      throw new SiteDataPartitionError('backup-integrity', `same revision ${record.revision} with different canonical body in backup section for kind=${record.kind} key=${keyHex}`);
    }
    if (record.revision > winner.revision) recordWinner.set(keyHex, record);
  }
  for (const item of partition.opaque) {
    const keyHex = opaqueKeyHex(item.record);
    const existing = await tx.objectStore('opaque').get([partitionId, item.siteId, keyHex]);
    if (existing && existing.record.cursor !== item.cursor && existing.record.committedAt === item.committedAt) {
      throw new SiteDataPartitionError('backup-integrity', `opaque conflict for siteId=${item.siteId} key=${keyHex}: same committedAt with different cursor`);
    }
  }
  const allEndpointActions = (await tx.objectStore('outbox').getAll()).filter(row => row.endpointKey === endpointKey);
  const existingPartitionActions = allEndpointActions.filter(row => row.partitionId === partitionId);
  const existingActionIds = new Set(existingPartitionActions.map(row => row.actionId));
  const seqByActionId = new Map(existingPartitionActions.map(row => [row.actionId, row.key[1]] as const));
  const nextSeqBase = allEndpointActions.reduce((max, row) => Math.max(max, row.key[1]), 0);
  let nextSeq = nextSeqBase;
  const writtenIds = new Set<string>();
  const written: SiteDataOutboxActionRow[] = [];
  const ordered = partition.outbox.slice().sort((a, b) => (a.createdAt - b.createdAt) || a.actionId.localeCompare(b.actionId));
  for (const action of ordered) {
    if (writtenIds.has(action.actionId)) continue; // 包内重复 actionId 去重
    writtenIds.add(action.actionId);
    // 未授权保护：本地仍在队列里的同 actionId 动作保持本地状态；本地已有确认回执，
    // 或本地已有确认回执的，不把旧 pending 再度写回复活。
    if (existingActionIds.has(action.actionId)) continue;
    if (await tx.objectStore('receipts').get([partitionId, action.actionId])) continue;
    const seq = seqByActionId.get(action.actionId) ?? (nextSeq += 1);
    written.push({ key: [endpointKey, seq], endpointKey, partitionId, ...action });
  }
  const endpointRow = await tx.objectStore('endpoints').get(endpointKey);
  if (endpointRow) {
    // 容量预检：本地既有行全部保留，只追加未确认且本地缺失的备份动作。
    const afterAll = allEndpointActions.concat(written);
    const normalBytes = afterAll.filter(row => row.kind === 'normal').reduce((sum, row) => sum + row.sizeBytes, 0);
    const normalActions = afterAll.filter(row => row.kind === 'normal').length;
    const controlBytes = afterAll.filter(row => row.kind === 'control').reduce((sum, row) => sum + row.sizeBytes, 0);
    const controlActions = afterAll.filter(row => row.kind === 'control').length;
    if (normalBytes > SITE_DATA_OUTBOX_NORMAL_MAX_BYTES || normalActions > SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS
      || controlBytes > SITE_DATA_OUTBOX_CONTROL_MAX_BYTES || controlActions > SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS) {
      throw new SiteDataPartitionError('outbox-capacity', `restored outbox over budget (normal ${normalBytes}B/${normalActions}, control ${controlBytes}B/${controlActions})`);
    }
  }
  for (const receipt of partition.receipts) {
    const existing = await tx.objectStore('receipts').get([partitionId, receipt.actionId]);
    if (existing && existing.storedAt === receipt.storedAt && jcsCanonicalize(existing.receipt as JcsValue) !== jcsCanonicalize(receipt.receipt as JcsValue)) {
      throw new SiteDataPartitionError('backup-integrity', `receipt conflict for actionId=${receipt.actionId}: same storedAt with different body`);
    }
  }
  const seenSlots = new Set<string>();
  for (const slot of partition.observationSlots) {
    const slotHex = slotHexForSlotJson(slot.sourceSlotJson);
    const slotKey = `${slot.streamId}\u0000${slotHex}`;
    if (seenSlots.has(slotKey)) {
      throw new SiteDataPartitionError('backup-shape', `duplicate observation slot ${slotKey} in backup section`);
    }
    seenSlots.add(slotKey);
  }
  // ---- 阶段 2：写（校验全通过） ----
  // 分区行重建（缺失时）：身份取自目标 endpoint+备份段 epoch；状态=当前分区 active，否则 isolated。
  const existingPartition = await tx.objectStore('partitions').get(partitionId);
  if (!existingPartition) {
    await tx.objectStore('partitions').put({
      partitionId,
      endpointKey,
      canonicalCloudUrl: target.canonicalCloudUrl,
      instanceId: target.instanceId,
      accountId: target.accountId,
      schemaVersion: 1,
      datasetEpoch: partition.datasetEpoch,
      deviceId: target.deviceId,
      status: partitionId === currentPartitionId ? 'active' : 'isolated',
      createdAt: now,
    });
  }
  // 记录：写入行=段内最高 revision 且高于本地（相等且同正文=幂等重写，无害；低于本地=不覆盖，不回滚本地确认态）。
  for (const [keyHex, record] of recordWinner) {
    const localRow = await tx.objectStore('records').get([partitionId, keyHex]);
    if (localRow && record.revision < localRow.record.revision) continue;
    await tx.objectStore('records').put({ key: [partitionId, keyHex], partitionId, record: { ...record, updatedAt: now } });
  }
  // opaque：后写覆盖（完整信封保全，消费标记不伪造）。
  for (const item of partition.opaque) {
    const keyHex = opaqueKeyHex(item.record);
    const existingOpaque = await tx.objectStore('opaque').get([partitionId, item.siteId, keyHex]);
    // 本地已提交的 opaque 更新时不让旧备份回退。
    if (existingOpaque && existingOpaque.record.committedAt > item.committedAt) continue;
    await tx.objectStore('opaque').put({
      key: [partitionId, item.siteId, keyHex],
      partitionId,
      record: { schemaVersion: 1, siteId: item.siteId, record: item.record, cursor: item.cursor, committedAt: item.committedAt },
    });
  }
  // outbox：状态原样写回（pending 不获写权、isolated 不变）；seq 全局单调（同一 endpoint 跨分区合计，母本§7.4）。
  // 只替换备份内 actionId 对应的行；本地其他 actionId 行不动（不删本地未入包的 pending）。
  // 不再按备份 actionId 删除本地 outbox：已有动作的状态属于本机更新事实，不能被旧备份替换。
  for (const row of written) await tx.objectStore('outbox').put(row);
  if (endpointRow) {
    const allAfter = (await tx.objectStore('outbox').getAll()).filter(row => row.endpointKey === endpointKey);
    endpointRow.actionSeq = allAfter.reduce((max, row) => Math.max(max, row.key[1]), 0);
    endpointRow.normalBytes = allAfter.filter(row => row.kind === 'normal').reduce((sum, row) => sum + row.sizeBytes, 0);
    endpointRow.normalActions = allAfter.filter(row => row.kind === 'normal').length;
    endpointRow.controlBytes = allAfter.filter(row => row.kind === 'control').reduce((sum, row) => sum + row.sizeBytes, 0);
    endpointRow.controlActions = allAfter.filter(row => row.kind === 'control').length;
    endpointRow.updatedAt = now;
    await tx.objectStore('endpoints').put(endpointRow);
  }
  // 游标（transport 水位/bootstrap 标记/consumer 标记）：原样写回=资料保全；
  // 有效 cursor 不由恢复赋予——不完整镜像须受控 bootstrap 重建。
  for (const cursor of partition.cursors) {
    const existingCursor = await tx.objectStore('cursors').get([partitionId, cursor.name]);
    if (existingCursor && existingCursor.updatedAt > cursor.updatedAt) continue;
    await tx.objectStore('cursors').put({ key: [partitionId, cursor.name], partitionId, ...cursor });
  }
  for (const receipt of partition.receipts) {
    const existingReceipt = await tx.objectStore('receipts').get([partitionId, receipt.actionId]);
    if (existingReceipt && existingReceipt.storedAt > receipt.storedAt) continue;
    await tx.objectStore('receipts').put({ key: [partitionId, receipt.actionId], partitionId, ...receipt });
  }
  // 流注册：键唯一（endpointKey+streamId）；已存在（如换设备后已重新注册）优先保留现有。
  for (const stream of partition.producerStreams) {
    if ((await tx.objectStore('producerStreams').get([endpointKey, stream.streamId])) === undefined) {
      await tx.objectStore('producerStreams').put({ key: [endpointKey, stream.streamId], endpointKey, partitionId, ...stream });
    }
  }
  // 观察槽：已存在槽不覆盖（本地槽态以当前设备为准）。
  for (const slot of partition.observationSlots) {
    const slotHex = slotHexForSlotJson(slot.sourceSlotJson);
    if ((await tx.objectStore('observationSlots').get([endpointKey, slot.streamId, slotHex])) === undefined) {
      await tx.objectStore('observationSlots').put({ key: [endpointKey, slot.streamId, slotHex], endpointKey, partitionId, ...slot });
    }
  }
  await tx.done;
}

/** 与接收层（siteDataReceive.siteDataCanonicalBody）同口径的规范正文（墓碑 payload=null 归一）。 */
function canonicalBody(record: { kind: string; key: { label: string; members: readonly JcsValue[] }; revision: number; deleted: boolean; payload: JcsValue | null }): string {
  const wireKey: JcsValue = record.kind === 'source-observation'
    ? (record.key.members[0] as JcsValue)
    : [record.key.label, 1, ...record.key.members];
  return jcsCanonicalize({
    kind: record.kind,
    key: wireKey,
    revision: record.revision,
    deleted: record.deleted,
    payload: record.deleted ? null : record.payload,
  } as JcsValue);
}

/** opaque 记录信封键数组 → 规范字节 hex（与 siteDataDatabase.opaqueKeyHex 同口径）。 */
function opaqueKeyHex(record: JcsValue): string {
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    const key = (record as { key?: unknown }).key;
    if (Array.isArray(key)) {
      try {
        return bytesToHex(jcsCanonicalBytes(key as JcsValue));
      } catch { /* fallthrough */ }
    }
  }
  return 'unknown';
}

/** SourceSlot JCS 文本 → 槽 hex（与 DB 层 slotHexFor 同口径；非 field 槽或成员数不符拒绝）。 */
function slotHexForSlotJson(sourceSlotJson: string): string {
  const slot: unknown = JSON.parse(sourceSlotJson);
  if (!Array.isArray(slot) || slot[0] !== 'field' || slot.length !== 5) {
    throw new SiteDataPartitionError('source-slot', 'sourceSlotJson must be a SourceSlot logical key array');
  }
  return bytesToHex(jcsCanonicalBytes(slot as JcsValue));
}
