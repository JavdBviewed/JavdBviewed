/**
 * @file enqueueLocalChange.ts
 * @description 本地写入后入 pending 队列（自动同步前置）
 * @module features/cloudSync
 */
import type { SyncEntity } from '@javdb/sync-protocol';
import type { ActorRecord, ListRecord, NewWorkRecord, VideoRecord } from '../../types';
import type { ReportMonthly, ViewsDaily } from '../../types/insights';
import type { MagnetCacheRecord, NewWorksDailyStat } from '../../platform/storage/indexedDb';
import type { NativeWriteJournalEntry, SiteMovieRecord, SiteMovieRef } from '../../shared/protocols/siteMovie';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import { filterOutgoingSyncEntities } from './storageItemPolicy';
import { upsertCloudPending } from './chromePendingStore';
import {
  actorToSyncEntity,
  insightsReportToSyncEntity,
  insightsViewToSyncEntity,
  listToSyncEntity,
  magnetToSyncEntity,
  newWorkDailyStatToSyncEntity,
  newWorkToSyncEntity,
  nativeWriteJournalToSyncEntity,
  imageSearchRecordToSyncEntity,
  preferenceToSyncEntity,
  siteMovieToSyncEntity,
  storageItemToSyncEntity,
  toSyncEntity,
  videoToSyncEntity,
  CLOUD_PREFERENCE_KEYS,
} from './toSyncEntity';
import { STORAGE_KEYS } from '../../utils/config';
import { stripEmbySessionFieldsFromValue } from '../../shared/embyMediaServerSync';
import { readSettingsFieldStamps } from '../../shared/settingsFieldSync';
import { clearNewWorkLocalDeletes } from './newWorkLocalDeletes';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
import { rehydrateLocalEmbyIndexImages } from './embyIndexImageRehydrate';

export async function enqueueSyncEntities(entities: SyncEntity[]): Promise<boolean> {
  const list = await filterOutgoingSyncEntities(entities.filter(Boolean));
  if (!list.length) return false;
  return upsertCloudPending(list);
}

