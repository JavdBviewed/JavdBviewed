/**
 * @file toSyncEntity.ts
 * @description 本地记录 → SyncEntity 纯映射（无 IO）
 * @module features/cloudSync
 */
import type { SyncEntity } from '@javdb/sync-protocol';
import type { ActorRecord, ListRecord, NewWorkRecord, VideoRecord } from '../../types';
import type { ReportMonthly, ViewsDaily } from '../../types/insights';
import type { MagnetCacheRecord, NewWorksDailyStat } from '../../platform/storage/indexedDb';
import type { NativeWriteJournalEntry, SiteMovieRecord } from '../../shared/protocols/siteMovie';

export function toSyncEntity(
  type: string,
  id: string,
  payload: unknown,
  updatedAt?: number,
): SyncEntity {
  const ts =
    typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : Date.now();
  return {
    id,
    type,
    revision: 1,
    updatedAt: ts,
    payload,
  };
}

/** 软删墓碑提升：deletedAt 有限且 >0 → 顶层实体字段（服务端 S2 墓碑语义裁决键）；其余=不带 */
function withTombstone(e: SyncEntity, rec: { deletedAt?: number } | null | undefined): SyncEntity {
  const ts = Number(rec?.deletedAt);
  if (Number.isFinite(ts) && ts > 0) e.deletedAt = ts;
  return e;
}

export function videoToSyncEntity(v: VideoRecord): SyncEntity | null {
  if (!v?.id) return null;
  return withTombstone(
    toSyncEntity(
      'video',
      String(v.id),
      v,
      Number(v.updatedAt) || Number(v.createdAt) || Date.now(),
    ),
    v,
  );
}

/**
 * 3b：新域站点影片行 → site_movie 实体。id 直接复用既有 canonical key（siteMovieKey(ref)），
 * payload＝整条行对象（含 sv2 全字段与 inheritedAt，服务端不透明存储不裁剪）；墓碑与 video 同形（顶层 deletedAt）。
 * 带 legacyRecordId 的行（3a 继承行 / BIND 行）返回 null：其全字段已整条走 video 实体上云，
 * 再发 site_movie＝同一作品云上两条权威（双写+管理端双计），单一权威归 video。
 */
export function siteMovieToSyncEntity(row: SiteMovieRecord): SyncEntity | null {
  if (!row?.key || !row.ref || row.legacyRecordId) return null;
  return withTombstone(
    toSyncEntity(
      'site_movie',
      String(row.key),
      row,
      Number(row.updatedAt) || Number(row.createdAt) || Date.now(),
    ),
    row as SiteMovieRecord & { deletedAt?: number },
  );
}

/**
 * 原站写记录 → native_write_journal 实体（id 即日志 id，updatedAt 取写入时刻 at）。
 * payload 只显式带出 9 个日志字段：不含响应体、令牌或任何账号信息（解析器本身也禁止其他键）。
 */
export function nativeWriteJournalToSyncEntity(entry: NativeWriteJournalEntry): SyncEntity | null {
  if (!entry?.id) return null;
  const payload: NativeWriteJournalEntry = {
    id: entry.id,
    siteId: entry.siteId,
    origin: entry.origin,
    ref: entry.ref,
    target: entry.target,
    intent: entry.intent,
    at: entry.at,
    result: entry.result,
    ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
  };
  return toSyncEntity('native_write_journal', entry.id, payload, Number(entry.at) || Date.now());
}

export function actorToSyncEntity(a: ActorRecord): SyncEntity | null {
  if (!a?.id) return null;
  return withTombstone(
    toSyncEntity(
      'actor',
      String(a.id),
      a,
      Number(a.updatedAt) || Number(a.createdAt) || Date.now(),
    ),
    a,
  );
}

export function listToSyncEntity(l: ListRecord): SyncEntity | null {
  if (!l?.id) return null;
  return withTombstone(
    toSyncEntity(
      'list',
      String(l.id),
      l,
      Number(l.updatedAt) || Number(l.createdAt) || Date.now(),
    ),
    l,
  );
}

export function newWorkToSyncEntity(w: NewWorkRecord): SyncEntity | null {
  if (!w?.id) return null;
  const ts =
    Number((w as { updatedAt?: number }).updatedAt) ||
    Number((w as { discoveredAt?: number }).discoveredAt) ||
    Date.now();
  return toSyncEntity('new_work', String(w.id), w, ts);
}

