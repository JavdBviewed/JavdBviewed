/**
 * @file syncStarvationWatch.ts
 * @description 自动同步「停摆但不报错」的本地看护：连续多轮既没下载也没游标推进时留痕，
 *              供设置面板提示用户手动重拉（本模块不清游标、不触发任何自动重拉）。
 * @module features/cloudSync
 *
 * 背景：本地删除历史作品时不入队墓碑（newWorksDelete 只 db.delete），Cloud 仍按自己的
 * seq 单调推进游标；于是会出现「同步成功、下载 0、游标不动」的健康假象——用户看到的
 * 是「云上有几千条，扩展只剩这些」。修它需要服务端配合或用户显式清游标重拉，
 * 这里先把「看不见」变成「看得见」。
 */
import type { SyncCursorMap } from '@javdb/sync-protocol';

export const CLOUD_SYNC_STARVATION_KEY = 'cloud_sync_starvation_watch_v1';

/** 连续多少轮「零下载且游标不动」才判定停摆（闹钟 30 分钟一次 ⇒ 24 轮≈12 小时） */
export const STARVATION_ROUNDS_THRESHOLD = 24;

export interface StarvationSnapshot {
  /** 上次观察到的游标指纹（类型名:值 排序拼接，用于判断是否推进；值一律转字符串比较） */
  cursors: Record<string, string>;
  /** 连续停摆轮次（有下载或游标推进即归零） */
  stalledRounds: number;
  /** 判定停摆时记录的时间 */
  markedAt: number;
  /** 累计观察轮次（诊断用） */
  rounds: number;
}

export interface StarvationObservation {
  /** 本轮结束后的服务端游标（值可能是字符串或数字，内部统一成字符串指纹） */
  cursors: SyncCursorMap | Record<string, string | number>;
  downloaded: number;
  /** 本地待推条数：非 0 说明是上行积压，不是停摆 */
  pendingCount: number;
  now: number;
}

const EMPTY: StarvationSnapshot = { cursors: {}, stalledRounds: 0, markedAt: 0, rounds: 0 };

/** 把任意形状的游标 Map 归一成 {类型: 字符串值}（数字/字符串都收，其它值丢弃） */
export function fingerprintCursors(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [type, cursor] of Object.entries(value as Record<string, unknown>)) {
    if (typeof cursor === 'number' && Number.isFinite(cursor)) out[type] = String(cursor);
    else if (typeof cursor === 'string' && cursor) out[type] = cursor;
  }
  return out;
}

/** 游标指纹是否有任何变化（新增/移除类型都算变化） */
export function cursorsAdvanced(previous: Record<string, string>, next: Record<string, string>): boolean {
  const prevKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return true;
  return nextKeys.some((type) => previous[type] !== next[type]);
}

/**
 * 纯函数：吃进上一份快照与本轮观察，吐出下一份快照。
 * 判定条件（全部满足才计一轮停摆）：本轮零下载、游标没动、本地没有上行积压。
 */
export function observeSyncRound(
  previous: StarvationSnapshot,
  observation: StarvationObservation,
): StarvationSnapshot {
  const rounds = previous.rounds + 1;
  const fingerprint = fingerprintCursors(observation.cursors);
  const idle =
    observation.downloaded <= 0 &&
    observation.pendingCount <= 0 &&
    !cursorsAdvanced(previous.cursors, fingerprint);
  if (!idle) {
    return { cursors: fingerprint, stalledRounds: 0, markedAt: 0, rounds };
  }
  const stalledRounds = previous.stalledRounds + 1;
  const tripped = stalledRounds >= STARVATION_ROUNDS_THRESHOLD;
  return {
    cursors: fingerprint,
    stalledRounds,
    markedAt: tripped ? (previous.markedAt || observation.now) : 0,
    rounds,
  };
}

export function isStarving(snapshot: StarvationSnapshot | null | undefined): boolean {
  return Boolean(snapshot && snapshot.markedAt > 0);
}

async function readRaw(): Promise<unknown> {
  try {
    const got = await new Promise<Record<string, unknown> | undefined>((resolve) => {
      chrome.storage.local.get([CLOUD_SYNC_STARVATION_KEY], (res) => resolve(res));
    });
    return got?.[CLOUD_SYNC_STARVATION_KEY];
  } catch {
    return undefined;
  }
}

async function writeRaw(snapshot: StarvationSnapshot): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [CLOUD_SYNC_STARVATION_KEY]: snapshot }, () => resolve());
    });
  } catch {
    // 存储不可用：看护降级为不记录，绝不拖垮同步链路
  }
}

function normalizeSnapshot(value: unknown): StarvationSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY };
  const raw = value as Record<string, unknown>;
  const num = (v: unknown, min: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.trunc(v)) : 0;
  const markedAt = num(raw.markedAt, 0);
  const cursors = fingerprintCursors(raw.cursors);
  return {
    cursors,
    stalledRounds: num(raw.stalledRounds, 0),
    markedAt: markedAt > 0 ? markedAt : 0,
    rounds: num(raw.rounds, 0),
  };
}

export async function loadStarvationSnapshot(): Promise<StarvationSnapshot> {
  return normalizeSnapshot(await readRaw());
}

/**
 * 记一轮同步观察并在越线时返回判定（调用方据此写失败留痕）。
 * 返回 null 表示本轮不构成停摆信号。
 */
export async function noteSyncRound(
  observation: StarvationObservation,
): Promise<StarvationSnapshot | null> {
  const next = observeSyncRound(normalizeSnapshot(await readRaw()), observation);
  await writeRaw(next);
  return isStarving(next) ? next : null;
}

/** 手动重拉（清游标）之后调用：看护复位，避免旧计数立刻再次报警 */
export async function resetStarvationWatch(): Promise<void> {
  await writeRaw({ ...EMPTY });
}

export const __testables = { EMPTY, fingerprintCursors };
