/**
 * @file siteMovieEntityBackfill.ts
 * @description 3b：新域 movieStates 历史纯站点行一次性回填（site_movie 实体通道）。
 * 背景：ensureInitialPending 仅对「无同步游标」设备种子全量快照（chromePendingStore.ts 头注释
 * + `!opts.force && hasSyncCursors()` 短路），force=true 是手动「全量兜底」专用（整包重播会把
 * 陈旧 settings blob 以 LWW 冲他端，注释明令禁止自动化）；c8a51503a 先例回拨的是 storage_item
 * 拉取游标（拉方向，不产 push pending）。⇒ 已同步老设备的新类型历史行三条路都覆盖不到，
 * 需要本模块：独立游标分批把纯行（工厂已滤 legacyRecordId 行，继承/BIND 行权威在 video）
 * 入 pending，批 ≤500 条且序列化 ≤1MiB（对齐 JavdBviewed-Cloud/internal/httpapi/sync.go:119-121）。
 *
 * 幂等与续跑（骨架复用 localBackupBackfill.ts 口径）：
 *  - 断点键 chrome.storage.local['siteMovieEntityBackfillState_v1']（独立命名，不与 4b 件互踩）；
 *  - done 后再调零副作用；每批成功入队后才推进游标并持久化（入队抛错=批首游标保留，下轮重放；
 *    upsertCloudPending 内容等值短路=重放不抬 rev）；
 *  - 无云会话（canQueuePending=false）：首批前零副作用返回；中途失去会话则原地暂停，游标不回退；
 *  - inFlight 单例：闹钟重叠时复用同一 Promise；批间让出事件循环（默认真 setTimeout，
 *    测试注入微任务 yield，勿依赖定时器——tests/setup/chrome.ts 全局 fake timers）。
 *
 * 触发：alarmRouter 的 site-data-sync 分支 fire-and-forget。与 3a 继承扫描无饿死：继承只写
 * legacyRecordId 行、回填只捞纯行，集合不相交；done 标记使二次触发即返回，不占闹钟窗口。
 * @module features/siteData
 */
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
import type { SiteMovieRecord } from '../../shared/protocols/siteMovie';
import { siteMovieToSyncEntity } from '../cloudSync/toSyncEntity';
import { upsertCloudPending, canQueuePending } from '../cloudSync/chromePendingStore';
import type { SyncEntity } from '@javdb/sync-protocol';

/** 完成标记键（版本化：id/payload 形状若变更，bump 版本即重放）。 */
export const SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY = 'siteMovieEntityBackfillState_v1';
/** 批上限：500 条（云侧 sync.go 请求实体数上限）。 */
export const SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT = 500;
/** 单请求字节预算：1MiB（云侧 sync.go 请求体上限），按 payload JSON 序列化长度近似。 */
const SITE_MOVIE_ENTITY_BACKFILL_BYTES_BUDGET = 1024 * 1024;

export interface SiteMovieEntityBackfillCounts {
  scanned: number;
  enqueued: number;
  /** 工厂过滤掉的行（legacyRecordId 继承/BIND 行、缺 key/ref 的脏行）。 */
  skipped: number;
}

export interface SiteMovieEntityBackfillState {
  version: 1;
  done: boolean;
  /** 续扫游标（movieStates 主键，字典序 lowerBound exclusive）。 */
  cursor: string | null;
  counts: SiteMovieEntityBackfillCounts;
  startedAt: number;
  finishedAt: number | null;
}

export type SiteMovieEntityBackfillRunResult =
  | { status: 'already-done' }
  | { status: 'no-session'; counts: SiteMovieEntityBackfillCounts }
  | { status: 'paused'; counts: SiteMovieEntityBackfillCounts }
  | { status: 'done'; counts: SiteMovieEntityBackfillCounts };

/** 游标批扫描结果（scan 注入点同形状）。 */
export interface SiteMovieEntityScanPage {
  rows: SiteMovieRecord[];
  lastKey: string | null;
  ended: boolean;
}

export interface SiteMovieEntityBackfillDeps {
  batchSize?: number;
  yieldToEventLoop?: () => Promise<void>;
  scan?: (after: string | null, limit: number) => Promise<SiteMovieEntityScanPage>;
  enqueue?: (entities: SyncEntity[]) => Promise<void>;
  canEnqueue?: () => Promise<boolean>;
  now?: () => number;
}

let inFlight: Promise<SiteMovieEntityBackfillRunResult> | null = null;

