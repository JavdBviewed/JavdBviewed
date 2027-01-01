/**
 * @file newWorksBatchOpenContinuous.test.ts
 * @description 持续模式：首批发 5 个、存活标签少于阈值后按间隔补下一批、排完收口、手动停止
 * @module dashboard/tabs
 */
import { describe, expect, it, vi } from 'vitest';
import type { NewWorkRecord } from '../../types';
import { createContinuousBatchOpen } from './newWorksBatchOpenContinuous';

function work(id: string): NewWorkRecord {
  return {
    id,
    actorId: `a-${id}`,
    actorName: `演员${id}`,
    title: `${id} 作品`,
    javdbUrl: `https://javdb.com/v/${id}`,
    tags: [],
    discoveredAt: 1,
    isRead: false,
  };
}

interface Harness {
  removedListeners: Set<(tabId: number) => void>;
  timers: Array<{ fn: () => void; at: number; cleared: boolean }>;
  openedUrls: string[];
  progress: Array<{ opened: number; total: number; liveTabs: number }>;
  completes: Array<{ opened: number; total: number }>;
  now: { value: number };
  deps: Parameters<typeof createContinuousBatchOpen>[0];
}

function createHarness(works: NewWorkRecord[], opts: { batchSize?: number; intervalMs?: number } = {}): Harness {
  const removedListeners = new Set<(tabId: number) => void>();
  const timers: Harness['timers'] = [];
  const openedUrls: string[] = [];
  const progress: Harness['progress'] = [];
  const completes: Harness['completes'] = [];
  const now = { value: 1000 };
  let nextTabId = 100;

  const deps: Parameters<typeof createContinuousBatchOpen>[0] = {
    batchSize: opts.batchSize ?? 5,
    intervalMs: opts.intervalMs ?? 10_000,
    listUnread: vi.fn(async () => works),
    openWork: vi.fn(async (item: NewWorkRecord) => {
      openedUrls.push(item.javdbUrl);
      nextTabId += 1;
      return nextTabId;
    }),
    tabs: {
      onRemoved: (listener) => { removedListeners.add(listener); },
      offRemoved: (listener) => { removedListeners.delete(listener); },
    },
    now: () => now.value,
    setTimer: (fn, ms) => {
      const timer = { fn, at: now.value + ms, cleared: false };
      timers.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => { (handle as unknown as Harness['timers'][number]).cleared = true; },
    onProgress: (value) => { progress.push({ opened: value.opened, total: value.total, liveTabs: value.liveTabs }); },
    onComplete: (value) => { completes.push({ ...value }); },
  };
  return { removedListeners, timers, openedUrls, progress, completes, now, deps };
}

function closeTab(h: Harness, tabId: number): void {
  for (const listener of [...h.removedListeners]) listener(tabId);
}

function runTimers(h: Harness): void {
  for (const timer of [...h.timers]) {
    if (timer.cleared) continue;
    timer.cleared = true;
    timer.fn();
  }
}

const WORKS = (count: number) => Array.from({ length: count }, (_, index) => work(`W${index + 1}`));

describe('持续模式：批量打开未读', () => {
  it('开始后先后台打开第一批 5 个，并上报进度', async () => {
    const h = createHarness(WORKS(8));
    const controller = createContinuousBatchOpen(h.deps);

    await controller.start();

    expect(h.openedUrls).toHaveLength(5);
    expect(h.progress.at(-1)).toMatchObject({ opened: 5, total: 8, liveTabs: 5 });
    expect(h.completes).toHaveLength(0);
    expect(controller.isRunning()).toBe(true);
  });

  it('已打开的影片页仍有 5 个时不续批；关掉 1 个后过间隔自动补下一批并收口', async () => {
    const h = createHarness(WORKS(8));
    const controller = createContinuousBatchOpen(h.deps);
    await controller.start();
    const firstTabIds = [101, 102, 103, 104, 105];

    closeTab(h, firstTabIds[0]); // 5 -> 4，少于阈值
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0].at).toBe(1000 + 10_000);
    expect(h.openedUrls).toHaveLength(5); // 还没到间隔，不立刻开

    h.now.value = 11_000;
    runTimers(h);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(h.openedUrls).toHaveLength(8);
    expect(h.completes).toEqual([{ opened: 8, total: 8 }]);
    expect(controller.isRunning()).toBe(false);
  });

  it('还在 5 个或以上时关掉非本次打开的标签不续批', async () => {
    const h = createHarness(WORKS(8));
    const controller = createContinuousBatchOpen(h.deps);
    await controller.start();
    closeTab(h, 999); // 不是本次开的
    expect(h.timers).toHaveLength(0);
    expect(h.openedUrls).toHaveLength(5);
  });

  it('手动停止：清掉待补批次，停止后不再打开', async () => {
    const h = createHarness(WORKS(8));
    const controller = createContinuousBatchOpen(h.deps);
    await controller.start();
    closeTab(h, 101);
    expect(h.timers).toHaveLength(1);

    controller.stop();
    expect(controller.isRunning()).toBe(false);
    expect(h.timers[0].cleared).toBe(true);
    h.now.value = 100_000;
    runTimers(h);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.openedUrls).toHaveLength(5);
    expect(h.removedListeners.size).toBe(0);
  });

  it('没有未读作品时直接完成，不打开任何标签', async () => {
    const h = createHarness([]);
    const controller = createContinuousBatchOpen(h.deps);
    await controller.start();
    expect(h.openedUrls).toHaveLength(0);
    expect(h.completes).toEqual([{ opened: 0, total: 0 }]);
    expect(controller.isRunning()).toBe(false);
  });

  it('标签页创建失败（拿不到 tabId）不算已打开，队列照常往下走', async () => {
    const h = createHarness(WORKS(2));
    let calls = 0;
    h.deps.openWork = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? null : 777;
    });
    const controller = createContinuousBatchOpen(h.deps);
    await controller.start();
    expect(calls).toBe(2);
    expect(h.progress.at(-1)).toMatchObject({ opened: 1, total: 2 });
  });
});
