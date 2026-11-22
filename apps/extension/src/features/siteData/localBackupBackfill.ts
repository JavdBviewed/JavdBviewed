/**
 * @file localBackupBackfill.ts
 * @description P7c 前置 4b 件：本地历史记录一次性回填器（siteDataLocalBackup 历史补传）。
 * 断点（siteDataRuntime 头注释）：接线（build24）之前的本地写永不入队——生产实测
 * streams 注册成功但 records=0。本模块在同步接线可用后一次性扫描本地库
 * javdb_multisite_v1 的 movieStates/sourceHeads，把历史记录转换为与实时写钩子
 * **逐字同形状**的 mutation 入队（直接复用 siteDataWriteHook 的转换函数，不复制逻辑）。
 *
 * 口径（与写钩子映射一致，只补不改）：
 *  - movieStates：仅 status='viewed' 的 movie 记录 → set-discovery-state(read, value=true)。
 *    非 viewed 记录不回填 false：写钩子对「从未进入 viewed」的本地态从不发 false，
 *    历史快照无法区分「曾 viewed 后离开」与「从未 viewed」，补 false 会在云端制造
 *    无事件依据的 read=false 记录（且会污染 baseRevision CAS 链）；
 *  - sourceHeads：逐 head 调 noteSourceHeadCaptured（内部含 partial 跳过/能力位判断/
 *    observe 幂等 noop 去重——与实时 capture 完全同一函数）。
 *
 * 幂等与续跑：
 *  - 完成标记 chrome.storage.local['siteDataBackfillState_v1']（版本化）；done 后再调零副作用；
 *  - 分批（默认 200 条/批，批间让出事件循环），每批结束持久化游标+计数，重启从断点续；
 *  - 三层去重（movie）：(a) records store 已有该 discovery-state 键（活记录或墓碑=同步引擎
 *    已管理该键）→跳过；(b) outbox pending 中已有同键 set-discovery-state op→跳过；
 *    (c) 本次运行内内存集合→跳过。容量错误（outbox-capacity）→保存断点 paused='capacity'，
 *    下轮闹钟触发续跑（重放批由 (b) 过滤）；stream 未注册→head 阶段 paused='stream'，
 *    movie 阶段不受影响，不得置 done。
 *
 * 触发：alarmRouter 的 site-data-sync 分支在 handleSiteDataSyncAlarm 后 fire-and-forget
 * 调用本模块；未登录/无 Cloud 配置（peekSiteDataRuntimeContext()=null）时零副作用返回
 * （不扫描、不写标记）。
 * @module features/siteData
 */
