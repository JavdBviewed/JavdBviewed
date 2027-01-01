/**
 * @file newWorksBatchOpenContinuous.ts
 * @description 批量打开未读 · 持续模式控制器：后台开批次，盯「本次打开还开着的影片页」，少于阈值自动续批
 * @module dashboard/tabs
 *
 * 规则（用户确认过的口径）：
 * - 后台打开（active:false），不切走当前标签页、不抢焦点；
 * - 只数「这次持续模式打开、还开着的标签页」，其它标签页不算；
 * - 活着的小于阈值（默认 5，即 ≤4）时，等在批次间隔之后自动打开下一批；
 * - 全部未读都排完即收口；手动停止后立刻停，已打开的标签页不动。
 */
import type { NewWorkRecord } from '../../types';
import { UNREAD_BATCH_OPEN_INTERVAL_MS, UNREAD_BATCH_OPEN_SIZE } from './newWorksBatchOpenPolicy';

export interface ContinuousBatchOpenProgress {
  opened: number;
  total: number;
  liveTabs: number;
  batchSize: number;
}

export interface ContinuousBatchOpenDeps {
  /** 本次要处理的作品（全部未读），按顺序排队 */
  listUnread(): Promise<NewWorkRecord[]>;
  /** 后台打开一条并返回它的 tabId；打开失败返回 null/undefined */
  openWork(work: NewWorkRecord): Promise<number | null | undefined>;
  /** 标签页关闭事件的订阅/退订 */
  tabs: {
    onRemoved(listener: (tabId: number) => void): void;
    offRemoved(listener: (tabId: number) => void): void;
  };
  batchSize?: number;
  intervalMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
  onProgress?(progress: ContinuousBatchOpenProgress): void;
  onComplete?(summary: { opened: number; total: number }): void;
}

export interface ContinuousBatchOpenController {
  start(): Promise<void>;
  stop(): void;
  isRunning(): boolean;
}

export function createContinuousBatchOpen(deps: ContinuousBatchOpenDeps): ContinuousBatchOpenController {
  const batchSize = Math.max(1, Math.trunc(deps.batchSize ?? UNREAD_BATCH_OPEN_SIZE));
  const intervalMs = Math.max(0, deps.intervalMs ?? UNREAD_BATCH_OPEN_INTERVAL_MS);
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle));

  let started = false;
  let stopped = false;
  let completed = false;
  let queue: NewWorkRecord[] = [];
  let total = 0;
  let opened = 0;
  let lastBatchAt = 0;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  const liveTabs = new Set<number>();

  const snapshot = (): ContinuousBatchOpenProgress => ({
    opened, total, liveTabs: liveTabs.size, batchSize,
  });

  const emitProgress = (): void => {
    try { deps.onProgress?.(snapshot()); } catch { /* 展示层出错不影响续批 */ }
  };

  const finishIfDone = (): void => {
    if (completed || stopped) return;
    if (queue.length > 0) return;
    completed = true;
    deps.tabs.offRemoved(onTabRemoved);
    try { deps.onComplete?.({ opened, total }); } catch { /* 完成回调出错不影响状态 */ }
  };

  const scheduleNextBatchIfNeeded = (): void => {
    if (stopped || completed || pendingTimer !== null) return;
    if (queue.length === 0 || liveTabs.size >= batchSize) return;
    const wait = Math.max(0, lastBatchAt + intervalMs - now());
    pendingTimer = setTimer(() => {
      pendingTimer = null;
      if (stopped || completed) return;
      if (queue.length === 0) { finishIfDone(); return; }
      if (liveTabs.size >= batchSize) return;
      void openNextBatch();
    }, wait);
  };

  const onTabRemoved = (tabId: number): void => {
    if (!liveTabs.delete(tabId)) return;
    emitProgress();
    scheduleNextBatchIfNeeded();
  };

  async function openNextBatch(): Promise<void> {
    if (stopped || completed) return;
    lastBatchAt = now();
    let attempted = 0;
    while (attempted < batchSize && queue.length > 0 && !stopped) {
      const work = queue.shift() as NewWorkRecord;
      attempted += 1;
      let tabId: number | null | undefined = null;
      try {
        tabId = await deps.openWork(work);
      } catch {
        tabId = null;
      }
      if (typeof tabId === 'number' && Number.isFinite(tabId) && tabId >= 0) {
        liveTabs.add(tabId);
        opened += 1;
      }
    }
    if (stopped) return;
    emitProgress();
    finishIfDone();
    if (!completed) scheduleNextBatchIfNeeded();
  }

  return {
    async start(): Promise<void> {
      if (started || stopped) return;
      started = true;
      deps.tabs.onRemoved(onTabRemoved);
      let works: NewWorkRecord[] = [];
      try {
        works = await deps.listUnread();
      } catch {
        works = [];
      }
      queue = (works || []).filter(work => work && !work.isRead);
      total = queue.length;
      opened = 0;
      emitProgress();
      if (total === 0) {
        finishIfDone();
        return;
      }
      await openNextBatch();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      completed = true;
      deps.tabs.offRemoved(onTabRemoved);
      if (pendingTimer !== null) {
        clearTimer(pendingTimer);
        pendingTimer = null;
      }
    },
    isRunning(): boolean {
      return started && !stopped && !completed;
    },
  };
}