async function readState(): Promise<SiteMovieEntityBackfillState | null> {
  const raw = await chrome.storage.local.get(SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY);
  const value = raw?.[SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY] as SiteMovieEntityBackfillState | undefined;
  if (!value || value.version !== 1 || typeof value.done !== 'boolean' || typeof value.cursor !== 'string' && value.cursor !== null) return null;
  return value;
}

async function writeState(state: SiteMovieEntityBackfillState): Promise<void> {
  await chrome.storage.local.set({ [SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY]: state });
}

/** 有界游标批扫（keyPath='key' 字符串主键，字典序续扫）；行数与字节双上限。 */
export async function scanSiteMovieEntityBatch(after: string | null, limit: number): Promise<SiteMovieEntityScanPage> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction('movieStates', 'readonly');
  try {
    const rows: SiteMovieRecord[] = [];
    let bytes = 0;
    let ended = false;
    let cursor = await tx.store.openCursor(after === null ? undefined : IDBKeyRange.lowerBound(after, true));
    while (cursor && rows.length < limit) {
      const size = JSON.stringify(cursor.value).length;
      if (rows.length > 0 && bytes + size > SITE_MOVIE_ENTITY_BACKFILL_BYTES_BUDGET) break; // 预算满：本行留给下批
      rows.push(cursor.value as SiteMovieRecord);
      bytes += size;
      cursor = await cursor.continue();
    }
    ended = !cursor;
    await tx.done;
    return { rows, lastKey: rows.length ? String(rows[rows.length - 1].key) : after, ended };
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}

function freshState(now: () => number): SiteMovieEntityBackfillState {
  return { version: 1, done: false, cursor: null, counts: { scanned: 0, enqueued: 0, skipped: 0 }, startedAt: now(), finishedAt: null };
}

/**
 * 主入口：幂等、可重入（inFlight 复用）、断点续跑。异常由调用方吞掉（alarmRouter fire-and-forget）。
 */
export function runSiteMovieEntityBackfill(deps: SiteMovieEntityBackfillDeps = {}): Promise<SiteMovieEntityBackfillRunResult> {
  if (inFlight) return inFlight;
  inFlight = doRun(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function doRun(deps: SiteMovieEntityBackfillDeps): Promise<SiteMovieEntityBackfillRunResult> {
  const state = await readState();
  if (state?.done) return { status: 'already-done' };
  const runState = state ?? freshState(deps.now ?? Date.now);
  const batchSize = Math.min(deps.batchSize ?? SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT, SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT);
  const scan = deps.scan ?? scanSiteMovieEntityBatch;
  const enqueue = deps.enqueue ?? ((entities: SyncEntity[]) => upsertCloudPending(entities));
  const canEnqueue = deps.canEnqueue ?? canQueuePending;
  const yieldToEventLoop = deps.yieldToEventLoop ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (!(await canEnqueue())) return { status: 'no-session', counts: { ...runState.counts } }; // 首批前=零副作用；中途=游标停在上次成功批
    let page: SiteMovieEntityScanPage;
    try {
      page = await scan(runState.cursor, batchSize);
    } catch {
      return { status: 'paused', counts: { ...runState.counts } }; // 游标未推进，下轮重放
    }
    const entities: SyncEntity[] = [];
    let skipped = 0;
    for (const row of page.rows) {
      const entity = siteMovieToSyncEntity(row);
      if (entity) entities.push(entity);
      else skipped++;
    }
    try {
      if (entities.length) await enqueue(entities);
    } catch {
      return { status: 'paused', counts: { ...runState.counts } }; // 整批重放下轮；pending 内容等值短路保幂等
    }
    runState.counts.scanned += page.rows.length;
    runState.counts.enqueued += entities.length;
    runState.counts.skipped += skipped;
    runState.cursor = page.ended ? null : page.lastKey;
    if (page.ended) {
      runState.done = true;
      runState.finishedAt = (deps.now ?? Date.now)();
      await writeState(runState);
      return { status: 'done', counts: { ...runState.counts } };
    }
    await writeState(runState);
    await yieldToEventLoop();
  }
}

/** 测试/排障用：读当前断点态（null=未开始）。 */
export async function readSiteMovieEntityBackfillState(): Promise<SiteMovieEntityBackfillState | null> {
  return readState();
}

/** 测试用：清空在飞单例（跨用例隔离）。 */
export function __resetSiteMovieEntityBackfillForTests(): void {
  inFlight = null;
}
