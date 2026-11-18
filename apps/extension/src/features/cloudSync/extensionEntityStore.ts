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
  clearCloudPending,
  ensureInitialPending,
  listCloudPending,
  refreshCloudPendingWatchedFields,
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
import { mergeEmbyMediaServersForPull, stripEmbySessionFieldsFromValue } from '../../shared/embyMediaServerSync';
import {
  reconcileEmbyLibraryIndexAfterSettingsChange,
  requestEmbyLibrarySyncAfterConfigChange,
} from '../embyLibrary/libraryIndexReconcile';
import { mergeDrive115SessionForPull } from '../../shared/drive115SessionSync';
import { mergeJavdbRoutesForPull } from '../../shared/javdbRouteSync';
import { hydrateLocalIndexImages } from '../embyLibrary/domain/localIndexImages';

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

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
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
 */
export async function countLocalSyncEntities(): Promise<{ total: number; byType: TypeCountMap }> {
  const byType: TypeCountMap = {};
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
  return { total, byType };
}

/** 本地新作品为硬删除语义：远端墓碑批量删除 */
async function newWorksDeleteMany(ids: string[]): Promise<void> {
  for (const id of ids) {
    await newWorksDelete(id);
  }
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

/** Refresh locally authenticated images after settings arrive or credentials rotate. */
export async function rehydrateLocalEmbyIndexImages(): Promise<void> {
  const settings = await getSettings();
  const value = await getValue<unknown>(STORAGE_KEYS.EMBY_LIBRARY_STATE, undefined);
  if (!value || typeof value !== 'object') return;
  const hydrated = hydrateLocalIndexImages(value, settings);
  if (JSON.stringify(hydrated) === JSON.stringify(value)) return;
  markCloudStorageWrite(STORAGE_KEYS.EMBY_LIBRARY_STATE, hydrated);
  await setValue(STORAGE_KEYS.EMBY_LIBRARY_STATE, hydrated);
}

async function applyOne(entity: SyncEntity): Promise<void> {
  const payload = entity.payload;
  switch (entity.type) {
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
      const rec = { ...(asRecord(payload) as unknown as NewWorkRecord), id: entity.id };
      await newWorksBulkPut([rec], { skipCloudEnqueue: true });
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
        subs[entity.id] = payload;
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
      const settings = await getSettings();
      const next = { ...settings, [key]: body.value } as any;
      markCloudStorageWrite(STORAGE_KEYS.SETTINGS, next);
      await setValue(STORAGE_KEYS.SETTINGS, next);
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
            const live = new Set(Object.values(next.entries).flat().map(e => `${e.serverType}:${e.serverUrl}:${e.itemId}`));
            next.catalog = Object.fromEntries(Object.entries(previous.catalog).filter(([, e]) => !e.code || live.has(`${e.serverType}:${e.serverUrl}:${e.itemId}`)));
          }
          await mergePersistedWatchEvidence(mergeWatchEvidenceStates(evidenceFromLibrary(previous), evidenceFromLibrary(next)), merged => markCloudStorageWrite(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, merged));
        }
        // The echo guard must match the authenticated value actually written locally.
        markCloudStorageWrite(key, hydrated);
        await setValue(key, hydrated);
        return;
      }
      const localValue = await getValue<unknown>(key, undefined);
      // settings 键（X2）：按源 id 并集合并 + 丢弃远端会话 + 墓碑前移到 pull 应用层（替换整 blob LWW）
      // settings 键（10-13）：115 会话逐键方向性保护——local 非空 + 远端空 → 保 local（防另一台设备无关设置写抹会话）
      const mergedValue =
        key === STORAGE_KEYS.SETTINGS
          ? mergeJavdbRoutesForPull(localValue, mergeDrive115SessionForPull(localValue, mergeEmbyMediaServersForPull(localValue, value)))
          : mergeMediaCleanupStorageValue(key, localValue, value);
      markCloudStorageWrite(key, mergedValue);
      await setValue(key, mergedValue);
      if (key === STORAGE_KEYS.SETTINGS) {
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
      if (works.length) await newWorksBulkPut(works, { skipCloudEnqueue: true });
      if (workDeletes.length) await newWorksDeleteMany(workDeletes);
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