import type { SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import { makeSiteDataLogicalKey } from '../../shared/protocols/siteDataPartition';
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
import { getSiteDataRecord, listSiteDataActions } from '../../platform/storage/siteDataDatabase';
import { discoveryStateReadOps, noteSourceHeadCaptured, SITE_DATA_MAX_OPS_PER_ACTION, workKeyArray } from './siteDataWriteHook';
import { getSiteDataSenderForWrite, peekSiteDataRuntimeContext } from './siteDataRuntime';

/** 完成标记键（版本化：协议键形状若变更，bump 版本即重放）。 */
export const BACKFILL_STATE_KEY = 'siteDataBackfillState_v1';
/** 默认批大小：每批 ≤200 条本地记录；action 内 op 仍按写钩子的 16 上限切。 */
const DEFAULT_BATCH_SIZE = 200;

export interface BackfillCounts {
  moviesSeen: number;
  movieOpsEnqueued: number;
  movieOpsSkipped: number;
  headsSeen: number;
  headsProcessed: number;
}

export interface BackfillState {
  version: 1;
  done: boolean;
  /** 上次中止原因；null=无中断或已解决。 */
  paused: 'capacity' | 'stream' | null;
  /** movie 阶段游标（movieStates 主键 key，null=从头；movie 扫完置 phase='head'）。 */
  phase: 'movie' | 'head';
  movieCursor: string | null;
  headCursor: string | null;
  counts: BackfillCounts;
  startedAt: number;
  finishedAt: number | null;
}

export type BackfillRunResult =
  | { status: 'already-done' }
  | { status: 'no-context' }
  | { status: 'paused'; paused: 'capacity' | 'stream'; counts: BackfillCounts }
  | { status: 'done'; counts: BackfillCounts };

/** 测试注入口：批大小与让出函数（默认真 setTimeout(0)）。 */
export interface BackfillDeps {
  batchSize?: number;
  yieldToEventLoop?: () => Promise<void>;
}

let inFlight: Promise<BackfillRunResult> | null = null;
// 本次运行内已入队键集合（跨批共享；进程重启自然清空——由 (a)(b) 层兜底）。
let seenThisRun = new Set<string>();
// 批首游标快照（movie 容量断点用）：doBackfill 每批入口记录。
let movieCursorAtBatchStart: string | null = null;

async function readState(): Promise<BackfillState | null> {
  const raw = await chrome.storage.local.get(BACKFILL_STATE_KEY);
  const value = raw?.[BACKFILL_STATE_KEY] as BackfillState | undefined;
  if (!value || value.version !== 1 || typeof value.done !== 'boolean') return null;
  return value;
}

async function writeState(state: BackfillState): Promise<void> {
  await chrome.storage.local.set({ [BACKFILL_STATE_KEY]: state });
}

/** 有界游标批扫（keyPath='key' 的字符串主键 store，字典序续扫）。 */
async function scanBatch<T>(store: 'movieStates' | 'sourceHeads', after: string | null, limit: number): Promise<{ rows: { key: string; value: T }[]; ended: boolean }> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction(store, 'readonly');
  try {
    const rows: { key: string; value: T }[] = [];
    let cursor = await tx.store.openCursor(after === null ? undefined : IDBKeyRange.lowerBound(after, true));
    while (cursor && rows.length < limit) {
      rows.push({ key: String(cursor.key), value: cursor.value as T });
      cursor = await cursor.continue();
    }
    await tx.done;
    return { rows, ended: !cursor };
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}

/** outbox pending 中已有的 set-discovery-state(read) 键签名集（去重层 b）。 */
async function pendingDiscoverySignatures(endpoint: SiteDataCloudEndpoint): Promise<Set<string>> {
  const set = new Set<string>();
  const rows = await listSiteDataActions(endpoint, {});
  for (const row of rows) {
    let ops: unknown;
    try {
      ops = (JSON.parse(row.requestJson) as { operations?: unknown }).operations;
    } catch {
      continue;
    }
    if (!Array.isArray(ops)) continue;
    for (const op of ops) {
      const o = op as { op?: string; workKey?: unknown; dimension?: string };
      if (o && o.op === 'set-discovery-state' && o.dimension === 'read') {
        set.add(JSON.stringify([o.workKey, 'read']));
      }
    }
  }
  return set;
}

function discoveryKeySig(ref: SiteMovieRecord['ref']): string {
  return JSON.stringify([workKeyArray(ref), 'read']);
}

function freshState(): BackfillState {
  return {
    version: 1,
    done: false,
    paused: null,
    phase: 'movie',
    movieCursor: null,
    headCursor: null,
    counts: { moviesSeen: 0, movieOpsEnqueued: 0, movieOpsSkipped: 0, headsSeen: 0, headsProcessed: 0 },
    startedAt: Date.now(),
    finishedAt: null,
  };
}

function isCapacityError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'outbox-capacity';
}

/** movie 阶段一批：返回 false=本阶段扫完；抛容量错误前已持久化断点。 */
async function runMovieStep(state: BackfillState, batchSize: number): Promise<boolean> {
  const ctx = peekSiteDataRuntimeContext();
  const sender = getSiteDataSenderForWrite();
  if (!ctx || !sender) throw new Error('backfill-lost-context');
  const { rows, ended } = await scanBatch<SiteMovieRecord>('movieStates', state.movieCursor, batchSize);
  // 每批现取 pending 签名（含实时钩子新入队与上次中断残留）。
  const pending = await pendingDiscoverySignatures(ctx.endpoint);
  const ops: Record<string, unknown>[] = [];
  for (const row of rows) {
    state.counts.moviesSeen++;
    const rec = row.value;
    const isViewedMovie = rec?.ref?.kind === 'movie' && rec?.status === 'viewed';
    if (!isViewedMovie) {
      state.counts.movieOpsSkipped++;
      continue;
    }
    const sig = discoveryKeySig(rec.ref);
    if (pending.has(sig) || seenThisRun.has(sig)) {
      state.counts.movieOpsSkipped++;
      continue;
    }
    // 去重层 (a)：records store 已有该 discovery-state 键（活记录或墓碑）=同步引擎已管理该键，不回填。
    const existing = await getSiteDataRecord(ctx.endpoint, makeSiteDataLogicalKey('discovery-state', [workKeyArray(rec.ref), 'read']));
    if (existing) {
      state.counts.movieOpsSkipped++;
      continue;
    }
    const op = await discoveryStateReadOps(rec.ref, true);
    if (!op) throw new Error('backfill-lost-context');
    seenThisRun.add(sig);
    ops.push(op);
  }
  try {
    for (let i = 0; i < ops.length; i += SITE_DATA_MAX_OPS_PER_ACTION) {
      await sender.enqueueAction(ops.slice(i, i + SITE_DATA_MAX_OPS_PER_ACTION), [], ctx.capabilities);
      state.counts.movieOpsEnqueued += Math.min(SITE_DATA_MAX_OPS_PER_ACTION, ops.length - i);
    }
  } catch (error) {
    if (!isCapacityError(error)) throw error;
    // 断点=批首游标：整批下轮重放，已入队部分由 pending 签名层 (b) 过滤。
    state.paused = 'capacity';
    state.movieCursor = movieCursorAtBatchStart;
    await writeState(state);
    return false;
  }
  state.paused = null;
  state.movieCursor = ended ? null : rows[rows.length - 1]?.key ?? state.movieCursor;
  if (ended) state.phase = 'head';
  await writeState(state);
  return !ended;
}

