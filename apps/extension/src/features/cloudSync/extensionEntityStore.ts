import { mergePersistedWatchEvidence } from '../media/mediaWatchEvidence';
import { evidenceFromLibrary, mergeWatchEvidenceStates } from '../media/watchHistory';
import type { EmbyLibraryState } from '../embyLibrary/types';
/**
 * @file extensionEntityStore.ts
 * @description 将本地 IDB / chrome.storage 用户资产映射为 SyncEntity，并写回
 * @module features/cloudSync
 */
import type { LocalEntityStore } from '@javdb/sync-client';
import {
  accountEntityTypesFromMatrix,
  type SyncEntity,
  type SyncEntityType,
} from '@javdb/sync-protocol';
import type { ActorRecord, ListRecord, NewWorkRecord, VideoRecord } from '../../types';
import type { ReportMonthly, ViewsDaily } from '../../types/insights';
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings, getValue, setValue } from '../../utils/storage';
import { readLocalSettingsChangedAt } from '../../shared/localSettingsChange';
import {
  actorsBulkPut,
  actorsGet,
  initDB,
  listsBulkPut,
  listsGet,
  newWorksBulkPut,
  newWorksDelete,
  newWorksGet,
  viewedBulkPut,
  viewedGet,
  type MagnetCacheRecord,
  type NewWorksDailyStat,
} from '../../platform/storage/indexedDb';
import {
  clearNewWorkLocalDelete,
  clearNewWorkLocalDeletes,
  filterSuppressedNewWorkIds,
} from './newWorkLocalDeletes';
import {
  clearCloudPending,
  ensureInitialPending,
  listCloudPending,
  refreshCloudPendingWatchedFields,
  upsertCloudPending,
} from './chromePendingStore';
import {
  CLOUD_SETTINGS_STORAGE_KEY,
  type CloudConnectionSettings,
} from './cloudSettingsStorage';
import { applyLocalMediaIndex, removeLocalMediaIndex } from './localMediaIndexSync';
import { markCloudStorageWrite } from './storageChangeGate';
import { isDevicePrivacyEntity, filterOutgoingSyncEntities, shouldSyncStorageItemKey, shouldReceiveStorageItemKey, STORAGE_ITEM_TYPE } from './storageItemPolicy';
import type { TypeCountMap } from './syncStats';
import { mergeMediaCleanupStorageValue } from '../mediaCleanup';
import { stripEmbySessionFieldsFromValue } from '../../shared/embyMediaServerSync';
import {
  reconcileEmbyLibraryIndexAfterSettingsChange,
  requestEmbyLibrarySyncAfterConfigChange,
} from '../embyLibrary/libraryIndexReconcile';
import {
  latestSettingsFieldStamp,
  mergeSettingsFieldsForPull,
  readSettingsFieldStamps,
  SETTINGS_FIELD_STAMPS_KEY,
} from '../../shared/settingsFieldSync';
import { mergePendingRenameReviews } from '../actors/renameReviewStore';
import { hydrateLocalIndexImages } from '../embyLibrary/domain/localIndexImages';
import { rehydrateLocalEmbyIndexImages } from './embyIndexImageRehydrate';
export { rehydrateLocalEmbyIndexImages } from './embyIndexImageRehydrate';
import { entryCopyId } from '../embyLibrary/domain/serverIdentity';
/* 3b site_movie 实体通道：新域行读写 + 墓碑计数（日志中心既有姿势）+ canonical key 编解码 */
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
/* 3b 计数上限纪律同源常量（徽标合并/SCAN 同量级 20000，单一事实源） */
import { SITE_MOVIE_MERGE_SCAN_LIMIT } from '../../platform/storage/viewedStatusSiteMerge';
import { readSiteMovie, updateSiteMovie, deleteSiteMovieRow } from '../../platform/storage/siteMovieStore';
import { siteMovieKey, siteMovieRefFromKey, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import { parseNativeWriteJournalEntry, type NativeWriteJournalEntry } from '../../shared/protocols/siteMovie';
import {
  deleteNativeWriteJournalFromRemote,
  readNativeWriteJournal,
  readNativeWriteJournalEntry,
  upsertNativeWriteJournalFromRemote,
} from '../../platform/storage/nativeWriteJournalStore';
import {
  imageSearchRecordToSyncEntity,
  nativeWriteJournalToSyncEntity,
  siteMovieToSyncEntity,
  storageItemToSyncEntity,
} from './toSyncEntity';
import { enqueuePersistentLog } from '../../platform/logging/persistentLogQueue';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
import { enqueueSubscriptionChange } from './enqueueLocalChange';

export const EXTENSION_SYNC_ENTITY_TYPES: readonly SyncEntityType[] = [
  'video',
  'actor',
  'list',
  'new_work',
  'new_work_subscription',
  'user_profile',
  'preference',
  'search_preset',
  'magnet',
  'insights_view',
  'insights_report',
  'new_work_daily_stat',
  'site_movie',
  'native_write_journal',
  'image_search_record',
  'storage_item',
  'log',
  'magnet_push_log',
] as const;

/**
 * 启动期契约断言：扩展 adapter 必须覆盖协议矩阵的全部账号实体类型。
 */
export function assertExtensionCloudAdapterCoverage(): void {
  const expected = new Set(accountEntityTypesFromMatrix());
  const actual = new Set(EXTENSION_SYNC_ENTITY_TYPES);
  for (const type of expected) {
    if (!actual.has(type)) {
      throw new Error(`extension cloud adapter missing entity type: ${type}`);
    }
  }
  for (const type of actual) {
    if (!expected.has(type)) {
      throw new Error(`extension cloud adapter has undeclared entity type: ${type}`);
    }
  }
}

function asRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
}

/** 云扫描 new_work 命中演员后要推进的订阅最后检查时间 */
interface CloudScanSubscriptionHint {
  actorId: string;
  time: number;
}

/**
 * 从云扫描 new_work 记录提取「演员 → 扫描时间」。
 * 时间只取记录自身的 discoveredAt，缺失时回退远端实体 updatedAt；
 * 两者都没有时放弃（不得用扩展收到实体的时间冒充扫描时间）。
 */
function cloudScanSubscriptionHint(record: Record<string, unknown>, entityUpdatedAt?: number): CloudScanSubscriptionHint | null {
  if (record.sourceType !== 'cloud-scan') return null;
  const actorId = typeof record.actorId === 'string' ? record.actorId.trim() : '';
  if (!actorId) return null;
  const discoveredAt = Number(record.discoveredAt);
  const updatedAt = Number(entityUpdatedAt);
  const time = Number.isFinite(discoveredAt) && discoveredAt > 0
    ? discoveredAt
    : Number.isFinite(updatedAt) && updatedAt > 0
      ? updatedAt
      : 0;
  if (!time) return null;
  return { actorId, time };
}