export function preferenceToSyncEntity(key: string, value: unknown): SyncEntity {
  return toSyncEntity('preference', key, { key, value }, Date.now());
}

export function magnetToSyncEntity(record: MagnetCacheRecord): SyncEntity | null {
  if (!record?.key) return null;
  return toSyncEntity('magnet', String(record.key), record, Number(record.createdAt) || Date.now());
}

export function insightsViewToSyncEntity(view: ViewsDaily): SyncEntity | null {
  const id = typeof (view as { date?: unknown }).date === 'string' ? (view as { date: string }).date : '';
  if (!id) return null;
  const ts = Number((view as { updatedAt?: number }).updatedAt) || Number((view as { createdAt?: number }).createdAt) || Date.now();
  return toSyncEntity('insights_view', id, view, ts);
}

export function insightsReportToSyncEntity(report: ReportMonthly): SyncEntity | null {
  const id =
    typeof (report as { month?: unknown }).month === 'string'
      ? (report as { month: string }).month
      : '';
  if (!id) return null;
  const ts = Number((report as { updatedAt?: number }).updatedAt) || Number((report as { createdAt?: number }).createdAt) || Date.now();
  return toSyncEntity('insights_report', id, report, ts);
}

export function newWorkDailyStatToSyncEntity(stat: NewWorksDailyStat): SyncEntity | null {
  if (!stat?.date) return null;
  const ts = Number((stat as { updatedAt?: number }).updatedAt) || Number((stat as { createdAt?: number }).createdAt) || Date.now();
  return toSyncEntity('new_work_daily_stat', String(stat.date), stat, ts);
}

export function storageItemToSyncEntity(key: string, value: unknown, updatedAt?: number): SyncEntity | null {
  if (!key) return null;
  return toSyncEntity('storage_item', key, { key, value }, updatedAt);
}

export function logToSyncEntity(entry: Record<string, unknown>): SyncEntity | null {
  const id = resolveLogEntityId(entry);
  if (!id) return null;
  const ts =
    Number(entry.timestampMs) ||
    Number(entry.timestamp) ||
    Number(entry.updatedAt) ||
    Number(entry.createdAt) ||
    Date.now();
  return toSyncEntity('log', id, entry, ts);
}

export function magnetPushLogToSyncEntity(entry: Record<string, unknown>): SyncEntity | null {
  const id = resolveLogEntityId(entry);
  if (!id) return null;
  const ts =
    Number(entry.timestampMs) ||
    Number(entry.timestamp) ||
    Number(entry.updatedAt) ||
    Number(entry.createdAt) ||
    Date.now();
  return toSyncEntity('magnet_push_log', id, entry, ts);
}

/** 日志实体 id：优先自增 id；否则用时间戳 + 消息摘要兜底 */
export function resolveLogEntityId(entry: Record<string, unknown>): string {
  const rawId = entry.id;
  if (typeof rawId === 'number' && Number.isFinite(rawId)) return String(rawId);
  if (typeof rawId === 'string' && rawId.trim()) return rawId.trim();
  const ts =
    Number(entry.timestampMs) ||
    Number(entry.timestamp) ||
    Number(entry.updatedAt) ||
    Number(entry.createdAt) ||
    0;
  const message = typeof entry.message === 'string' ? entry.message : '';
  const type = typeof entry.type === 'string' ? entry.type : '';
  const videoId = typeof entry.videoId === 'string' ? entry.videoId : '';
  const level = typeof entry.level === 'string' ? entry.level : '';
  const fingerprint = [ts, type, level, videoId, message].filter(Boolean).join('|');
  if (!fingerprint) return '';
  return `gen_${simpleHash(fingerprint)}`;
}

function simpleHash(input: string): string {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/** 跨端偏好白名单（与 extensionEntityStore 采集一致） */
export const CLOUD_PREFERENCE_KEYS = ['display', 'dataSync', 'actorLibrary'] as const;

/** 识图历史一条 → image_search_record 实体（id 即记录 id，updatedAt 取记录时间 at）。 */
export function imageSearchRecordToSyncEntity(record: {
  id: string;
  at: number;
  source: string;
  status: string;
  imageName: string;
  thumb?: string;
  matches?: unknown[];
  note?: string;
}): SyncEntity | null {
  if (!record?.id) return null;
  return toSyncEntity('image_search_record', String(record.id), record, Number(record.at) || Date.now());
}