/** head 阶段一批：返回 false=扫完或挂起（状态已持久化）。 */
async function runHeadStep(state: BackfillState, batchSize: number): Promise<boolean> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx) throw new Error('backfill-lost-context');
  if (!ctx.streamId) {
    state.paused = 'stream';
    await writeState(state);
    return false;
  }
  const { rows, ended } = await scanBatch<SourceMovieHead>('sourceHeads', state.headCursor, batchSize);
  let lastOk = state.headCursor;
  for (const row of rows) {
    state.counts.headsSeen++;
    try {
      const result = await noteSourceHeadCaptured(row.value, { surfaceCapacityError: true });
      if (result === 'skipped-no-stream') {
        state.paused = 'stream';
        state.headCursor = lastOk;
        await writeState(state);
        return false;
      }
      if (result === 'done') state.counts.headsProcessed++;
    } catch (error) {
      if (!isCapacityError(error)) throw error;
      state.paused = 'capacity';
      state.headCursor = lastOk;
      await writeState(state);
      return false;
    }
    lastOk = row.key;
  }
  state.paused = null;
  state.headCursor = ended ? null : lastOk;
  await writeState(state);
  return !ended;
}

/** 重置内存态（仅测试用：跨用例隔离 seen 集合）。 */
export function __resetLocalBackupBackfillForTests(): void {
  seenThisRun = new Set<string>();
  movieCursorAtBatchStart = null;
  inFlight = null;
}

/**
 * 回填主入口：幂等、可重入（在飞 Promise 复用）、断点续跑。
 * alarmRouter 在 site-data-sync 闹钟里 fire-and-forget 调用；异常由调用方吞掉。
 */
export function runLocalBackupBackfill(deps: BackfillDeps = {}): Promise<BackfillRunResult> {
  if (inFlight) return inFlight;
  inFlight = doBackfill(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function doBackfill(deps: BackfillDeps): Promise<BackfillRunResult> {
  const state = await readState();
  if (state?.done) return { status: 'already-done' };
  const ctx = peekSiteDataRuntimeContext();
  const sender = getSiteDataSenderForWrite();
  if (!ctx || !sender) return { status: 'no-context' }; // 未接线：零副作用（不扫描不写标记）。
  const runState = state ?? freshState();
  const batchSize = deps.batchSize ?? DEFAULT_BATCH_SIZE;
  const yieldToEventLoop = deps.yieldToEventLoop ?? (() => new Promise<void>(r => setTimeout(r, 0)));

  try {
    if (runState.phase === 'movie') {
      for (;;) {
        movieCursorAtBatchStart = runState.movieCursor;
        const more = await runMovieStep(runState, batchSize);
        if (runState.paused || !more) break;
        await yieldToEventLoop();
      }
      if (runState.paused) return { status: 'paused', paused: runState.paused, counts: runState.counts };
      seenThisRun = new Set<string>(); // movie 完成，内存签名集使命结束（pending 层接管）
    }
    for (;;) {
      const more = await runHeadStep(runState, batchSize);
      if (runState.paused || !more) break;
      await yieldToEventLoop();
    }
    if (runState.paused) return { status: 'paused', paused: runState.paused, counts: runState.counts };
    runState.done = true;
    runState.finishedAt = Date.now();
    await writeState(runState);
    return { status: 'done', counts: runState.counts };
  } catch (error) {
    if ((error as Error)?.message === 'backfill-lost-context') return { status: 'no-context' };
    throw error;
  }
}
