/**
 * @file siteDataLibrarySection.ts
 * @description WebDAV 完整备份中的站点数据本地镜像段（javdb_sitedata_v1，含待发 outbox）。
 * 段内容直接使用 siteDataLocalBackup 的本地备份格式（export/import 原样落盘），
 * 与 Cloud 归档（site-data-archive/1）不互认。旧备份缺段=跳过；段存在但损坏=报错，不降级为空。
 * @module features/webdavSync
 */
import type { SiteDataCloudEndpoint } from '../../../shared/protocols/siteDataPartition';
import { CLOUD_SETTINGS_STORAGE_KEY } from '../../../shared/dataAssets/assetRegistry';
import { listSiteDataEndpoints } from '../../../platform/storage/siteDataDatabase';
import { getSettings, getValue } from '../../../utils/storage';
import {
  SITE_DATA_LOCAL_BACKUP_FORMAT,
  type SiteDataLocalBackup,
} from '../../siteData/siteDataLocalBackup';

const SECTION_KEY = 'siteDataLibrary';
const SECTION_INVALID = '站点数据本地备份段无效';

const PARTITION_ARRAY_FIELDS = [
  'records',
  'opaque',
  'outbox',
  'cursors',
  'receipts',
  'producerStreams',
  'observationSlots',
] as const;

export interface SiteDataLibrarySummary {
  partitions: number;
  records: number;
  opaque: number;
  outbox: number;
  outboxPending: number;
  outboxIsolated: number;
  cursors: number;
  receipts: number;
  producerStreams: number;
  observationSlots: number;
  /** 各集合条目总数（记录+opaque+待发+游标+回执+流+观察槽）。 */
  items: number;
  complete: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 段形状校验（预览/导入前）；记录预算与槽状态等深层校验仍由 importSiteDataLocalBackup 完成。 */
export function validateSiteDataLibrarySection(value: unknown): asserts value is SiteDataLocalBackup {
  if (!isPlainObject(value) || value.format !== SITE_DATA_LOCAL_BACKUP_FORMAT) {
    throw new Error(SECTION_INVALID);
  }
  const source = value.source;
  if (!isPlainObject(source)
    || typeof source.canonicalCloudUrl !== 'string'
    || typeof source.instanceId !== 'string'
    || typeof source.accountId !== 'string'
    || typeof source.schemaVersion !== 'number'
    || typeof source.deviceId !== 'string') {
    throw new Error(SECTION_INVALID);
  }
  if (!Array.isArray(value.partitions)) throw new Error(SECTION_INVALID);
  for (const partition of value.partitions) {
    if (!isPlainObject(partition)
      || typeof partition.partitionId !== 'string'
      || typeof partition.datasetEpoch !== 'string'
      || (partition.status !== 'active' && partition.status !== 'isolated')) {
      throw new Error(SECTION_INVALID);
    }
    for (const field of PARTITION_ARRAY_FIELDS) {
      if (!Array.isArray(partition[field])) throw new Error(SECTION_INVALID);
    }
  }
}

/** 原始 JSON 文本校验（parseFullBackupJson 在 JSON.parse 前对根字段调用）。 */
export function validateSiteDataLibraryRaw(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(SECTION_INVALID);
  }
  validateSiteDataLibrarySection(parsed);
}

/** 旧文件缺段保持缺段；存在但损坏不能被降级为空。 */
export function readSiteDataLibrarySection(value: unknown): SiteDataLocalBackup | undefined {
  if (!isPlainObject(value) || !Object.hasOwn(value, SECTION_KEY)) return undefined;
  const section = value[SECTION_KEY];
  if (section === undefined) throw new Error(SECTION_INVALID);
  validateSiteDataLibrarySection(section);
  return section;
}