/**
 * 云扫描命中演员：推进本机已存在订阅的 lastCheckTime（保留其他字段），
 * 并把更新后的订阅实体入队上行，避免后续云同步用旧订阅实体回写覆盖。
 */
async function advanceSubscriptionsLastCheckFromCloudScan(hints: CloudScanSubscriptionHint[]): Promise<void> {
  if (!hints.length) return;
  const latestByActor = new Map<string, number>();
  for (const hint of hints) {
    const prev = latestByActor.get(hint.actorId) || 0;
    if (hint.time > prev) latestByActor.set(hint.actorId, hint.time);
  }
  if (!latestByActor.size) return;
  let subs: Record<string, unknown>;
  try {
    subs = await getValue<Record<string, unknown>>(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, {});
  } catch {
    return;
  }
  if (!subs || typeof subs !== 'object') return;
  const changed: Array<{ id: string; payload: Record<string, unknown> }> = [];
  latestByActor.forEach((time, actorId) => {
    const sub = subs[actorId];
    if (!sub || typeof sub !== 'object') return;
    const current = Number((sub as { lastCheckTime?: unknown }).lastCheckTime) || 0;
    if (time <= current) return;
    const next = { ...(sub as Record<string, unknown>), lastCheckTime: time };
    subs[actorId] = next;
    changed.push({ id: actorId, payload: next });
  });
  if (!changed.length) return;
  await setValue(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, subs);
  for (const item of changed) {
    try {
      await enqueueSubscriptionChange(item.id, item.payload);
    } catch (error) {
      console.warn('[cloudSync] 云扫描命中后订阅上行入队失败', error);
    }
  }
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/**
 * settings 拉取合并：emby / drive115 / routes 保持既有专用合并；
 * 其余顶层字段按共享的字段时间戳判定较新方（详见 shared/settingsFieldSync.ts）。
 * 本机有未推送保存（protectLocal=true）时沿用原语义：本机已有的顶层设置以本机为准，
 * 同时保留远端新增的本机没有的顶层键。
 */
function mergeSettingsStorageForPull(
  localValue: unknown,
  remoteValue: unknown,
  protectLocal: boolean,
  remoteUpdatedAt: number,
): ReturnType<typeof mergeSettingsFieldsForPull> {
  return mergeSettingsFieldsForPull(localValue, remoteValue, protectLocal, remoteUpdatedAt);
}

/**
 * 拉取时发现本机字段比云端新（未推送标记已清，但字段时间戳更晚）：
 * 保留本机值后把当前 settings 重新补入 pending，下一次同步用本机较新字段修复云端。
 */
async function enqueueSettingsRepairFromPull(
  settingsValue: unknown,
  fields: string[],
  trigger: 'field-merge' | 'delete-protection',
): Promise<void> {
  try {
    const now = Date.now();
    const entity = storageItemToSyncEntity(
      STORAGE_KEYS.SETTINGS,
      stripEmbySessionFieldsFromValue(settingsValue),
      now,
    );
    if (!entity) return;
    const queued = await upsertCloudPending([entity]);
    if (!queued) return;
    const stamps = readSettingsFieldStamps(settingsValue);
    const fieldStamps: Record<string, number> = {};
    for (const field of fields) {
      if (typeof stamps[field] === 'number') fieldStamps[field] = stamps[field];
    }
    recordLogCenter('INFO', '[SYNC] 本机较新设置已补入上行队列修复云端', {
      trigger,
      fields,
      fieldStamps,
      entityUpdatedAt: Number(entity.updatedAt) || now,
    });
  } catch (error) {
    recordLogCenter('WARN', '[SYNC] 本机较新设置补入队失败', {
      trigger,
      fields,
      error: describeLogError(error),
    });
  }
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = ownValue(record, key);
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function timestampFromPayload(payload: unknown, fields: readonly string[]): number {
  const record = asRecord(payload);
  for (const field of fields) {
    const value = ownValue(record, field);
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return Date.now();
}

function toEntity(type: string, id: string, payload: unknown, updatedAt?: number): SyncEntity {
  const ts =
    typeof updatedAt === 'number' && Number.isFinite(updatedAt)
      ? updatedAt
      : Date.now();
  return {
    id,
    type,
    // 本地 revision 仅作占位；服务端 LWW 会升迁
    revision: 1,
    updatedAt: ts,
    payload,
  };
}

function isSettingsStorageItem(entity: SyncEntity): boolean {
  if (entity.type !== STORAGE_ITEM_TYPE) return false;
  const body = asRecord(entity.payload);
  const key = stringField(body, 'key') || entity.id;
  return key === STORAGE_KEYS.SETTINGS;
}

function readAllChromeStorage(): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(null, (res) => resolve(res || {}));
    } catch {
      resolve({});
    }
  });
}