export async function enqueueVideoChange(record: VideoRecord): Promise<void> {
  const e = videoToSyncEntity(record);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueVideoChanges(records: VideoRecord[]): Promise<void> {
  const list = records.map(videoToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueSiteMovieChange(record: SiteMovieRecord): Promise<void> {
  const e = siteMovieToSyncEntity(record);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueSiteMovieChanges(records: SiteMovieRecord[]): Promise<void> {
  const list = records.map(siteMovieToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueSiteMovieDeletion(ref: SiteMovieRef): Promise<void> {
  // 3b 删除墓碑：新库无行内 deletedAt（物理删行），实体形制对齐 subscription/list 删除先例
  //（payload=null + 顶层 deletedAt，updatedAt=now 保证时间戳单调，与 viewedDelete 抬 updatedAt 同语义）。
  const deletedAt = Date.now();
  await upsertCloudPending([{ ...toSyncEntity('site_movie', siteMovieKey(ref), null, deletedAt), deletedAt }]);
}

/** 原站写记录入队（本机 append 成功后调用；unknown 结果同样入队，供对端守卫重复写）。 */
export async function enqueueNativeWriteJournalChange(entry: NativeWriteJournalEntry): Promise<void> {
  const e = nativeWriteJournalToSyncEntity(entry);
  if (e) await upsertCloudPending([e]);
}

/** 本机按保留策略裁掉旧日志时同步删除 Cloud 对应实体，避免远端永久保留已裁剪记录。 */
export async function enqueueNativeWriteJournalDeletion(id: string): Promise<void> {
  const deletedAt = Date.now();
  await upsertCloudPending([{ ...toSyncEntity('native_write_journal', id, null, deletedAt), deletedAt }]);
}

export async function enqueueActorChange(record: ActorRecord): Promise<void> {
  const e = actorToSyncEntity(record);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueActorChanges(records: ActorRecord[]): Promise<void> {
  const list = records.map(actorToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueListChange(record: ListRecord): Promise<void> {
  const e = listToSyncEntity(record);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueListChanges(records: ListRecord[]): Promise<void> {
  const list = records.map(listToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueListDeletions(records: ListRecord[]): Promise<void> {
  // 清单删除墓碑：顶层 deletedAt 一等公民实体（storage_item 墓碑先例形态）；服务端按墓碑存储，拉取侧软删回写
  const list = (records || [])
    .filter((r) => !!r?.id)
    .map((r) => {
      const deletedAt = Number(r.deletedAt) || Date.now();
      return { ...toSyncEntity('list', String(r.id), r, deletedAt), deletedAt };
    });
  if (!list.length) return;
  await upsertCloudPending(list);
}

export async function enqueueNewWorkChange(record: NewWorkRecord): Promise<void> {
  const e = newWorkToSyncEntity(record);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueNewWorkChanges(records: NewWorkRecord[]): Promise<void> {
  const list = records.map(newWorkToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
  // 本地又写回同一行（扫描命中或用户操作）＝用户改主意：撤销压制，照常上云
  await clearNewWorkLocalDeletes(records.map((r: any) => r?.id));
}

export async function enqueueSubscriptionChange(id: string, payload: unknown): Promise<void> {
  if (!id) return;
  await upsertCloudPending([
    toSyncEntity('new_work_subscription', id, payload, Date.now()),
  ]);
}

export async function enqueueSubscriptionDeletion(id: string): Promise<void> {
  if (!id) return;
  // 订阅删除墓碑：与 enqueueListDeletions 同形态（顶层 deletedAt），服务端按墓碑 LWW 存储
  const deletedAt = Date.now();
  await upsertCloudPending([
    { ...toSyncEntity('new_work_subscription', id, null, deletedAt), deletedAt },
  ]);
}

export async function enqueueUserProfileChange(profile: unknown): Promise<void> {
  if (profile == null) return;
  await upsertCloudPending([toSyncEntity('user_profile', 'default', profile, Date.now())]);
}

export async function enqueueSearchPresetChange(id: string, payload: unknown): Promise<void> {
  if (!id) return;
  await upsertCloudPending([toSyncEntity('search_preset', id, payload, Date.now())]);
}

export async function enqueueMagnetChanges(records: MagnetCacheRecord[]): Promise<void> {
  const list = records.map(magnetToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueInsightsViewChange(view: ViewsDaily): Promise<void> {
  const e = insightsViewToSyncEntity(view);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueInsightsViews(views: ViewsDaily[]): Promise<void> {
  const list = views.map(insightsViewToSyncEntity).filter(Boolean) as SyncEntity[];
  if (list.length) await upsertCloudPending(list);
}

export async function enqueueInsightsReportChange(report: ReportMonthly): Promise<void> {
  const e = insightsReportToSyncEntity(report);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueNewWorkDailyStatChange(stat: NewWorksDailyStat): Promise<void> {
  const e = newWorkDailyStatToSyncEntity(stat);
  if (e) await upsertCloudPending([e]);
}

export async function enqueueLogChange(entry: Record<string, unknown>): Promise<void> {
  void entry;
}

export async function enqueueLogChanges(entries: Array<Record<string, unknown>>): Promise<void> {
  void entries;
}

export async function enqueueMagnetPushLogChange(entry: Record<string, unknown>): Promise<void> {
  void entry;
}

export async function enqueueMagnetPushLogChanges(entries: Array<Record<string, unknown>>): Promise<void> {
  void entries;
}

export async function enqueueStorageItemChange(key: string, value: unknown): Promise<void> {
  if (key === STORAGE_KEYS.SETTINGS) {
    // Read current settings: a delayed storage event may contain an older credential.
    await rehydrateLocalEmbyIndexImages();
  }
  // X2：settings 增量入队前剥离 emby 会话字段（与全量快照同口径；本地 storage 不动）
  const sanitized = key === STORAGE_KEYS.SETTINGS ? stripEmbySessionFieldsFromValue(value) : value;
  const e = storageItemToSyncEntity(key, sanitized, Date.now());
  if (!e) return;
  if (key !== STORAGE_KEYS.SETTINGS) {
    await enqueueSyncEntities([e]);
    return;
  }
  const queued = await enqueueSyncEntities([e]);
  if (!queued) return;
  const stamps = readSettingsFieldStamps(sanitized);
  const record = sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? sanitized as Record<string, unknown>
    : {};
  recordLogCenter('INFO', '[SYNC] 设置变更已进入上行队列', {
    trigger: 'storage-change',
    entityUpdatedAt: Number(e.updatedAt) || 0,
    stampedFields: Object.keys(stamps),
    presentFieldCount: Object.keys(record).filter((name) => name !== '__syncFieldUpdatedAt').length,
  });
}

export async function enqueueStorageItemDeletion(key: string): Promise<void> {
  if (!key) return;
  const deletedAt = Date.now();
  await enqueueSyncEntities([
    {
      ...toSyncEntity('storage_item', key, { key }, deletedAt),
      deletedAt,
    },
  ]);
}

export async function enqueuePreferenceChange(key: string, value: unknown): Promise<void> {
  if (!(CLOUD_PREFERENCE_KEYS as readonly string[]).includes(key)) return;
  await upsertCloudPending([preferenceToSyncEntity(key, value)]);
}

/** 入队最多尝试次数（首次 + 重试）；失败经日志+重试，不阻塞主写入路径（10-18 审计 C2-2） */
const CLOUD_ENQUEUE_MAX_ATTEMPTS = 3;
/** 重试退避（ms）：第 1 次失败后 / 第 2 次失败后 */
const CLOUD_ENQUEUE_RETRY_DELAYS_MS = [1000, 4000];

let cloudEnqueueFailureCount = 0;

/** 仅测试/诊断读取：入队重试耗尽、变更未进 pending 队列的次数（10-18 审计 C2-2） */
export function getCloudEnqueueFailureCount(): number {
  return cloudEnqueueFailureCount;
}

async function attemptCloudEnqueue(task: () => Promise<void>, attempt: number): Promise<void> {
  let failed: unknown;
  let failedThrown = false;
  try {
    await task();
  } catch (error) {
    failedThrown = true;
    failed = error;
  }
  if (!failedThrown) return;
  const delayMs = CLOUD_ENQUEUE_RETRY_DELAYS_MS[attempt - 1];
  if (delayMs === undefined) {
    cloudEnqueueFailureCount += 1;
    const detail = describeLogError(failed);
    recordLogCenter('ERROR', `[SYNC] 入队重试耗尽，变更未进 pending 队列: ${detail}`, {
      attempt,
      maxAttempts: CLOUD_ENQUEUE_MAX_ATTEMPTS,
      error: detail,
    });
    return;
  }
  const detail = describeLogError(failed);
  recordLogCenter('WARN', `[SYNC] 入队失败（第 ${attempt}/${CLOUD_ENQUEUE_MAX_ATTEMPTS} 次）：${detail}，${delayMs}ms 后重试`, {
    attempt,
    maxAttempts: CLOUD_ENQUEUE_MAX_ATTEMPTS,
    delayMs,
    error: detail,
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
  await attemptCloudEnqueue(task, attempt + 1);
}

/**
 * fire-and-forget：不阻塞主写入路径；失败走日志+有限重试（10-18 审计 C2-2）。
 * 入队后统一触发 1s 防抖同步（含持久 drain 兜底）——此前该触发只挂在
 * storage.onChanged 白名单链路上，IDB 实体写入入队后只能等周期闹钟，
 * 「改动立刻增量同步」对实体数据形同虚设（11-17 审计死角 #1）。
 * 动态 import：避免与 backgroundCloudSync → enqueueLocalChange 形成静态环。
 */
export function scheduleEnqueue(task: () => Promise<void>): void {
  void attemptCloudEnqueue(task, 1);
  void import('./localChangeDebounce')
    .then((m) => m.scheduleCloudSyncAfterLocalChange())
    .catch(() => {});
}

/**
 * 识图历史按条入队：records 为新增/变化的那几条；removedIds 为删除/清空的墓碑。
 * 由 imageSearch.ts 的 writeHistory 做差量后调用，避免一次把 200 条都推上去。
 */
export async function enqueueImageSearchRecords(
  records: Array<{ id: string; at: number; source: string; status: string; imageName: string; thumb?: string; matches?: unknown[]; note?: string }>,
  removedIds: string[] = [],
): Promise<void> {
  const list = records.map(imageSearchRecordToSyncEntity).filter(Boolean) as SyncEntity[];
  const ts = Date.now();
  for (const id of removedIds) {
    if (!id) continue;
    list.push({ ...toSyncEntity('image_search_record', id, null, ts), deletedAt: ts });
  }
  if (list.length) await upsertCloudPending(list);
}