/** 汇总各分区与集合计数（预览/恢复选项/备份 stats 共用）。 */
export function summarizeSiteDataLibrarySection(backup: SiteDataLocalBackup): SiteDataLibrarySummary {
  const summary: SiteDataLibrarySummary = {
    partitions: backup.partitions.length,
    records: 0,
    opaque: 0,
    outbox: 0,
    outboxPending: 0,
    outboxIsolated: 0,
    cursors: 0,
    receipts: 0,
    producerStreams: 0,
    observationSlots: 0,
    items: 0,
    complete: backup.complete === true,
  };
  for (const partition of backup.partitions) {
    summary.records += partition.records.length;
    summary.opaque += partition.opaque.length;
    summary.outbox += partition.outbox.length;
    for (const action of partition.outbox) {
      if (action.status === 'pending') summary.outboxPending += 1;
      else summary.outboxIsolated += 1;
    }
    summary.cursors += partition.cursors.length;
    summary.receipts += partition.receipts.length;
    summary.producerStreams += partition.producerStreams.length;
    summary.observationSlots += partition.observationSlots.length;
  }
  summary.items = summary.records + summary.opaque + summary.outbox + summary.cursors
    + summary.receipts + summary.producerStreams + summary.observationSlots;
  return summary;
}

/** 备份侧：取最近更新的本机 endpoint 身份（端点表记录当前 epoch 与 deviceId）。 */
export async function resolveSiteDataBackupEndpoint(): Promise<SiteDataCloudEndpoint | undefined> {
  const rows = await listSiteDataEndpoints();
  if (rows.length === 0) return undefined;
  const latest = rows.slice().sort((left, right) =>
    (right.updatedAt - left.updatedAt) || left.endpointKey.localeCompare(right.endpointKey))[0];
  return {
    canonicalCloudUrl: latest.canonicalCloudUrl,
    instanceId: latest.instanceId,
    accountId: latest.accountId,
    schemaVersion: 1,
    datasetEpoch: latest.currentDatasetEpoch,
    deviceId: latest.deviceId,
  };
}

/** 本机当前设备 id：优先 WebDAV clientId（与 cloudSettingsStorage 的共享口径一致），次取 Cloud 配置。 */
async function resolveLocalDeviceId(): Promise<string> {
  try {
    const settings = await getSettings();
    const webdav = (settings as { webdav?: { clientId?: unknown } })?.webdav;
    const clientId = typeof webdav?.clientId === 'string' ? webdav.clientId.trim() : '';
    if (clientId) return clientId;
  } catch {
    /* 读取失败时继续尝试 Cloud 配置 */
  }
  try {
    const cloud = await getValue<Record<string, unknown> | null>(CLOUD_SETTINGS_STORAGE_KEY, null);
    const deviceId = typeof cloud?.deviceId === 'string' ? cloud.deviceId.trim() : '';
    if (deviceId) return deviceId;
  } catch {
    /* 无本机设备身份时退回备份来源设备 */
  }
  return '';
}

/**
 * 恢复侧目标 endpoint：同 URL/instance/account/schemaVersion；deviceId 用本机身份（换设备=同分区）。
 * 本机已有同身份 endpoint 行时沿用其当前 epoch（避免恢复旧备份把当前 epoch 回退）；
 * 否则取备份内 active 分区的 epoch；都没有（空分区段）返回 undefined（无可写回内容）。
 */
export async function resolveSiteDataRestoreEndpoint(
  backup: SiteDataLocalBackup,
): Promise<SiteDataCloudEndpoint | undefined> {
  if (backup.partitions.length === 0) return undefined;
  const source = backup.source;
  let deviceId = '';
  let datasetEpoch = '';
  try {
    const rows = await listSiteDataEndpoints();
    const matches = rows.filter(row =>
      row.canonicalCloudUrl === source.canonicalCloudUrl
      && row.instanceId === source.instanceId
      && row.accountId === source.accountId
      && row.schemaVersion === source.schemaVersion)
      .sort((left, right) => (right.updatedAt - left.updatedAt) || left.endpointKey.localeCompare(right.endpointKey));
    const latest = matches[0];
    if (latest) {
      deviceId = latest.deviceId;
      datasetEpoch = latest.currentDatasetEpoch;
    }
  } catch {
    /* 端点表读取失败时退回本机设备身份与备份 epoch */
  }
  if (!deviceId) deviceId = await resolveLocalDeviceId();
  if (!deviceId) deviceId = source.deviceId;
  if (!datasetEpoch) {
    const active = backup.partitions.find(partition => partition.status === 'active');
    const fallback = active ?? backup.partitions[0];
    datasetEpoch = fallback.datasetEpoch;
  }
  return {
    canonicalCloudUrl: source.canonicalCloudUrl,
    instanceId: source.instanceId,
    accountId: source.accountId,
    schemaVersion: source.schemaVersion,
    datasetEpoch,
    deviceId,
  };
}