function removeChromeStorageKey(key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.remove([key], () => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * 合并远端 Cloud 连接配置：采用可恢复连接字段，保留本机 deviceId。
 */
async function mergeCloudConnectionSettings(
  remoteValue: unknown,
): Promise<CloudConnectionSettings> {
  const remote = asRecord(remoteValue);
  let local: Partial<CloudConnectionSettings> = {};
  try {
    local = (await getValue<Partial<CloudConnectionSettings>>(CLOUD_SETTINGS_STORAGE_KEY, {})) || {};
  } catch {
    local = {};
  }
  const localDeviceId =
    typeof local.deviceId === 'string' && local.deviceId.trim() ? local.deviceId.trim() : '';
  const remoteDeviceId =
    typeof remote.deviceId === 'string' && remote.deviceId.trim() ? remote.deviceId.trim() : '';
  const baseUrl =
    typeof remote.baseUrl === 'string' && remote.baseUrl.trim()
      ? remote.baseUrl.trim()
      : typeof local.baseUrl === 'string'
        ? local.baseUrl
        : '';
  const deviceLabel =
    typeof remote.deviceLabel === 'string' && remote.deviceLabel.trim()
      ? remote.deviceLabel.trim()
      : typeof local.deviceLabel === 'string'
        ? local.deviceLabel
        : '浏览器扩展';
  const accountIdentifier =
    typeof remote.accountIdentifier === 'string'
      ? remote.accountIdentifier.trim()
      : typeof local.accountIdentifier === 'string'
        ? local.accountIdentifier.trim()
        : '';
  const accountPassword =
    typeof remote.accountPassword === 'string'
      ? remote.accountPassword
      : typeof local.accountPassword === 'string'
        ? local.accountPassword
        : '';
  return {
    baseUrl,
    deviceLabel,
    accountIdentifier,
    accountPassword,
    deviceId: localDeviceId || remoteDeviceId,
    updatedAt:
      typeof remote.updatedAt === 'number' && Number.isFinite(remote.updatedAt)
        ? remote.updatedAt
        : Date.now(),
  };
}

/**
 * 从本地库采集 account 级实体快照（全量）。
 */
export async function collectLocalSyncEntities(): Promise<SyncEntity[]> {
  const db = await initDB();
  const out: SyncEntity[] = [];

  try {
    const videos = (await db.getAll('viewedRecords')) as VideoRecord[];
    for (const v of videos) {
      if (!v?.id) continue;
      const entity = toEntity('video', String(v.id), v, Number(v.updatedAt) || Number(v.createdAt) || Date.now());
      // C1-1：软删墓碑提升顶层 deletedAt（与 list 分支同口径）
      const d = Number(v.deletedAt);
      if (Number.isFinite(d) && d > 0) entity.deletedAt = d;
      out.push(entity);
    }
  } catch {
    // 忽略：本地库可能缺少该表
  }

  try {
    const actors = (await db.getAll('actors')) as ActorRecord[];
    for (const a of actors) {
      if (!a?.id) continue;
      const entity = toEntity('actor', String(a.id), a, Number(a.updatedAt) || Number(a.createdAt) || Date.now());
      // C1-1：软删墓碑提升顶层 deletedAt（与 list 分支同口径）
      const d = Number(a.deletedAt);
      if (Number.isFinite(d) && d > 0) entity.deletedAt = d;
      out.push(entity);
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const lists = (await db.getAll('lists')) as ListRecord[];
    for (const l of lists) {
      if (!l?.id) continue;
      const ts = Number(l.updatedAt) || Number(l.createdAt) || Date.now();
      const entity = toEntity('list', String(l.id), l, ts);
      // 软删清单补顶层 deletedAt：服务端墓碑稳定，全量/增量同内容推送 merged no-op（幂等）
      if (l.deletedAt) entity.deletedAt = l.deletedAt;
      out.push(entity);
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const works = (await db.getAll('newWorks')) as NewWorkRecord[];
    for (const w of works) {
      if (!w?.id) continue;
      const ts = Number((w as { updatedAt?: number }).updatedAt) || Number((w as { discoveredAt?: number }).discoveredAt) || Date.now();
      out.push(toEntity('new_work', String(w.id), w, ts));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const magnets = (await db.getAll('magnets')) as MagnetCacheRecord[];
    for (const m of magnets) {
      if (!m?.key) continue;
      out.push(toEntity('magnet', String(m.key), m, Number(m.createdAt) || Date.now()));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const views = (await db.getAll('insightsViews')) as ViewsDaily[];
    for (const v of views) {
      const id = stringField(asRecord(v), 'date');
      if (!id) continue;
      out.push(toEntity('insights_view', id, v, timestampFromPayload(v, ['updatedAt', 'createdAt'])));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const reports = (await db.getAll('insightsReports')) as ReportMonthly[];
    for (const r of reports) {
      const id = stringField(asRecord(r), 'month');
      if (!id) continue;
      out.push(toEntity('insights_report', id, r, timestampFromPayload(r, ['updatedAt', 'createdAt'])));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const stats = (await db.getAll('newWorksDailyStats')) as NewWorksDailyStat[];
    for (const s of stats) {
      if (!s?.date) continue;
      out.push(toEntity('new_work_daily_stat', String(s.date), s, timestampFromPayload(s, ['updatedAt', 'createdAt'])));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    // 3b：新域纯站点行（工厂过滤 legacy 行；全量快照＝手动兜底/首同步行，历史行另有 siteMovieEntityBackfill）
    const msDb = await openMultisiteDatabase();
    const siteRows = (await msDb.getAll('movieStates')) as SiteMovieRecord[];
    for (const r of siteRows) {
      const entity = siteMovieToSyncEntity(r);
      if (entity) out.push(entity);
    }
  } catch {
    // 忽略：多站点库可能未创建
  }

  try {
    // 原站写记录：逐条实体（id 即日志 id）；换端后守卫「结果未确认/已确认」仍有依据
    const journals = await readNativeWriteJournal();
    for (const row of journals) {
      const entity = nativeWriteJournalToSyncEntity(row);
      if (entity) out.push(entity);
    }
  } catch {
    // 忽略：多站点库可能未创建
  }

  try {
    // 识图历史：按条实体（get 不到就跳过，不影响其余类型）
    const histories = await getValue<unknown[]>('imageSearchHistory', []);
    for (const rec of (Array.isArray(histories) ? histories : []) as Array<{ id?: string }>) {
      const entity = rec?.id ? imageSearchRecordToSyncEntity(rec as any) : null;
      if (entity) out.push(entity);
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const subs = await getValue<Record<string, unknown>>(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, {});
    for (const [id, payload] of Object.entries(subs || {})) {
      out.push(toEntity('new_work_subscription', id, payload, Date.now()));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const profile = await getValue<unknown>(STORAGE_KEYS.USER_PROFILE, null);
    if (profile) {
      out.push(toEntity('user_profile', 'default', profile, Date.now()));
    }
  } catch {
    // 忽略：本地资产缺失不阻断全量同步
  }

  try {
    const presets = await getValue<Record<string, unknown> | unknown[]>(STORAGE_KEYS.ADV_SEARCH_PRESETS, {});
    if (Array.isArray(presets)) {
      presets.forEach((p, i) => {
        const id = String((p as any)?.id || i);
        out.push(toEntity('search_preset', id, p, Date.now()));
      });
    } else if (presets && typeof presets === 'object') {
      for (const [id, payload] of Object.entries(presets)) {
        out.push(toEntity('search_preset', id, payload, Date.now()));
      }
    }
  } catch {
    // 忽略：搜索方案读取失败不阻断全量同步
  }

  try {
    const allStorage = await readAllChromeStorage();
    for (const [key, value] of Object.entries(allStorage)) {
      if (!shouldSyncStorageItemKey(key)) continue;
      // X2：settings 整 blob 上云前剥离 emby 会话字段（本地 storage 不动；drive115 会话保留=用户 10-15 定案）
      const pushValue = key === STORAGE_KEYS.SETTINGS ? stripEmbySessionFieldsFromValue(value) : value;
      out.push(
        toEntity(
          STORAGE_ITEM_TYPE,
          key,
          { key, value: pushValue },
          timestampFromPayload(value, ['updatedAt', 'createdAt', 'savedAt']),
        ),
      );
    }
  } catch {
    // 忽略：Chrome Storage 读取失败不阻断全量同步
  }

  return filterOutgoingSyncEntities(out);
}

/**
 * 3b：site_movie 实体通道轻量计数——movieStates 无 legacyRecordId 索引，只能游标扫，
 * 逐行过工厂判据（siteMovieToSyncEntity 非 null＝纯站点行）＝与上行采集严格同口径，
 * 3a 继承行 / BIND 行（权威在 video 实体）不双计。扫描封顶沿用 viewedStatusSiteMerge
 * SITE_MOVIE_MERGE_SCAN_LIMIT=20000 同源纪律（徽标合并/SCAN 同量级），扫到上限停并置
 * truncated=true（"不完整"如实上报，由调用方标进 truncatedTypes）。异常上抛＝调用方 fail-open。
 */
export async function countSiteMovieEntitiesForCount(
  limit: number = SITE_MOVIE_MERGE_SCAN_LIMIT,
): Promise<{ matched: number; scanned: number; truncated: boolean }> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction('movieStates', 'readonly');
  try {
    let matched = 0;
    let scanned = 0;
    let cursor = await tx.store.openCursor();
    while (cursor && scanned < limit) {
      scanned++;
      if (siteMovieToSyncEntity(cursor.value as SiteMovieRecord)) matched++;
      cursor = await cursor.continue();
    }
    const truncated = Boolean(cursor); // 游标非空＝还有行没看
    await tx.done;
    return { matched, scanned, truncated };
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}

/**
 * chrome.storage.local 键名列表（不读值）。读取失败返回空列表，不阻断统计。
 */
function getChromeStorageKeys(): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.getKeys((keys) => resolve(keys || []));
    } catch {
      resolve([]);
    }
  });
}

/**
 * 本地可同步实体轻量计数（10-24 风险 A）：
 * IDB 走 count() 零记录体传输；chrome.storage 小键直读计数；
 * storage_item 仅 getKeys + 策略过滤计数，不读值。
 * 口径注：count() 不剔除缺 id/key 的失效记录（仅 UI 展示统计，不影响同步语义）。
 * 3b：site_movie 不走 count()——直数 movieStates 会把 3a 继承行/BIND 行算进来（其权威在 video
 * 实体，直数＝比实体通道多计的双口径），改游标+工厂判据有界计数（上限沿用
 * SITE_MOVIE_MERGE_SCAN_LIMIT=20000）；扫到上限置入 truncatedTypes（新增可选字段，
 * total/byType 既有语义不动），任何异常＝省略 byType.site_movie 键，绝不阻断统计/同步。
 */
export async function countLocalSyncEntities(): Promise<{ total: number; byType: TypeCountMap; truncatedTypes?: string[] }> {
  const byType: TypeCountMap = {};
  const truncatedTypes: string[] = [];
  const add = (type: string, n: number): void => {
    if (n > 0) byType[type] = (byType[type] ?? 0) + n;
  };

  const db = await initDB();
  const idbPairs = [
    ["viewedRecords", "video"],
    ["actors", "actor"],
    ["lists", "list"],
    ["newWorks", "new_work"],
    ["magnets", "magnet"],
    ["insightsViews", "insights_view"],
    ["insightsReports", "insights_report"],
    ["newWorksDailyStats", "new_work_daily_stat"],
  ] as const;
  for (const [store, type] of idbPairs) {
    try {
      add(type, await db.count(store));
    } catch {
      // 忽略：本地库可能缺少该表
    }
  }

  // 3b site_movie：工厂口径游标计数（见函数头注释），fail-open 省略键。
  try {
    const siteCounts = await countSiteMovieEntitiesForCount();
    add("site_movie", siteCounts.matched);
    if (siteCounts.truncated) {
      truncatedTypes.push("site_movie");
    }
  } catch {
    // 忽略：新库不可用/扫描异常＝不显示该类型，不阻断其余计数
  }

  // 原站写记录：日志条数即实体条数（id 唯一），读取失败省略该键不阻断统计。
  try {
    add("native_write_journal", (await readNativeWriteJournal()).length);
  } catch {
    // 忽略：新库不可用＝不显示该类型，不阻断其余计数
  }

  try {
    const histories = await getValue<unknown[]>('imageSearchHistory', []);
    add("image_search_record", Array.isArray(histories) ? histories.length : 0);
  } catch {
    // 忽略：本地资产缺失不显示该类型
  }

  try {
    const subs = await getValue<Record<string, unknown>>(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, {});
    add("new_work_subscription", Object.keys(subs || {}).length);
  } catch {
    // 忽略：本地资产缺失不阻断统计
  }

  try {
    const profile = await getValue<unknown>(STORAGE_KEYS.USER_PROFILE, null);
    add("user_profile", profile ? 1 : 0);
  } catch {
    // 忽略：本地资产缺失不阻断统计
  }

  try {
    const presets = await getValue<Record<string, unknown> | unknown[]>(STORAGE_KEYS.ADV_SEARCH_PRESETS, {});
    if (Array.isArray(presets)) {
      add("search_preset", presets.length);
    } else if (presets && typeof presets === "object") {
      add("search_preset", Object.keys(presets).length);
    }
  } catch {
    // 忽略：搜索方案读取失败不阻断统计
  }

  try {
    const keys = await getChromeStorageKeys();
    add("storage_item", keys.filter((key) => shouldSyncStorageItemKey(key)).length);
  } catch {
    // 忽略：Chrome Storage 读取失败不阻断统计
  }

  const total = Object.values(byType).reduce((sum, n) => sum + n, 0);
  return truncatedTypes.length ? { total, byType, truncatedTypes } : { total, byType };
}

/** 本地新作品为硬删除语义：远端墓碑批量删除，并撤销对应本机删除痕迹 */
async function newWorksDeleteMany(ids: string[]): Promise<void> {
  for (const id of ids) {
    await newWorksDelete(id);
  }
  await clearNewWorkLocalDeletes(ids);
}

/**
 * settings 云 pull-apply 成功 → emby 资料库索引即时对账（10-26-emby-index-reconcile）。
 * prev=写入前本地值、next=合并应用值；配置变化且入库开启时触发一次后台同步。
 * fire-and-forget + fail-open：不影响同步主流程，回声（本地与远端一致）diff 为空不触发。
 */
async function reconcileLibraryIndexAfterCloudApply(prevValue: unknown, nextValue: unknown): Promise<void> {
  try {
    const result = await reconcileEmbyLibraryIndexAfterSettingsChange({
      prevSettings: prevValue,
      nextSettings: nextValue,
    });
    if (result.syncSuggested) {
      await requestEmbyLibrarySyncAfterConfigChange('cloud-pull-apply');
    }
  } catch {
    /* fail-open */
  }
}

/**
 * 3b 下行 site_movie 丢弃告警：可计数 WARN 直入日志中心（enqueuePersistentLog 既有姿势，不走 console 噪声）。
 * 隐私面（11-24 抽验整改）：entity.id 是 canonical key＝内含番号明文，而日志脱敏尺只盖 message 不盖 data
 * （dbLogMessageHandlers.ts:33），故 data 禁止带 id/payload 或任何番号派生值；归因只留有限枚举 reason＋site/kind。
 * reason 必须是有限枚举：id-invalid / payload-shape / legacy-row / key-mismatch（禁止拼接 id/payload 内容）。
 */
function warnSiteMovieDiscarded(reason: string, entity: SyncEntity): void {
  try {
    const ref = siteMovieRefFromKey(entity.id);
    enqueuePersistentLog({
      timestamp: new Date().toISOString(),
      level: 'WARN',
      message: `[cloudSync] site_movie 下行丢弃: ${reason}`,
      data: {
        reason,
        site: ref?.siteId ?? 'unknown',
        kind: ref?.kind ?? 'unknown',
      },
    });
  } catch { /* 日志面永远不得影响同步 */ }
}

/** 3b 裁决（11-24）：墓碑压戳掩埋本地更新行的留痕——同样 WARN 入日志中心，data 只带时间戳（无番号/标题/payload）。 */
function warnSiteMovieTombstoneBury(entity: SyncEntity, ts: { localTs: number; incomingTs: number; deletedAt: number }): void {
  try {
    enqueuePersistentLog({
      timestamp: new Date().toISOString(),
      level: 'WARN',
      message: '[cloudSync] site_movie 下行墓碑掩埋本地更新行（与云墓碑压戳语义对齐）',
      data: { type: entity.type, ...ts },
    });
  } catch { /* 日志面永远不得影响同步 */ }
}

async function applyOne(entity: SyncEntity): Promise<void> {
  const payload = entity.payload;
  switch (entity.type) {
    case 'site_movie': {
      // 契约：payload 服务端不透明；下行镜像 video＝整条覆盖，但服务端按 updatedAt LWW，
      // 平手 incoming 胜，故落笔前本地自比对时间戳，防拉取竞态把云旧值盖本地新值。
      const ref = siteMovieRefFromKey(entity.id);
      if (!ref) { warnSiteMovieDiscarded('id-invalid', entity); return; }
      const local = await readSiteMovie(ref);
      const localTs = Number(local?.updatedAt) || 0;
      const incomingTs = Number(entity.updatedAt) || 0;
      if (Number(entity.deletedAt) > 0) {
        // 与云 store.go:2290 decideNonSettingsLWW「墓碑压戳＝无条件」对齐（11-24 裁决）：incoming 是墓碑
        // 即物理删行，不看时间戳（平手/更旧同样掩埋，旧域 video 同款语义）。掩埋本地严格更新行属
        // 丢数据方向，必须留痕 WARN（data 只带时间戳，不带番号/标题/payload）；无本地行＝幂等 no-op 不告警。
        if (local && localTs > incomingTs) {
          warnSiteMovieTombstoneBury(entity, { localTs, incomingTs, deletedAt: Number(entity.deletedAt) });
        }
        await deleteSiteMovieRow(ref, { skipCloudEnqueue: true });
        return;
      }
      const rec = asRecord(payload) as unknown as SiteMovieRecord;
      if (!rec || !rec.status) { warnSiteMovieDiscarded('payload-shape', entity); return; }
      if (rec.legacyRecordId) { warnSiteMovieDiscarded('legacy-row', entity); return; }
      if (String(rec.key ?? '') !== siteMovieKey(ref)) { warnSiteMovieDiscarded('key-mismatch', entity); return; }
      if (local && incomingTs < localTs) return; // LWW 自卫：平手 incoming 胜（与服务端一致）
      // 整条覆盖 + ref/key 以 id 为准（防 payload.ref 漂移）；两条上行出口都要抑制，
      // 否则拉回来的状态会被当成本机改动再上行一遍（真机 2026-11-27 观察到重复计数）。
      const row: SiteMovieRecord = { ...rec, ref, key: siteMovieKey(ref) };
      await updateSiteMovie(ref, () => row, { skipCloudEnqueue: true, skipSiteDataHook: true });
      return;
    }
    case 'native_write_journal': {
      // 原站写记录逐条 LWW（与 site_movie 同口径）：时间戳取 entity.updatedAt（上行＝日志 at），平手 incoming 胜。
      // 远端墓碑无条件删行（服务端墓碑压戳语义）；两条下行出口都跳过上行入队，否则会再推回云端形成回环。
      if (Number(entity.deletedAt) > 0) {
        await deleteNativeWriteJournalFromRemote(entity.id);
        return;
      }
      let rec: NativeWriteJournalEntry;
      try {
        // payload 逐键白名单校验（响应体/令牌/多余字段一律判无效）；id 以实体 id 为准防漂移
        rec = parseNativeWriteJournalEntry({ ...asRecord(payload), id: entity.id });
      } catch {
        return;
      }
      const local = await readNativeWriteJournalEntry(entity.id);
      const localTs = Number(local?.at) || 0;
      const incomingTs = Number(entity.updatedAt) || Number(rec.at) || 0;
      if (local && incomingTs < localTs) return; // LWW 自卫：平手 incoming 胜（与服务端一致）
      await upsertNativeWriteJournalFromRemote(rec);
      return;
    }
    case 'image_search_record': {
      // 按条 LWW：payload 为一条 ImageSearchRecord，id 以实体 id 为准；墓碑删本地同 id 记录。
      // 下行直接写 chrome.storage.local，不走 imageSearch.ts 的写入口，因此不会回环入队。
      const KEY = 'imageSearchHistory';
      let list: Array<Record<string, unknown>> = [];
      try {
        const got = await chrome.storage.local.get(KEY);
        if (Array.isArray(got?.[KEY])) list = got[KEY] as Array<Record<string, unknown>>;
      } catch {
        return;
      }
      if (Number(entity.deletedAt) > 0) {
        const next = list.filter(item => String(item?.id ?? '') !== entity.id);
        if (next.length !== list.length) await chrome.storage.local.set({ [KEY]: next });
        return;
      }
      const rec = asRecord(payload) as Record<string, unknown>;
      if (!rec || typeof rec !== 'object' || typeof rec.status !== 'string' || typeof rec.at !== 'number') return;
      const normalized = { ...rec, id: entity.id } as Record<string, unknown> & { at?: number };
      const idx = list.findIndex(item => String(item?.id ?? '') === entity.id);
      if (idx >= 0) {
        const localAt = Number(list[idx]?.at) || 0;
        const incomingAt = Number(entity.updatedAt) || Number(normalized.at ?? 0) || 0;
        if (incomingAt < localAt) return;
        list = list.map((item, i) => (i === idx ? normalized : item));
      } else {
        list = [normalized, ...list];
      }
      list.sort((a, b) => (Number(b?.at) || 0) - (Number(a?.at) || 0));
      await chrome.storage.local.set({ [KEY]: list.slice(0, 200) });
      return;
    }
    case 'video': {
      const rec = { ...(asRecord(payload) as unknown as VideoRecord), id: entity.id };
      if (entity.deletedAt) {
        // 软删除：保留记录并补上远端墓碑时间
        (rec as any).deletedAt = entity.deletedAt;
      }
      await viewedBulkPut([rec], { skipCloudEnqueue: true });
      return;
    }
    case 'actor': {
      const rec = { ...(asRecord(payload) as unknown as ActorRecord), id: entity.id };
      if (entity.deletedAt) (rec as any).deletedAt = entity.deletedAt;
      await actorsBulkPut([rec], { skipCloudEnqueue: true });
      return;
    }
    case 'list': {
      const rec = { ...(asRecord(payload) as unknown as ListRecord), id: entity.id };
      await listsBulkPut([rec], { skipCloudEnqueue: true });
      return;
    }
    case 'new_work': {
      // 现网 new_work 全部走上面的批量分支，这里只在路由变化时兜底；口径与批量一致。
      if (Number(entity.deletedAt) > 0) {
        // 远端墓碑：本地同为删除语义；痕迹就此让位，否则该行以后永远被压制
        await newWorksDelete(entity.id);
        await clearNewWorkLocalDelete(entity.id);
        return;
      }
      if ((await filterSuppressedNewWorkIds([entity.id])).has(String(entity.id))) {
        // 本机删过、云端仍活：不复活（决策 C）
        return;
      }
      const rec = { ...(asRecord(payload) as unknown as NewWorkRecord), id: entity.id };
      await newWorksBulkPut([rec], { skipCloudEnqueue: true });
      const hint = cloudScanSubscriptionHint(rec as unknown as Record<string, unknown>, Number(entity.updatedAt) || 0);
      if (hint) await advanceSubscriptionsLastCheckFromCloudScan([hint]);
      return;
    }
    case 'magnet': {
      const db = await initDB();
      const rec = { ...(asRecord(payload) as unknown as MagnetCacheRecord), key: entity.id };
      await db.put('magnets', rec);
      return;
    }
    case 'insights_view': {
      const db = await initDB();
      const rec = { ...(asRecord(payload) as unknown as ViewsDaily), date: entity.id };
      await db.put('insightsViews', rec);
      return;
    }
    case 'insights_report': {
      const db = await initDB();
      const rec = { ...(asRecord(payload) as unknown as ReportMonthly), month: entity.id };
      await db.put('insightsReports', rec);
      return;
    }
    case 'new_work_daily_stat': {
      const db = await initDB();
      const rec = { ...(asRecord(payload) as unknown as NewWorksDailyStat), date: entity.id };
      await db.put('newWorksDailyStats', rec);
      return;
    }
    case 'log': {
      if (entity.deletedAt) return;
      const db = await initDB();
      const rec = asRecord(payload);
      const idNum = Number(entity.id);
      const withId =
        Number.isFinite(idNum) && String(idNum) === entity.id
          ? { ...rec, id: idNum }
          : { ...rec, id: entity.id };
      await db.put('logs', withId as any);
      return;
    }
    case 'magnet_push_log': {
      if (entity.deletedAt) return;
      const db = await initDB();
      const rec = asRecord(payload);
      const idNum = Number(entity.id);
      const withId =
        Number.isFinite(idNum) && String(idNum) === entity.id
          ? { ...rec, id: idNum }
          : { ...rec, id: entity.id };
      await db.put('magnetPushLogs', withId as any);
      return;
    }
    case 'new_work_subscription': {
      const subs = await getValue<Record<string, unknown>>(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, {});
      if (entity.deletedAt) {
        delete subs[entity.id];
      } else {
        // lastCheckTime 只前进不后退：云扫描命中已把本机推进到更新时间后，
        // 远端旧订阅实体（如另一轮同步里的陈旧副本）不得把它退回旧值。
        const existing = subs[entity.id];
        const incoming = payload && typeof payload === 'object' ? payload as Record<string, unknown> : payload;
        const existingTime = existing && typeof existing === 'object'
          ? Number((existing as { lastCheckTime?: unknown }).lastCheckTime) || 0
          : 0;
        const incomingTime = incoming && typeof incoming === 'object'
          ? Number((incoming as { lastCheckTime?: unknown }).lastCheckTime) || 0
          : 0;
        subs[entity.id] = existing && existingTime > incomingTime && incoming && typeof incoming === 'object'
          ? { ...(incoming as Record<string, unknown>), lastCheckTime: existingTime }
          : incoming;
      }
      await setValue(STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS, subs);
      return;
    }
    case 'user_profile': {
      if (!entity.deletedAt) {
        await setValue(STORAGE_KEYS.USER_PROFILE, payload);
      }
      return;
    }
    case 'search_preset': {
      const presets = await getValue<Record<string, unknown>>(STORAGE_KEYS.ADV_SEARCH_PRESETS, {});
      const asObj = Array.isArray(presets)
        ? Object.fromEntries(
            presets.map((p, i) => [String((p as any)?.id || i), p as unknown]),
          )
        : { ...(presets || {}) };
      if (entity.deletedAt) delete asObj[entity.id];
      else asObj[entity.id] = payload;
      await setValue(STORAGE_KEYS.ADV_SEARCH_PRESETS, asObj);
      return;
    }
    case 'preference': {
      const body = asRecord(payload);
      const key = String(body.key || entity.id);
      if (!key || entity.deletedAt) return;
      // 旧客户端兼容：新版本用 storage_item/settings 同步完整设置
      if (!['display', 'dataSync', 'actorLibrary'].includes(key)) return;
      // 本机有未推送的 settings 保存时，旧 preference 也不得覆盖本机设置
      if ((await readLocalSettingsChangedAt()) !== undefined) {
        recordLogCenter('INFO', '[SYNC] 旧设置偏好拉取跳过：本机有未推送保存', {
          field: key,
          incomingStamp: Number(entity.updatedAt) || 0,
        });
        return;
      }
      const localSettings = await getValue<unknown>(STORAGE_KEYS.SETTINGS, undefined);
      const localStamps = readSettingsFieldStamps(localSettings);
      const localStamp = localStamps[key] ?? 0;
      const incomingStamp = Number(entity.updatedAt) || 0;
      // 本机该字段的修改时间不早于旧 preference 实体：不得用旧快照覆盖本机较新设置
      // incomingStamp 缺失/为 0 的旧实体同样不能盖掉已打戳的本机字段。
      if (localStamp > 0 && (incomingStamp <= 0 || localStamp >= incomingStamp)) {
        recordLogCenter('INFO', '[SYNC] 旧设置偏好拉取跳过：本机字段更新', {
          field: key,
          localStamp,
          incomingStamp,
        });
        return;
      }
      const settings = await getSettings();
      const next = {
        ...settings,
        [key]: body.value,
        ...(incomingStamp > 0
          ? {
              [SETTINGS_FIELD_STAMPS_KEY]: {
                ...readSettingsFieldStamps(settings),
                [key]: Math.max(localStamp, incomingStamp),
              },
            }
          : {}),
      } as any;
      markCloudStorageWrite(STORAGE_KEYS.SETTINGS, next);
      await setValue(STORAGE_KEYS.SETTINGS, next);
      recordLogCenter('INFO', '[SYNC] 旧设置偏好已应用到本机设置', {
        field: key,
        localStamp,
        incomingStamp,
      });
      return;
    }
    case STORAGE_ITEM_TYPE: {
      if (isDevicePrivacyEntity(entity)) return;
      const body = asRecord(payload);
      const key = stringField(body, 'key') || entity.id;
      if (!shouldReceiveStorageItemKey(key)) return;
      if (key === STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE) {
        if (entity.deletedAt) await removeLocalMediaIndex();
        else await applyLocalMediaIndex(ownValue(body, 'value'));
        return;
      }
      if (entity.deletedAt) {
        // 本机刚保存的 settings 尚未确认推送：云端整包删除同样不得抹掉本机设置
        if (key === STORAGE_KEYS.SETTINGS) {
          const deleteStamp = Math.max(Number(entity.deletedAt) || 0, Number(entity.updatedAt) || 0);
          if ((await readLocalSettingsChangedAt()) !== undefined) {
            recordLogCenter('INFO', '[SYNC] 云端设置删除跳过：本机有未推送保存', { deleteStamp });
            return;
          }
          const localSettings = await getValue<unknown>(STORAGE_KEYS.SETTINGS, undefined);
          const localStamp = latestSettingsFieldStamp(localSettings);
          if (localSettings !== undefined && localStamp > 0 && localStamp >= deleteStamp) {
            // 本机有比云端删除标记更新的人工修改：不删设置，并把本机设置重新入队修复云端
            recordLogCenter('WARN', '[SYNC] 云端设置删除被本机较新改动挡下', { localStamp, deleteStamp });
            await enqueueSettingsRepairFromPull(
              localSettings,
              Object.keys(readSettingsFieldStamps(localSettings)),
              'delete-protection',
            );
            return;
          }
          recordLogCenter('INFO', '[SYNC] 云端设置删除已应用', { localStamp, deleteStamp });
        }
        // Cloud 连接配置删除不抹掉本机 deviceId 身份
        if (key === CLOUD_SETTINGS_STORAGE_KEY) return;
        markCloudStorageWrite(key);
        await removeChromeStorageKey(key);
        return;
      }
      const value = ownValue(body, 'value');
      if (key === CLOUD_SETTINGS_STORAGE_KEY) {
        const merged = await mergeCloudConnectionSettings(value);
        markCloudStorageWrite(key, merged);
        await setValue(key, merged);
        return;
      }
      if (key === STORAGE_KEYS.MEDIA_WATCH_EVIDENCE) {
        await mergePersistedWatchEvidence(value, merged => markCloudStorageWrite(key, merged));
        return;
      }
      if (key === STORAGE_KEYS.EMBY_LIBRARY_STATE) {
        const previous = await getValue<EmbyLibraryState>(key, { entries: {}, updatedAt: 0 });
        const hydrated = hydrateLocalIndexImages(value, await getSettings());
        const next = hydrated as EmbyLibraryState;
        if (next?.entries && typeof next.entries === 'object') {
          // Keep exact unidentified local items; recognized items follow the current aggregate.
          if (previous.catalog) {
            // 副本身份走唯一构造点（§3.1 第 3 条）：此前这里裸拼原始地址，
            // 另一台设备用不同大小写存过同一副本时这里判「不在线」，把已被新索引
            // 覆盖的 catalog 条目留在本机变成永久垃圾。地址小写时结果逐字节不变。
            const live = new Set(Object.values(next.entries).flat().map(e => entryCopyId(e)));
            next.catalog = Object.fromEntries(Object.entries(previous.catalog).filter(([, e]) => !e.code || live.has(entryCopyId(e))));
          }
          await mergePersistedWatchEvidence(mergeWatchEvidenceStates(evidenceFromLibrary(previous), evidenceFromLibrary(next)), merged => markCloudStorageWrite(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, merged));
        }
        // The echo guard must match the authenticated value actually written locally.
        markCloudStorageWrite(key, hydrated);
        await setValue(key, hydrated);
        return;
      }
      const localValue = await getValue<unknown>(key, undefined);
      const protectLocalSettings =
        key === STORAGE_KEYS.SETTINGS &&
        localValue !== undefined &&
        (await readLocalSettingsChangedAt()) !== undefined;
      // settings 键（X2）：按源 id 并集合并 + 丢弃远端会话 + 墓碑前移到 pull 应用层（替换整 blob LWW）
      // settings 键（10-13）：115 会话逐键方向性保护——local 非空 + 远端空 → 保 local（防另一台设备无关设置写抹会话）
      let mergedValue: unknown;
      let localWonSettingsFields = false;
      let settingsLocalWinsKeys: string[] = [];
      let settingsRemoteAppliedKeys: string[] = [];
      let settingsFieldDecisions: ReturnType<typeof mergeSettingsFieldsForPull>['fieldDecisions'] = [];
      if (key === STORAGE_KEYS.SETTINGS) {
        const resolved = mergeSettingsStorageForPull(
          localValue,
          value,
          protectLocalSettings,
          Number(entity.updatedAt) || 0,
        );
        mergedValue = resolved.value;
        settingsLocalWinsKeys = resolved.localWinsKeys;
        // 本机字段按时间戳/旧数据保护胜出：把合并后的本机设置补入 pending 修复云端（pending 已存在时会更新为合并值）。
        localWonSettingsFields = resolved.localWinsKeys.length > 0;
        settingsRemoteAppliedKeys = resolved.remoteAppliedKeys;
        settingsFieldDecisions = resolved.fieldDecisions;
      } else if (key === STORAGE_KEYS.ACTOR_RENAME_REVIEWS) {
        mergedValue = mergePendingRenameReviews(localValue, value);
      } else {
        mergedValue = mergeMediaCleanupStorageValue(key, localValue, value);
      }
      markCloudStorageWrite(key, mergedValue);
      await setValue(key, mergedValue);
      if (key === STORAGE_KEYS.SETTINGS) {
        if (settingsFieldDecisions.length > 0) {
          // 只记录字段名、时间戳、胜方与判定依据；设置值本体（WebDAV 地址、令牌等）不进日志。
          recordLogCenter('INFO', '[SYNC] 云端设置字段合并', {
            remoteUpdatedAt: Number(entity.updatedAt) || 0,
            remoteRevision: Number(entity.revision) || 0,
            pendingLocal: protectLocalSettings,
            remoteAppliedKeys: settingsRemoteAppliedKeys,
            localKeptKeys: settingsLocalWinsKeys,
            decisions: settingsFieldDecisions,
          });
        }
        if (localWonSettingsFields) {
          await enqueueSettingsRepairFromPull(mergedValue, settingsLocalWinsKeys, 'field-merge');
        }
        await rehydrateLocalEmbyIndexImages();
        // emby 入库设置已落到本地（云 pull-apply）→ 索引孤儿条目即时对账（fail-open）
        void reconcileLibraryIndexAfterCloudApply(localValue, mergedValue);
      }
      return;
    }
    default:
      return;
  }
}

/**
 * Dashboard / 扩展页可用的 LocalEntityStore（直接 IDB，不经 background 消息）。
 */
export function createExtensionEntityStore(): LocalEntityStore {
  assertExtensionCloudAdapterCoverage();
  return {
    async listAll() {
      return collectLocalSyncEntities();
    },
    async applyRemote(entities) {
      // 增量 upsert：只 put 本 batch 中的实体，从不 clear 未出现的本地 id（session apply 权威路径）
      const hasSettingsStorageItem = entities.some(isSettingsStorageItem);
      const videos: VideoRecord[] = [];
      const actors: ActorRecord[] = [];
      const lists: ListRecord[] = [];
      const works: NewWorkRecord[] = [];
      const workEntityUpdatedAt = new Map<string, number>();
      const workDeletes: string[] = [];
      const others: SyncEntity[] = [];

      for (const e of entities) {
        if (e.type === 'video') {
          const rec: VideoRecord = { ...(asRecord(e.payload) as unknown as VideoRecord), id: e.id };
          if (e.deletedAt) rec.deletedAt = e.deletedAt; // 远端墓碑必须在批量路径同样生效
          videos.push(rec);
        } else if (e.type === 'actor') {
          const rec: ActorRecord = { ...(asRecord(e.payload) as unknown as ActorRecord), id: e.id };
          if (e.deletedAt) rec.deletedAt = e.deletedAt;
          actors.push(rec);
        } else if (e.type === 'list') {
          // 软删语义（对齐 video/actor）：远端墓碑本地软写回；同 id 新 put 覆盖即复活（LWW）
          const rec: ListRecord = { ...(asRecord(e.payload) as unknown as ListRecord), id: e.id };
          if (e.deletedAt) rec.deletedAt = e.deletedAt;
          lists.push(rec);
        } else if (e.type === 'new_work') {
          if (e.deletedAt) {
            // 本地新作品是硬删除语义：远端墓碑直接删除
            workDeletes.push(e.id);
          } else {
            works.push({ ...(asRecord(e.payload) as unknown as NewWorkRecord), id: e.id });
            workEntityUpdatedAt.set(e.id, Number(e.updatedAt) || 0);
          }
        } else if (e.type === 'preference' && hasSettingsStorageItem) {
          continue;
        } else {
          others.push(e);
        }
      }

      // 远端回写不入 pending：拉取到的实体若重新入队，下次同步会原样推回（回声重推）
      if (videos.length) await viewedBulkPut(videos, { skipCloudEnqueue: true });
      if (actors.length) await actorsBulkPut(actors, { skipCloudEnqueue: true });
      if (lists.length) await listsBulkPut(lists, { skipCloudEnqueue: true });
      if (workDeletes.length) await newWorksDeleteMany(workDeletes);
      if (works.length) {
        // 决策 C：本机删过的 new_work，云端仍在就不复活（远端墓碑已撤销痕迹，不会误压制）
        const suppressed = await filterSuppressedNewWorkIds(works.map((w: any) => w.id));
        const alive = suppressed.size ? works.filter((w: any) => !suppressed.has(String(w.id))) : works;
        if (alive.length) await newWorksBulkPut(alive, { skipCloudEnqueue: true });
        // 云扫描命中的演员：推进对应订阅 lastCheckTime（即使本机已删过该作品，扫描事实成立）
        const hints = works
          .map((w) => cloudScanSubscriptionHint(w as unknown as Record<string, unknown>, workEntityUpdatedAt.get(w.id)))
          .filter((hint): hint is CloudScanSubscriptionHint => hint !== null);
        if (hints.length) {
          try {
            await advanceSubscriptionsLastCheckFromCloudScan(hints);
          } catch (error) {
            console.warn('[cloudSync] 云扫描命中后更新订阅失败', error);
          }
        }
      }
      for (const e of others) {
        await applyOne(e);
      }

      // 触达一下单条 get，帮助发现 IDB 未就绪（失败不阻断）
      try {
        if (videos[0]?.id) await viewedGet(videos[0].id);
        if (actors[0]?.id) await actorsGet(actors[0].id);
        if (lists[0]?.id) await listsGet(lists[0].id);
        if (works[0]?.id) await newWorksGet(works[0].id);
      } catch {
        // 忽略：探测失败不阻断远端应用
      }

      try {
        await refreshCloudPendingWatchedFields(entities);
      } catch (error) {
        // 刷新 pending 失败不阻断远端应用
        console.warn('[cloudSync] 刷新 pending 失败，不阻断远端应用', error);
      }
    },
    async listPending() {
      return filterOutgoingSyncEntities(await listCloudPending());
    },
    async clearPending(keys) {
      await clearCloudPending(keys);
    },
  };
}

export async function preparePushQueueStats(snapshot?: SyncEntity[], opts: { forceFullSeed?: boolean } = {}): Promise<{
  enqueuedNow: number;
  pendingCount: number;
  localEntityCount: number;
}> {
  const localSnapshot = await filterOutgoingSyncEntities(snapshot ?? await collectLocalSyncEntities());
  const enqueuedNow = await ensureInitialPending(localSnapshot, { force: opts.forceFullSeed });
  const pending = await filterOutgoingSyncEntities(await listCloudPending());
  return {
    enqueuedNow,
    pendingCount: pending.length,
    localEntityCount: localSnapshot.length,
  };
}
