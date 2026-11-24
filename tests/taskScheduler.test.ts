/**
 * @file taskScheduler.test.ts
 * @description GlobalTaskCenter scheduling 测试
 * @module tests/tests
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GlobalTaskDescriptor } from '../apps/extension/src/shared/taskCenterTypes.ts';
import { GlobalTaskCenter } from '../apps/extension/src/platform/tasks/globalTaskCenter.ts';
import { TASK_CENTER_MESSAGE } from '../apps/extension/src/shared/taskCenterProtocol.ts';

const originalWindow = (globalThis as any).window;
const originalDocument = (globalThis as any).document;
const originalChrome = (globalThis as any).chrome;

(globalThis as any).window = {
  location: { href: 'https://example.com/v/test', pathname: '/v/test' },
  setTimeout,
  clearTimeout,
  setInterval: () => 1,
  clearInterval: () => undefined,
  addEventListener: () => undefined,
};
(globalThis as any).document = {
  visibilityState: 'visible',
  hidden: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
(globalThis as any).chrome = {
  runtime: {
    sendMessage: async () => ({ ok: true }),
    onMessage: { addListener: () => undefined },
  },
  storage: {
    local: {
      get: (_keys: any, callback?: (result: any) => void) => {
        if (typeof callback === 'function') callback({});
        return Promise.resolve({});
      },
      set: async () => undefined,
      remove: async () => undefined,
    },
  },
};

const orchestratorModulePromise = import('../apps/extension/src/apps/content/orchestrator/initOrchestrator.ts');

afterAll(() => {
  (globalThis as any).window = originalWindow;
  (globalThis as any).document = originalDocument;
  (globalThis as any).chrome = originalChrome;
});

function createDescriptor(overrides: Partial<GlobalTaskDescriptor> & Pick<GlobalTaskDescriptor, 'taskId' | 'label'>): GlobalTaskDescriptor {
  const now = Date.now();
  return {
    taskId: overrides.taskId,
    label: overrides.label,
    tabId: overrides.tabId ?? 1,
    pageUrl: overrides.pageUrl ?? '/v/test',
    pageType: overrides.pageType ?? 'video',
    mainId: overrides.mainId ?? 'test',
    pageInstanceId: overrides.pageInstanceId ?? 'page-1',
    phase: overrides.phase ?? 'idle',
    priority: overrides.priority ?? 5,
    cost: overrides.cost ?? 'light',
    visibilityPolicy: overrides.visibilityPolicy ?? 'background_allowed',
    timeoutMs: overrides.timeoutMs ?? 10_000,
    retryLimit: overrides.retryLimit ?? 2,
    dedupeKey: overrides.dedupeKey,
    resumePolicy: overrides.resumePolicy ?? 'restart',
    executionClass: overrides.executionClass,
    shareScope: overrides.shareScope,
    createdAt: overrides.createdAt ?? now,
  };
}

function handle(center: GlobalTaskCenter, message: any, sender: chrome.runtime.MessageSender = {} as chrome.runtime.MessageSender) {
  let response: any;
  center.handleMessage(message, sender, (value) => {
    response = value;
  });
  return response;
}

// 定责（2026-11-24 测试债 batch-3）：GlobalTaskCenter 无 dispose/清理 API（源码 grep 证实），
// 前序用例创建的 center 留下真实时钟合并窗（leaseGrantCoalesceMs=150 :328、persistDebounceMs=500 :378、
// persistBurstWindowMs=3000 :230——探针栈 Timeout._onTimeout(globalTaskCenter.ts:328-329) <<node:internal/timers，
// 孤儿写 dedupeKeys 含 drive115:push/smart-prewarm 等别用例数据）。空闲时孤儿落在无害窗口；
// 高负载下迟到落进计数用例窗口 → `expected "set" to be called 1 times, but got 9 times` /
// `expected 6 to be 1`。首版把固定 sleep(3200) 放用例体内，实测反噬成 `Test timed out in 5000ms.`
// （post3 run1）→ 改为 beforeEach 钩子（10000ms 预算）内『静默期排空』：临时接管 set，连续 800ms
// 无孤儿写入即结束（上限 8000ms），孤儿写全落临时无害桩。断言原文零改动。
async function drainRealClockOrphanWrites(maxMs: number) {
  vi.useRealTimers();
  const local = (globalThis as any).chrome.storage.local;
  const previous = local.set;
  const start = Date.now();
  let last = start;
  local.set = (..._args: unknown[]) => {
    last = Date.now();
    return Promise.resolve();
  };
  try {
    while (Date.now() - last < 800 && Date.now() - start < maxMs) {
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
  } finally {
    local.set = previous;
  }
}

describe('GlobalTaskCenter scheduling', () => {
  it('does not reply to a granted lease before its snapshot is persisted', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const finishWrites: Array<() => void> = [];
    (globalThis as any).chrome.storage.local.set = () => new Promise<void>((resolve) => {
      finishWrites.push(resolve);
    });
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'durable-lease-reply',
        label: 'videoStatus:fullRefresh',
        dedupeKey: 'durable-lease-reply',
      }));
      let resolveResponse: ((value: unknown) => void) | undefined;
      const responsePromise = new Promise<unknown>((resolve) => {
        resolveResponse = resolve;
      });

      center.handleMessage(
        { type: TASK_CENTER_MESSAGE.REQUEST_LEASE, payload: { taskId: 'durable-lease-reply' } },
        {} as chrome.runtime.MessageSender,
        (value) => { resolveResponse?.(value); },
      );

      let settled = false;
      void responsePromise.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);

      // S1-A (cycle-6): 写发生在 150ms 合并窗结束（flush）时，先推进定时器触发 flush 再放行写
      await vi.advanceTimersByTimeAsync(150);
      expect(finishWrites.length).toBe(1); // flush 已发起 storage.set
      expect(settled).toBe(false);         // 响应仍未发出（等待写完成）
      finishWrites.splice(0).forEach((finishWrite) => finishWrite());
      await expect(responsePromise).resolves.toEqual({ granted: true });
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });

  it('persists a granted source-page lease within the 150ms coalesce window (before the SW can stop)', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const snapshots: Array<Record<string, unknown>> = [];
    (globalThis as any).chrome.storage.local.set = async (value: Record<string, unknown>) => {
      snapshots.push(value);
    };
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'durable-source-lease',
        label: 'videoStatus:fullRefresh',
        dedupeKey: 'durable-source-lease',
      }));

      expect(center.requestLease('durable-source-lease')).toEqual({ granted: true });
      expect(snapshots).toHaveLength(0); // S1-A (cycle-6): 合并窗内尚未落盘

      await vi.advanceTimersByTimeAsync(150);
      const persistedTasks = snapshots
        .flatMap((snapshot) => ((snapshot['taskCenter:snapshot'] as any)?.tasks ?? []));
      expect(persistedTasks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          descriptor: expect.objectContaining({ taskId: 'durable-source-lease' }),
          runtime: expect.objectContaining({ status: 'leased' }),
        }),
      ]));
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });

  it('keeps a live lease when asynchronous startup restoration completes', async () => {
    let resolveSnapshot: ((value: Record<string, unknown>) => void) | undefined;
    (globalThis as any).chrome.storage.local.get = (_keys: unknown, callback?: (value: Record<string, unknown>) => void) => {
      const pending = new Promise<Record<string, unknown>>((resolve) => {
        resolveSnapshot = (value) => {
          callback?.(value);
          resolve(value);
        };
      });
      return pending;
    };

    const center = new GlobalTaskCenter();
    const restore = center.restoreFromStorage();
    center.updateVisibility(1, true);
    center.registerTask(createDescriptor({
      taskId: 'live-full-refresh',
      label: 'videoStatus:fullRefresh',
      pageInstanceId: 'live-page',
      dedupeKey: 'live-full-refresh',
    }));

    expect(center.requestLease('live-full-refresh')).toEqual({ granted: true });

    resolveSnapshot?.({
      'taskCenter:snapshot': {
        tasks: [],
        completedLabels: [],
      },
      'taskCenter:dedupeIndex': {},
    });
    await restore;

    expect(center.queryState().tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: 'live-full-refresh', status: 'leased' }),
    ]));
  });

  it('requestLease ignores preregistered tasks that have not queued yet', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, true);

    center.registerTask(createDescriptor({
      taskId: 'registered-a',
      label: 'videoEnhancement:runTitle',
      priority: 9,
      createdAt: Date.now() - 5_000,
    }));

    center.registerTask(createDescriptor({
      taskId: 'ready-b',
      label: 'videoEnhancement:runFC2Breaker',
      priority: 5,
      createdAt: Date.now(),
    }));

    const lease = center.requestLease('ready-b');

    expect(lease.granted).toBe(true);
  });

  it('requestLease still respects queued higher-priority peers', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, true);

    center.registerTask(createDescriptor({
      taskId: 'queued-a',
      label: 'videoEnhancement:runTitle',
      priority: 9,
    }));
    center.registerTask(createDescriptor({
      taskId: 'ready-b',
      label: 'videoEnhancement:runFC2Breaker',
      priority: 5,
    }));

    const firstAttempt = center.requestLease('queued-a');
    expect(firstAttempt.granted).toBe(true);
    center.pauseTask('queued-a', 'test-release');
    center.resumeTask('queued-a');

    const competing = center.requestLease('ready-b');

    expect(competing.granted).toBe(false);
    expect(competing.waitReason).toBe('higher-priority-wait');
  });

  it('runs queued high-priority detail work before aged idle work in the same bucket', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      for (let index = 0; index < 7; index += 1) {
        center.updateVisibility(index + 1, true);
        center.registerTask(createDescriptor({
          taskId: `fresh-high-work-${index}`,
          label: 'videoEnhancement:initCore',
          tabId: index + 1,
          pageInstanceId: `high-page-${index}`,
          phase: 'high',
          priority: 8,
          createdAt: startedAt + index,
          dedupeKey: `fresh-high-work:${index}`,
        }));
      }
      center.updateVisibility(20, true);
      center.registerTask(createDescriptor({
        taskId: 'idle-detail-finish',
        label: 'videoEnhancement:runTitle',
        tabId: 20,
        pageInstanceId: 'idle-detail-page',
        phase: 'idle',
        priority: 5,
        createdAt: startedAt,
        dedupeKey: 'idle-detail-finish',
      }));

      for (let index = 0; index < 6; index += 1) {
        expect(center.requestLease(`fresh-high-work-${index}`)).toEqual({ granted: true });
      }
      expect(center.requestLease('fresh-high-work-6')).toEqual({
        granted: false,
        waitReason: 'global-budget',
      });

      expect(center.requestLease('idle-detail-finish')).toEqual({
        granted: false,
        waitReason: 'higher-priority-wait',
      });

      center.completeTask('fresh-high-work-0');
      center.completeTask('fresh-high-work-1');
      vi.setSystemTime(startedAt + 15_000);

      expect(center.requestLease('fresh-high-work-6')).toEqual({ granted: true });
      center.completeTask('fresh-high-work-6');

      expect(center.requestLease('idle-detail-finish')).toEqual({ granted: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets aged deferred metadata loading claim the next video-light lease after high work has run', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, true);
      center.updateVisibility(2, true);
      center.registerTask(createDescriptor({
        taskId: 'aged-load-data',
        label: 'videoEnhancement:loadData',
        tabId: 1,
        pageInstanceId: 'deferred-page',
        phase: 'deferred',
        priority: 5,
        createdAt: startedAt,
        dedupeKey: 'aged-load-data',
      }));
      center.registerTask(createDescriptor({
        taskId: 'fresh-high-work',
        label: 'videoEnhancement:initCore',
        tabId: 2,
        pageInstanceId: 'high-page',
        phase: 'high',
        priority: 8,
        createdAt: startedAt + 1,
        dedupeKey: 'fresh-high-work',
      }));

      expect(center.requestLease('fresh-high-work')).toEqual({ granted: true });
      center.pauseTask('fresh-high-work', 'test-release');
      center.resumeTask('fresh-high-work');
      vi.setSystemTime(startedAt + 15_000);

      expect(center.requestLease('aged-load-data')).toEqual({ granted: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never lets an aged deferred task outrank critical work', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, true);
      center.updateVisibility(2, true);
      center.registerTask(createDescriptor({
        taskId: 'aged-deferred-work',
        label: 'videoEnhancement:loadData',
        tabId: 1,
        pageInstanceId: 'deferred-page',
        phase: 'deferred',
        priority: 5,
        createdAt: startedAt,
        dedupeKey: 'aged-deferred-work',
      }));
      center.registerTask(createDescriptor({
        taskId: 'critical-work',
        label: 'videoEnhancement:critical-stage',
        tabId: 2,
        pageInstanceId: 'critical-page',
        phase: 'critical',
        priority: 5,
        createdAt: startedAt + 1,
        dedupeKey: 'critical-work',
      }));

      expect(center.requestLease('critical-work')).toEqual({ granted: true });
      center.pauseTask('critical-work', 'test-release');
      center.resumeTask('critical-work');
      vi.setSystemTime(startedAt + 15_000);

      expect(center.requestLease('aged-deferred-work')).toEqual({
        granted: false,
        waitReason: 'higher-priority-wait',
      });
      expect(center.requestLease('critical-work')).toEqual({ granted: true });
      expect(center.queryState().tasks.find((task: any) => task.taskId === 'aged-deferred-work')).toMatchObject({
        status: 'queued',
        waitReason: 'higher-priority-wait',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let an aged idle task outrank a waiting high task in the same bucket', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, true);
      center.updateVisibility(2, true);
      center.registerTask(createDescriptor({
        taskId: 'aged-idle-title',
        label: 'videoEnhancement:runTitle',
        tabId: 1,
        pageInstanceId: 'idle-page',
        phase: 'idle',
        priority: 5,
        createdAt: startedAt,
        dedupeKey: 'aged-idle-title',
      }));
      center.registerTask(createDescriptor({
        taskId: 'waiting-high-core',
        label: 'videoEnhancement:initCore',
        tabId: 2,
        pageInstanceId: 'high-page',
        phase: 'high',
        priority: 8,
        createdAt: startedAt + 1,
        dedupeKey: 'waiting-high-core',
      }));

      expect(center.requestLease('aged-idle-title')).toEqual({ granted: true });
      center.pauseTask('aged-idle-title', 'test-release');
      center.resumeTask('aged-idle-title');

      vi.setSystemTime(startedAt + 20_000);

      expect(center.requestLease('waiting-high-core')).toEqual({ granted: true });
      expect(center.queryState().tasks.find((task: any) => task.taskId === 'aged-idle-title')).toMatchObject({
        status: 'queued',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let an aged idle task outrank a waiting deferred task in the same bucket', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, true);
      center.updateVisibility(2, true);
      center.registerTask(createDescriptor({
        taskId: 'aged-idle-cover',
        label: 'videoEnhancement:runCover',
        tabId: 1,
        pageInstanceId: 'idle-page',
        phase: 'idle',
        priority: 5,
        createdAt: startedAt,
        dedupeKey: 'aged-idle-cover',
      }));
      center.registerTask(createDescriptor({
        taskId: 'waiting-deferred-load',
        label: 'videoEnhancement:loadData',
        tabId: 2,
        pageInstanceId: 'deferred-page',
        phase: 'deferred',
        priority: 5,
        createdAt: startedAt + 1,
        dedupeKey: 'waiting-deferred-load',
      }));

      expect(center.requestLease('aged-idle-cover')).toEqual({ granted: true });
      center.pauseTask('aged-idle-cover', 'test-release');
      center.resumeTask('aged-idle-cover');

      vi.setSystemTime(startedAt + 20_000);

      expect(center.requestLease('waiting-deferred-load')).toEqual({ granted: true });
      expect(center.queryState().tasks.find((task: any) => task.taskId === 'aged-idle-cover')).toMatchObject({
        status: 'queued',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cancel a hidden queued task that is still waiting for foreground visibility', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, false);
      center.registerTask(createDescriptor({
        taskId: 'hidden-pending-90s',
        label: 'videoEnhancement:runTitle',
        visibilityPolicy: 'foreground_only',
      }));

      const lease = center.requestLease('hidden-pending-90s');
      expect(lease.granted).toBe(false);
      expect(lease.waitReason).toBe('tab-hidden');

      vi.setSystemTime(startedAt + 90_000);
      const task = center.queryState().tasks.find((item: any) => item.taskId === 'hidden-pending-90s');

      expect(task?.status).toBe('queued');
      expect(task?.waitReason).toBe('tab-hidden');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not apply the hidden running timeout to background_allowed tasks', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.updateVisibility(1, false);
      center.registerTask(createDescriptor({
        taskId: 'hidden-background-running',
        label: 'videoEnhancement:runTitle',
        visibilityPolicy: 'background_allowed',
      }));

      expect(center.requestLease('hidden-background-running').granted).toBe(true);
      center.heartbeatTask('hidden-background-running');

      vi.setSystemTime(startedAt + 46_000);
      const task = center.queryState().tasks.find((item: any) => item.taskId === 'hidden-background-running');

      expect(task?.status).toBe('running');
      expect(task?.waitReason).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requeues retryable failures and can complete on a later lease', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, true);
    center.registerTask(createDescriptor({
      taskId: 'retry-then-success',
      label: 'videoEnhancement:runTitle',
      retryLimit: 2,
    }));

    expect(center.requestLease('retry-then-success').granted).toBe(true);
    const firstFail = center.failTask('retry-then-success', 'network-1');
    expect(firstFail).toMatchObject({
      ok: true,
      retryable: true,
      retryCount: 1,
      retryLimit: 2,
      status: 'queued',
      waitReason: 'retryable-error',
    });

    expect(center.requestLease('retry-then-success').granted).toBe(true);
    const secondFail = center.failTask('retry-then-success', 'network-2');
    expect(secondFail).toMatchObject({
      retryable: true,
      retryCount: 2,
      retryLimit: 2,
      status: 'queued',
      waitReason: 'retryable-error',
    });

    expect(center.requestLease('retry-then-success').granted).toBe(true);
    center.completeTask('retry-then-success');

    const task = center.queryState().tasks.find((item: any) => item.taskId === 'retry-then-success');
    expect(task?.status).toBe('done');
    expect(task?.retryCount).toBe(2);
  });

  it('marks failed tasks as terminal error after retryLimit is exhausted', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, true);
    center.registerTask(createDescriptor({
      taskId: 'retry-exhausted',
      label: 'videoEnhancement:runTitle',
      retryLimit: 2,
    }));

    expect(center.requestLease('retry-exhausted').granted).toBe(true);
    expect(center.failTask('retry-exhausted', 'network-1').retryable).toBe(true);
    expect(center.requestLease('retry-exhausted').granted).toBe(true);
    expect(center.failTask('retry-exhausted', 'network-2').retryable).toBe(true);
    expect(center.requestLease('retry-exhausted').granted).toBe(true);

    const exhausted = center.failTask('retry-exhausted', 'network-3');
    expect(exhausted).toMatchObject({
      ok: true,
      retryable: false,
      retryCount: 3,
      retryLimit: 2,
      status: 'error',
      waitReason: 'retry-limit-exhausted',
    });

    const task = center.queryState().tasks.find((item: any) => item.taskId === 'retry-exhausted');
    expect(task?.status).toBe('error');
    expect(task?.waitReason).toBe('retry-limit-exhausted');
    expect(task?.detail).toBe('network-3');
  });

  it('orphan-cleans a queued retry after its owner tab is no longer known', () => {
    const center = new GlobalTaskCenter();
    const startedAt = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(startedAt);

    try {
      center.registerTask(createDescriptor({
        taskId: 'retry-pending-90s',
        label: 'videoEnhancement:runTitle',
        retryLimit: 2,
      }));
      const fail = center.failTask('retry-pending-90s', 'temporary-api-error');
      expect(fail.retryable).toBe(true);

      vi.setSystemTime(startedAt + 90_000);
      const task = center.queryState().tasks.find((item: any) => item.taskId === 'retry-pending-90s');

      expect(task?.status).toBe('canceled');
      expect(task?.waitReason).toBe('page-instance-orphaned');
      expect(task?.retryCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels restored queued tasks whose tabs no longer exist', async () => {
    const previousChrome = (globalThis as any).chrome;
    const descriptor = createDescriptor({
      taskId: 'restored-closed-tab-task',
      label: 'videoEnhancement:runTitle',
      tabId: 9876,
      pageInstanceId: 'restored-closed-page',
    });
    (globalThis as any).chrome = {
      ...previousChrome,
      tabs: {
        query: async () => [{ id: 1 }],
      },
      storage: {
        local: {
          get: (_keys: any, callback?: (result: any) => void) => {
            const snapshot = {
              'taskCenter:snapshot': {
                tasks: [{
                  descriptor,
                  runtime: { status: 'queued', retryCount: 0, pauseCount: 0, resumeCount: 0 },
                }],
                completedLabels: [],
              },
            };
            if (typeof callback === 'function') callback(snapshot);
            return Promise.resolve(snapshot);
          },
          set: async () => undefined,
          remove: async () => undefined,
        },
      },
    };

    try {
      const center = new GlobalTaskCenter();
      await center.restoreFromStorage();

      const task = center.queryState().tasks.find((item: any) => item.taskId === descriptor.taskId);
      expect(task).toMatchObject({
        status: 'canceled',
        waitReason: 'page-closed-by-user',
      });
    } finally {
      (globalThis as any).chrome = previousChrome;
    }
  });

  it('dependency retries do not leak deferred concurrency slots', async () => {
    const sentMessages: Array<{ type: string; payload?: any }> = [];

    const previousChrome = (globalThis as any).chrome;

    vi.useFakeTimers();
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: async (message: { type: string; payload?: any }) => {
          sentMessages.push(message);
          if (message.type === 'task-center:register') {
            return { taskId: message.payload.taskId, tabId: 1 };
          }
          if (message.type === 'task-center:request-lease') {
            return { granted: true };
          }
          return { ok: true };
        },
        onMessage: { addListener: () => undefined },
      },
      storage: {
        local: {
          get: (_keys: any, callback?: (result: any) => void) => {
            if (typeof callback === 'function') callback({});
            return Promise.resolve({});
          },
          set: async () => undefined,
          remove: async () => undefined,
        },
      },
    };

    try {
      const mod = await orchestratorModulePromise;
      const orchestrator: any = mod.initOrchestrator;

      orchestrator['completedTasks'].clear();
      orchestrator['retryTimers'].clearAll();
      orchestrator['runningDeferred'] = 0;

      orchestrator['scheduleTask']('deferred', {
        task: async () => undefined,
        options: { label: 'dep-task', dependsOn: ['ready-dep'] },
      });

      await vi.runAllTicks();
      await vi.advanceTimersByTimeAsync(250);
      expect(orchestrator['runningDeferred']).toBe(0);
      expect(sentMessages.some((message) => message.type === 'task-center:request-lease')).toBe(false);

      orchestrator['completedTasks'].add('ready-dep');
      await vi.advanceTimersByTimeAsync(250);
      await vi.runAllTicks();

      expect(orchestrator['runningDeferred']).toBe(0);
      expect(sentMessages.some((message) => message.type === 'task-center:request-lease')).toBe(true);
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome = previousChrome;
    }
  }, 20_000);

  it.each([
    ['deferred', 'runningDeferred', 'maxConcurrentDeferred', 500],
    ['idle', 'runningIdle', 'maxConcurrentIdle', 800],
  ] as const)('retries a %s task after the local concurrency gate opens', async (phase, runningKey, limitKey, retryDelayMs) => {
    const sentMessages: Array<{ type: string; payload?: any }> = [];
    const previousChrome = (globalThis as any).chrome;

    vi.useFakeTimers();
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: async (message: { type: string; payload?: any }) => {
          sentMessages.push(message);
          if (message.type === 'task-center:register') {
            return { taskId: message.payload.taskId, tabId: 1 };
          }
          if (message.type === 'task-center:request-lease') {
            return { granted: true };
          }
          return { ok: true };
        },
        onMessage: { addListener: () => undefined },
      },
      storage: {
        local: {
          get: (_keys: any, callback?: (result: any) => void) => {
            if (typeof callback === 'function') callback({});
            return Promise.resolve({});
          },
          set: async () => undefined,
          remove: async () => undefined,
        },
      },
    };

    try {
      const mod = await orchestratorModulePromise;
      const orchestrator: any = mod.initOrchestrator;
      orchestrator['retryTimers'].clearAll();
      orchestrator[runningKey] = orchestrator[limitKey];
      (globalThis as any).window.setTimeout = setTimeout;
      (globalThis as any).window.clearTimeout = clearTimeout;

      const scheduledTask = {
        task: async () => undefined,
        options: { label: `${phase}-retry-after-local-capacity`, idle: false },
      };
      orchestrator['scheduleTask'](phase, scheduledTask);

      expect(sentMessages.some((message) => message.type === 'task-center:request-lease')).toBe(false);

      orchestrator[runningKey] = 0;
      await vi.advanceTimersByTimeAsync(retryDelayMs);
      await vi.runAllTicks();

      expect(sentMessages.some((message) => message.type === 'task-center:request-lease')).toBe(true);
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome = previousChrome;
    }
  }, 20_000);
});

describe('GlobalTaskCenter page-lifecycle (P0-1)', () => {
  it('handleMessage page-lifecycle cancels only matching pageInstance tasks', () => {
    const center = new GlobalTaskCenter();
    center.registerTask(createDescriptor({
      taskId: 'page-a-task',
      label: 'videoEnhancement:runTitle',
      pageInstanceId: 'page-a',
      dedupeKey: 'runTitle:page-a',
    }));
    center.registerTask(createDescriptor({
      taskId: 'page-b-task',
      label: 'videoEnhancement:runTitle',
      pageInstanceId: 'page-b',
      dedupeKey: 'runTitle:page-b',
    }));

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'page-a', reason: 'page-refresh-replaced' },
    });

    expect(response).toEqual({ ok: true, canceled: 1 });
    const state = center.queryState();
    const pageA = state.tasks.find((task: any) => task.taskId === 'page-a-task');
    const pageB = state.tasks.find((task: any) => task.taskId === 'page-b-task');
    expect(pageA?.status).toBe('canceled');
    expect(pageA?.waitReason).toBe('page-refresh-replaced');
    expect(pageB?.status).toBe('registered');
  });

  it('cancels all non-terminal tasks under the same pageInstance', () => {
    const center = new GlobalTaskCenter();
    center.registerTask(createDescriptor({
      taskId: 'a1',
      label: 'videoEnhancement:runTitle',
      pageInstanceId: 'page-a',
      dedupeKey: 'a1',
    }));
    center.registerTask(createDescriptor({
      taskId: 'a2',
      label: 'videoEnhancement:runCover',
      pageInstanceId: 'page-a',
      dedupeKey: 'a2',
    }));
    center.registerTask(createDescriptor({
      taskId: 'a3-done',
      label: 'videoEnhancement:finish',
      pageInstanceId: 'page-a',
      dedupeKey: 'a3',
    }));
    center.completeTask('a3-done');

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'page-a', reason: 'page-refresh-replaced' },
    });

    expect(response).toEqual({ ok: true, canceled: 2 });
    const state = center.queryState();
    expect(state.tasks.find((t: any) => t.taskId === 'a1')?.status).toBe('canceled');
    expect(state.tasks.find((t: any) => t.taskId === 'a2')?.status).toBe('canceled');
    expect(state.tasks.find((t: any) => t.taskId === 'a3-done')?.status).toBe('done');
  });

  it('does not cancel shared dedupe-by-action tasks owned by other page instances', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:xyz';

    center.registerTask(createDescriptor({
      taskId: 'push-owner',
      label: 'drive115:push',
      pageInstanceId: 'page-owner',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
      executionClass: 'on-demand',
    }));
    center.updateVisibility(1, true);
    center.requestLease('push-owner');

    center.registerTask(createDescriptor({
      taskId: 'local-task',
      label: 'videoEnhancement:runTitle',
      pageInstanceId: 'page-other',
      dedupeKey: 'runTitle:page-other',
    }));

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'page-other', reason: 'page-refresh-replaced' },
    });

    expect(response).toEqual({ ok: true, canceled: 1 });
    const state = center.queryState();
    expect(state.tasks.find((t: any) => t.taskId === 'local-task')?.status).toBe('canceled');
    expect(['registered', 'queued', 'leased', 'running']).toContain(
      state.tasks.find((t: any) => t.taskId === 'push-owner')?.status,
    );
  });

  it('cancels shared tasks when the owning pageInstance itself is closed', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:owner-close';

    center.registerTask(createDescriptor({
      taskId: 'push-owner',
      label: 'drive115:push',
      pageInstanceId: 'page-owner',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));
    center.updateVisibility(1, true);
    center.requestLease('push-owner');

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'page-owner', reason: 'page-refresh-replaced' },
    });

    expect(response).toEqual({ ok: true, canceled: 1 });
    expect(center.queryState().tasks.find((t: any) => t.taskId === 'push-owner')?.status).toBe('canceled');
  });

  it('cancel-page-instance is an alias of page-lifecycle', () => {
    const center = new GlobalTaskCenter();
    center.registerTask(createDescriptor({
      taskId: 'alias-task',
      label: 'listEnhancement:init',
      pageInstanceId: 'page-x',
      dedupeKey: 'list:page-x',
    }));

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.CANCEL_PAGE_INSTANCE,
      payload: { pageInstanceId: 'page-x', reason: 'page-closed-by-user' },
    });

    expect(response).toEqual({ ok: true, canceled: 1 });
    expect(center.queryState().tasks.find((t: any) => t.taskId === 'alias-task')?.waitReason).toBe('page-closed-by-user');
  });

  it('rejects page-lifecycle without pageInstanceId', () => {
    const center = new GlobalTaskCenter();
    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { reason: 'page-refresh-replaced' },
    });
    expect(response).toEqual({ ok: false, error: 'missing-page-instance-id' });
  });

  it('is a no-op when pageInstance has no active tasks', () => {
    const center = new GlobalTaskCenter();
    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'ghost', reason: 'page-refresh-replaced' },
    });
    expect(response).toEqual({ ok: true, canceled: 0 });
  });

  it('leaves already terminal tasks untouched', () => {
    const center = new GlobalTaskCenter();
    center.registerTask(createDescriptor({
      taskId: 'done-task',
      label: 'videoEnhancement:runTitle',
      pageInstanceId: 'page-term',
      dedupeKey: 'done-key',
    }));
    center.completeTask('done-task');
    center.registerTask(createDescriptor({
      taskId: 'error-task',
      label: 'videoEnhancement:runCover',
      pageInstanceId: 'page-term',
      dedupeKey: 'error-key',
      retryLimit: 0,
    }));
    center.failTask('error-task', 'boom');
    center.registerTask(createDescriptor({
      taskId: 'canceled-task',
      label: 'videoEnhancement:runFC2Breaker',
      pageInstanceId: 'page-term',
      dedupeKey: 'canceled-key',
    }));
    center.cancelTask('canceled-task', 'manual');

    const response = handle(center, {
      type: TASK_CENTER_MESSAGE.PAGE_LIFECYCLE,
      payload: { pageInstanceId: 'page-term', reason: 'page-refresh-replaced' },
    });

    expect(response).toEqual({ ok: true, canceled: 0 });
    const state = center.queryState();
    expect(state.tasks.find((t: any) => t.taskId === 'done-task')?.status).toBe('done');
    expect(state.tasks.find((t: any) => t.taskId === 'error-task')?.status).toBe('error');
    expect(state.tasks.find((t: any) => t.taskId === 'canceled-task')?.status).toBe('canceled');
  });
});

describe('GlobalTaskCenter shareScope / dedupe (P0-3/4/5)', () => {
  it('reuses terminal done for dedupe-by-action and force key creates a new execution', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:xyz';

    const first = center.registerTask(createDescriptor({
      taskId: 'push-1',
      label: 'drive115:push',
      pageInstanceId: 'page-1',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
      executionClass: 'on-demand',
    }));
    expect(first.reused).toBe(false);
    center.completeTask('push-1');

    const second = center.registerTask(createDescriptor({
      taskId: 'push-2',
      label: 'drive115:push',
      pageInstanceId: 'page-2',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
      executionClass: 'on-demand',
    }));
    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('push-1');
    expect(second.status).toBe('done');

    const force = center.registerTask(createDescriptor({
      taskId: 'push-3',
      label: 'drive115:push',
      pageInstanceId: 'page-2',
      dedupeKey: `${sharedKey}:force:1`,
      shareScope: 'dedupe-by-action',
      executionClass: 'on-demand',
    }));
    expect(force.reused).toBe(false);
    expect(force.taskId).toBe('push-3');

    const state = center.queryState();
    expect(state.tasks.find((task: any) => task.taskId === 'push-1')?.executionClass).toBe('on-demand');
    expect(state.tasks.find((task: any) => task.taskId === 'push-1')?.shareScope).toBe('dedupe-by-action');
  });

  it('reuses terminal error for dedupe-by-action without re-registering', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:err';

    center.registerTask(createDescriptor({
      taskId: 'push-err-1',
      label: 'drive115:push',
      pageInstanceId: 'page-1',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
      retryLimit: 0,
    }));
    center.failTask('push-err-1', 'api-failed');

    const second = center.registerTask(createDescriptor({
      taskId: 'push-err-2',
      label: 'drive115:push',
      pageInstanceId: 'page-2',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));

    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('push-err-1');
    expect(second.status).toBe('error');
  });

  it('reuses in-flight dedupe-by-action tasks across pages', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:run';

    center.registerTask(createDescriptor({
      taskId: 'push-run-1',
      label: 'drive115:push',
      pageInstanceId: 'page-1',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));
    center.updateVisibility(1, true);
    const lease = center.requestLease('push-run-1');
    expect(lease.granted).toBe(true);

    const second = center.registerTask(createDescriptor({
      taskId: 'push-run-2',
      label: 'drive115:push',
      pageInstanceId: 'page-2',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));

    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('push-run-1');
    expect(['leased', 'running', 'queued', 'registered']).toContain(second.status);
  });

  it('allows re-register after canceled even for dedupe-by-action', () => {
    const center = new GlobalTaskCenter();
    const sharedKey = 'drive115:push:ABC-123:magnet:cancel';

    center.registerTask(createDescriptor({
      taskId: 'push-c1',
      label: 'drive115:push',
      pageInstanceId: 'page-1',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));
    center.cancelTask('push-c1', 'page-refresh-replaced');

    const next = center.registerTask(createDescriptor({
      taskId: 'push-c2',
      label: 'drive115:push',
      pageInstanceId: 'page-2',
      dedupeKey: sharedKey,
      shareScope: 'dedupe-by-action',
    }));

    expect(next.reused).toBe(false);
    expect(next.taskId).toBe('push-c2');
    expect(next.status).toBe('registered');
  });

  it('does not merge different magnets under the same video', () => {
    const center = new GlobalTaskCenter();
    const first = center.registerTask(createDescriptor({
      taskId: 'push-m1',
      label: 'drive115:push',
      dedupeKey: 'drive115:push:ABC:magnet-a',
      shareScope: 'dedupe-by-action',
    }));
    const second = center.registerTask(createDescriptor({
      taskId: 'push-m2',
      label: 'drive115:push',
      dedupeKey: 'drive115:push:ABC:magnet-b',
      shareScope: 'dedupe-by-action',
    }));
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(false);
    expect(second.taskId).toBe('push-m2');
  });

  it('keeps default terminal dedupe behavior when shareScope is absent (done/error/canceled)', () => {
    const center = new GlobalTaskCenter();
    const key = 'videoEnhancement:runTitle:page-1';

    center.registerTask(createDescriptor({
      taskId: 'title-1',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
    }));
    center.completeTask('title-1');
    const afterDone = center.registerTask(createDescriptor({
      taskId: 'title-2',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
      retryLimit: 0,
    }));
    expect(afterDone.reused).toBe(false);
    expect(afterDone.taskId).toBe('title-2');

    center.failTask('title-2', 'boom');
    const afterError = center.registerTask(createDescriptor({
      taskId: 'title-3',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
    }));
    expect(afterError.reused).toBe(false);
    expect(afterError.taskId).toBe('title-3');

    center.cancelTask('title-3', 'manual');
    const afterCancel = center.registerTask(createDescriptor({
      taskId: 'title-4',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
    }));
    expect(afterCancel.reused).toBe(false);
    expect(afterCancel.taskId).toBe('title-4');
  });

  it('still reuses in-flight non-shareScope tasks with same dedupeKey', () => {
    const center = new GlobalTaskCenter();
    const key = 'videoEnhancement:runTitle:page-1';
    center.registerTask(createDescriptor({
      taskId: 'title-live-1',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
    }));
    const second = center.registerTask(createDescriptor({
      taskId: 'title-live-2',
      label: 'videoEnhancement:runTitle',
      dedupeKey: key,
    }));
    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('title-live-1');
  });

  it('reuses exact same taskId without creating a second record', () => {
    const center = new GlobalTaskCenter();
    const first = center.registerTask(createDescriptor({
      taskId: 'same-id',
      label: 'videoEnhancement:runTitle',
      dedupeKey: 'same-id-key',
    }));
    const second = center.registerTask(createDescriptor({
      taskId: 'same-id',
      label: 'videoEnhancement:runTitle',
      dedupeKey: 'same-id-key',
    }));
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('same-id');
    expect(center.queryState().tasks.filter((t: any) => t.taskId === 'same-id')).toHaveLength(1);
  });

  it('queryState exposes optional executionClass and shareScope only when set', () => {
    const center = new GlobalTaskCenter();
    center.registerTask(createDescriptor({
      taskId: 'meta-1',
      label: 'privacy:init',
      dedupeKey: 'privacy:page-1',
      executionClass: 'system-only',
      shareScope: 'per-page',
    }));
    center.registerTask(createDescriptor({
      taskId: 'meta-2',
      label: 'videoEnhancement:runTitle',
      dedupeKey: 'title:page-1',
    }));

    const state = center.queryState();
    const withMeta = state.tasks.find((t: any) => t.taskId === 'meta-1');
    const withoutMeta = state.tasks.find((t: any) => t.taskId === 'meta-2');
    expect(withMeta?.executionClass).toBe('system-only');
    expect(withMeta?.shareScope).toBe('per-page');
    expect(withoutMeta?.executionClass).toBeUndefined();
    expect(withoutMeta?.shareScope).toBeUndefined();
  });

  it('falls back to label:pageUrl dedupeKey when omitted', () => {
    const center = new GlobalTaskCenter();
    const first = center.registerTask(createDescriptor({
      taskId: 'fallback-1',
      label: 'videoEnhancement:runTitle',
      pageUrl: '/v/same',
    }));
    const second = center.registerTask(createDescriptor({
      taskId: 'fallback-2',
      label: 'videoEnhancement:runTitle',
      pageUrl: '/v/same',
    }));
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.taskId).toBe('fallback-1');
  });
});


describe('GlobalTaskCenter multi pageInstance pressure (P2 R3)', () => {
  // batch-3：按名门控，仅计数用例付钩子排空成本（定责见 drainRealClockOrphanWrites 注释）。
  // 注意这是**名字耦合**：该用例改名后此处会静默不排空、负载下重新出红 —— 改名字必须同步改这行。
  beforeEach(async (ctx) => {
    if (!ctx.task.name.startsWith('batches task snapshot writes')) return;
    await drainRealClockOrphanWrites(8000);
  });

  it('serializes source-page-heavy work across independent page instances', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, true);
    center.updateVisibility(2, true);

    center.registerTask(createDescriptor({
      taskId: 'source-heavy-status',
      label: 'videoStatus:initialSync',
      tabId: 1,
      pageInstanceId: 'source-heavy-page-1',
      phase: 'critical',
      priority: 12,
      dedupeKey: 'source-heavy:status',
    }));
    center.registerTask(createDescriptor({
      taskId: 'source-heavy-actors',
      label: 'actorMarks:page',
      tabId: 2,
      pageInstanceId: 'source-heavy-page-2',
      phase: 'idle',
      visibilityPolicy: 'foreground_first',
      dedupeKey: 'source-heavy:actors',
    }));
    center.registerTask(createDescriptor({
      taskId: 'source-light-refresh',
      label: 'videoStatus:fullRefresh',
      tabId: 3,
      pageInstanceId: 'source-heavy-page-3',
      phase: 'deferred',
      dedupeKey: 'source-heavy:refresh',
    }));

    expect(center.requestLease('source-heavy-status')).toEqual({ granted: true });
    expect(center.requestLease('source-light-refresh')).toEqual({
      granted: false,
      waitReason: 'source-page-heavy-budget',
    });
    expect(center.requestLease('source-heavy-actors')).toEqual({
      granted: false,
      waitReason: 'source-page-heavy-budget',
    });

    center.completeTask('source-heavy-status');

    // S1-2 (cycle-9)：F2 收窄为同页 —— page-2 的 actors 无同页 queued sync，槽位释放后放行；
    // page-3 的 fullRefresh 按常规组预算排队（槽位被 actors 占用），actors 完成后获得租约。
    // （旧全局 F2 在此跨页挡死 actors，是 16 detail tab 场景 76% 组槽空转饿死环的一环）
    expect(center.requestLease('source-heavy-actors')).toEqual({ granted: true });
    expect(center.requestLease('source-light-refresh')).toEqual({
      granted: false,
      waitReason: 'source-page-heavy-budget',
    });
    center.completeTask('source-heavy-actors');
    expect(center.requestLease('source-light-refresh')).toEqual({ granted: true });
  });

  it('caps visible leases across independent buckets', () => {
    const center = new GlobalTaskCenter();
    const labels = [
      'videoStatus:query',
      'videoEnhancement:runTitle',
      'actorMarks:load',
      'actorRemarks:load',
      'drive115:sync',
      'insights:generate',
      'videoFavoriteRating:load',
    ];

    labels.forEach((label, index) => {
      const tabId = index + 1;
      center.updateVisibility(tabId, true);
      center.registerTask(createDescriptor({
        taskId: `visible-${index}`,
        label,
        tabId,
        pageInstanceId: `visible-page-${index}`,
        phase: 'high',
        dedupeKey: `visible:${index}`,
      }));
    });

    const granted = labels.filter((_, index) => center.requestLease(`visible-${index}`).granted);

    expect(granted).toHaveLength(6);
  });

  it('caps visible leases from one page instance across independent buckets', () => {
    const center = new GlobalTaskCenter();
    const labels = [
      'videoStatus:query',
      'videoEnhancement:runTitle',
      'actorMarks:load',
      'actorRemarks:load',
      'insights:generate',
    ];
    center.updateVisibility(1, true);

    labels.forEach((label, index) => {
      center.registerTask(createDescriptor({
        taskId: `same-page-${index}`,
        label,
        dedupeKey: `same-page:${index}`,
      }));
    });

    const granted = labels.filter((_, index) => center.requestLease(`same-page-${index}`).granted);

    expect(granted).toHaveLength(4);
  });

  it('reserves one visible global lease for critical or high phase work', () => {
    const center = new GlobalTaskCenter();
    const idleLabels = [
      'videoStatus:query',
      'videoEnhancement:runTitle',
      'actorMarks:load',
      'actorRemarks:load',
      'drive115:sync',
      'insights:generate',
    ];

    idleLabels.forEach((label, index) => {
      const tabId = index + 1;
      center.updateVisibility(tabId, true);
      center.registerTask(createDescriptor({
        taskId: `idle-${index}`,
        label,
        tabId,
        pageInstanceId: `idle-page-${index}`,
        phase: 'idle',
        dedupeKey: `idle:${index}`,
      }));
    });
    center.updateVisibility(99, true);
    center.registerTask(createDescriptor({
      taskId: 'critical-later',
      label: 'contentFilter:critical',
      tabId: 99,
      pageInstanceId: 'critical-page',
      phase: 'critical',
      dedupeKey: 'critical:later',
    }));

    const idleGranted = idleLabels.filter((_, index) => center.requestLease(`idle-${index}`).granted);

    expect(idleGranted).toHaveLength(5);
    expect(center.requestLease('critical-later')).toEqual({ granted: true });
  });

  it('caps background leases globally and per page instance', () => {
    const center = new GlobalTaskCenter();
    const labels = [
      'videoStatus:query',
      'videoEnhancement:runTitle',
      'actorMarks:load',
      'actorRemarks:load',
    ];

    labels.forEach((label, index) => {
      center.updateVisibility(index < 2 ? 1 : index + 1, false);
      center.registerTask(createDescriptor({
        taskId: `background-${index}`,
        label,
        tabId: index < 2 ? 1 : index + 1,
        pageInstanceId: index < 2 ? 'background-page-one' : `background-page-${index}`,
        dedupeKey: `background:${index}`,
      }));
    });

    const granted = labels.filter((_, index) => center.requestLease(`background-${index}`).granted);

    expect(granted).toHaveLength(2);
    expect(center.queryState().tasks.find((task: any) => task.taskId === 'background-1')?.waitReason)
      .toBe('background-page-budget');
  });

  it('reserves one hidden global lease for critical or high phase work', () => {
    const center = new GlobalTaskCenter();
    const idleLabels = [
      'videoEnhancement:runTitle',
      'actorRemarks:load',
      'insights:generate',
    ];

    idleLabels.forEach((label, index) => {
      const tabId = index + 1;
      center.updateVisibility(tabId, false);
      center.registerTask(createDescriptor({
        taskId: `hidden-idle-${index}`,
        label,
        tabId,
        pageInstanceId: `hidden-idle-page-${index}`,
        phase: 'idle',
        dedupeKey: `hidden-idle:${index}`,
      }));
    });
    center.updateVisibility(99, false);
    center.registerTask(createDescriptor({
      taskId: 'hidden-high',
      label: 'videoEnhancement:initCore',
      tabId: 99,
      pageInstanceId: 'hidden-high-page',
      phase: 'high',
      priority: 8,
      dedupeKey: 'hidden-high',
    }));

    const idleGranted = idleLabels.filter((_, index) => center.requestLease(`hidden-idle-${index}`).granted);

    expect(idleGranted).toHaveLength(2);
    expect(center.requestLease('hidden-high')).toEqual({ granted: true });
  });

  it('prewarms smart hidden pages with at most two concurrent tasks across fifteen tabs', () => {
    const center = new GlobalTaskCenter();

    for (let index = 0; index < 15; index += 1) {
      const tabId = index + 1;
      center.updateVisibility(tabId, false);
      center.registerTask(createDescriptor({
        taskId: `smart-prewarm-${index}`,
        label: 'videoEnhancement:runTitle',
        tabId,
        pageInstanceId: `smart-prewarm-page-${index}`,
        cost: 'heavy',
        visibilityPolicy: 'background_throttled',
        dedupeKey: `smart-prewarm:${index}`,
      }));
    }

    const granted = Array.from({ length: 15 }, (_, index) => (
      center.requestLease(`smart-prewarm-${index}`).granted
    ));

    expect(granted.filter(Boolean)).toHaveLength(2);
    expect(center.queryState().tasks.filter((task: any) => task.status === 'leased')).toHaveLength(2);
    expect(center.queryState().tasks.find((task: any) => task.taskId === 'smart-prewarm-2')?.waitReason)
      .toBe('smart-background-global-budget');
  });

  it('keeps the smart prewarm budget during the initial visibility-report race', () => {
    const center = new GlobalTaskCenter();

    for (let index = 0; index < 15; index += 1) {
      const tabId = index + 1;
      center.updateVisibility(tabId, true);
      center.registerTask(createDescriptor({
        taskId: `smart-visible-startup-${index}`,
        label: 'videoEnhancement:runTitle',
        tabId,
        pageInstanceId: `smart-visible-startup-page-${index}`,
        cost: 'heavy',
        visibilityPolicy: 'background_throttled',
        dedupeKey: `smart-visible-startup:${index}`,
      }));
    }

    const granted = Array.from({ length: 15 }, (_, index) => (
      center.requestLease(`smart-visible-startup-${index}`).granted
    ));

    expect(granted.filter(Boolean)).toHaveLength(2);
    expect(center.queryState().tasks.find((task: any) => task.taskId === 'smart-visible-startup-2')?.waitReason)
      .toBe('smart-background-global-budget');
  });

  it('limits smart background prewarming to one task per hidden page without reducing immediate background work', () => {
    const center = new GlobalTaskCenter();
    center.updateVisibility(1, false);
    center.updateVisibility(2, false);
    center.updateVisibility(3, false);

    center.registerTask(createDescriptor({
      taskId: 'smart-prewarm-page-one-first',
      label: 'videoEnhancement:runTitle',
      tabId: 1,
      pageInstanceId: 'smart-prewarm-page-one',
      cost: 'heavy',
      visibilityPolicy: 'background_throttled',
      dedupeKey: 'smart-prewarm-page-one:first',
    }));
    center.registerTask(createDescriptor({
      taskId: 'smart-prewarm-page-two',
      label: 'videoEnhancement:runFC2Breaker',
      tabId: 2,
      pageInstanceId: 'smart-prewarm-page-two',
      cost: 'heavy',
      phase: 'high',
      priority: 8,
      visibilityPolicy: 'background_throttled',
      dedupeKey: 'smart-prewarm-page-two',
    }));

    expect(center.requestLease('smart-prewarm-page-two')).toEqual({ granted: true });
    expect(center.requestLease('smart-prewarm-page-one-first')).toEqual({ granted: true });
    center.registerTask(createDescriptor({
      taskId: 'smart-prewarm-page-one-second',
      label: 'videoEnhancement:runFC2Breaker',
      tabId: 1,
      pageInstanceId: 'smart-prewarm-page-one',
      cost: 'heavy',
      visibilityPolicy: 'background_throttled',
      dedupeKey: 'smart-prewarm-page-one:second',
    }));
    expect(center.requestLease('smart-prewarm-page-one-second')).toEqual({
      granted: false,
      waitReason: 'smart-background-page-budget',
    });
    center.registerTask(createDescriptor({
      taskId: 'immediate-background-third',
      label: 'videoEnhancement:runMosaic',
      tabId: 3,
      pageInstanceId: 'immediate-background-page',
      cost: 'heavy',
      phase: 'high',
      priority: 8,
      visibilityPolicy: 'background_allowed',
      dedupeKey: 'immediate-background-third',
    }));
    expect(center.requestLease('immediate-background-third')).toEqual({ granted: true });
  });

  it('registers many pageInstances without exceeding translate bucket concurrency', () => {
    const center = new GlobalTaskCenter();
    const pageCount = 25;
    for (let i = 0; i < pageCount; i += 1) {
      center.registerTask(createDescriptor({
        taskId: `tr-${i}`,
        label: 'videoEnhancement:translateCurrentTitle:request',
        tabId: 100 + i,
        pageInstanceId: `page-${i}`,
        pageUrl: `/v/code-${i}`,
        dedupeKey: `translate:page-${i}`,
        phase: 'deferred',
        priority: 3,
      }));
      center.registerTask(createDescriptor({
        taskId: `list-${i}`,
        label: 'listEnhancement:init',
        tabId: 100 + i,
        pageInstanceId: `page-${i}`,
        pageUrl: `/lists/${i}`,
        dedupeKey: `list:page-${i}`,
        phase: 'high',
        priority: 8,
      }));
    }

    const state = center.queryState();
    expect(state.tasks.length).toBeGreaterThanOrEqual(pageCount * 2);

    // 申请 lease：translate 桶 limit=1，不应同时 grant 多个 translate request
    let translateGranted = 0;
    for (let i = 0; i < pageCount; i += 1) {
      const lease = center.requestLease(`tr-${i}`);
      if (lease?.granted) translateGranted += 1;
    }
    expect(translateGranted).toBeLessThanOrEqual(1);

    // 高优先级列表任务仍可在各自 bucket 下获得进展（不要求全部 grant，但不为零）
    let listGranted = 0;
    for (let i = 0; i < pageCount; i += 1) {
      const lease = center.requestLease(`list-${i}`);
      if (lease?.granted) listGranted += 1;
    }
    expect(listGranted).toBeGreaterThan(0);
  });

  it('mark/check completed labels support cross-page dependency signals', () => {
    const center = new GlobalTaskCenter();
    expect(center.isTaskLabelCompleted('videoEnhancement:loadData')).toBe(false);
    center.markTaskLabelCompleted('videoEnhancement:loadData');
    expect(center.isTaskLabelCompleted('videoEnhancement:loadData')).toBe(true);
  });

  it('batches task snapshot writes while completion state remains immediately available', async () => {
    // 真实时钟孤儿已在 describe 顶部 beforeEach 排空（batch-3 定责，见 drainRealClockOrphanWrites）。
    vi.useFakeTimers();
    const storageSet = vi.spyOn((globalThis as any).chrome.storage.local, 'set');
    const center = new GlobalTaskCenter();

    try {
      center.markTaskLabelCompleted('videoStatus:initialSync');
      center.markTaskLabelCompleted('videoEnhancement:initCore');
      center.markTaskLabelCompleted('videoEnhancement:loadData');

      expect(center.isTaskLabelCompleted('videoEnhancement:loadData')).toBe(true);
      expect(storageSet).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(500);

      expect(storageSet).toHaveBeenCalledTimes(1);
      expect(storageSet).toHaveBeenCalledWith(expect.objectContaining({
        'taskCenter:snapshot': expect.objectContaining({
          completedLabels: expect.arrayContaining([
            'videoStatus:initialSync',
            'videoEnhancement:initCore',
            'videoEnhancement:loadData',
          ]),
        }),
      }));
    } finally {
      storageSet.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('GlobalTaskCenter snapshot persistence (B5 双写合并/进度合并)', () => {
  // batch-3：本 describe 四个用例全部是 storage.set 计数断言（合并写/防抖窗/稳态预算），
  // 均暴露于真实时钟孤儿 flush → 钩子里无条件排空，不设门控（定责见 drainRealClockOrphanWrites）。
  beforeEach(() => drainRealClockOrphanWrites(8000));

  it('lease 授予把 snapshot 与 dedupeIndex 合并为单次 storage.set（150ms 合并窗后）', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const writes: Array<Record<string, unknown>> = [];
    (globalThis as any).chrome.storage.local.set = async (value: Record<string, unknown>) => {
      writes.push(value);
    };
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'b5-merge-write-task',
        label: 'videoStatus:fullRefresh',
        dedupeKey: 'b5-merge-write-key',
      }));

      expect(center.requestLease('b5-merge-write-task')).toEqual({ granted: true });
      expect(writes).toHaveLength(0); // S1-A (cycle-6): 合并窗内尚未落盘

      await vi.advanceTimersByTimeAsync(150);

      // 一次 grant 只允许产生一次 set，且必须同时携带两个 key
      expect(writes.length, '双写应合并为单次 storage.set').toBe(1);
      expect(Object.keys(writes[0])).toContain('taskCenter:snapshot');
      expect(Object.keys(writes[0])).toContain('taskCenter:dedupeIndex');
      expect(writes[0]['taskCenter:dedupeIndex']).toEqual({ 'b5-merge-write-key': 'b5-merge-write-task' });
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });

  it('高频进度更新合并为单次防抖快照写（500ms 窗）', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const writes: Array<Record<string, unknown>> = [];
    (globalThis as any).chrome.storage.local.set = async (value: Record<string, unknown>) => {
      writes.push(value);
    };
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'b5-progress-task',
        label: 'videoEnhancement:runTitle',
        dedupeKey: 'b5-progress-key',
      }));

      for (let i = 1; i <= 10; i += 1) {
        center.handleMessage(
          { type: TASK_CENTER_MESSAGE.PROGRESS, payload: { taskId: 'b5-progress-task', progressPct: i * 10 } },
          {} as chrome.runtime.MessageSender,
          () => undefined,
        );
      }
      // 防抖窗内不得产生任何写（旧行为：每条进度立即直写 → 10 次）
      expect(writes.length, '防抖窗内应为 0 写').toBe(0);

      vi.advanceTimersByTime(600);
      expect(writes.length, '防抖窗后应合并为 1 次写').toBe(1);
      const persisted = (writes[0]['taskCenter:snapshot'] as any)?.tasks?.find(
        (task: any) => task?.descriptor?.taskId === 'b5-progress-task',
      );
      expect(persisted?.runtime?.progressPct).toBe(100);
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });

  it('连续进度流下每 500ms 窗至多一次写（不逐条放大）', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const writes: Array<Record<string, unknown>> = [];
    (globalThis as any).chrome.storage.local.set = async (value: Record<string, unknown>) => {
      writes.push(value);
    };
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'b5-progress-burst-task',
        label: 'videoEnhancement:runTitle',
        dedupeKey: 'b5-progress-burst-key',
      }));

      // 模拟详情页 ~100ms 一条的密集进度流，持续 2.5s
      for (let i = 1; i <= 25; i += 1) {
        vi.advanceTimersByTime(100);
        center.handleMessage(
          { type: TASK_CENTER_MESSAGE.PROGRESS, payload: { taskId: 'b5-progress-burst-task', progressPct: i * 4 } },
          {} as chrome.runtime.MessageSender,
          () => undefined,
        );
      }
      // 500ms 窗合并：2.5s 内至多 5 次写（旧行为：25 次逐条直写）
      expect(writes.length).toBeLessThanOrEqual(5);
      expect(writes.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });

  it('稳态进度流写数预算：3s 进度活动至多 floor(3000/500)+1 次快照写（旧算法 = 逐条直写 35 次）', async () => {
    const previousSet = (globalThis as any).chrome.storage.local.set;
    const writes: Array<Record<string, unknown>> = [];
    (globalThis as any).chrome.storage.local.set = async (value: Record<string, unknown>) => {
      writes.push(value);
    };
    vi.useFakeTimers();

    try {
      const center = new GlobalTaskCenter();
      center.updateVisibility(1, true);
      center.registerTask(createDescriptor({
        taskId: 'b5-steady-budget-task',
        label: 'videoEnhancement:runTitle',
        dedupeKey: 'b5-steady-budget-key',
      }));

      // 阶段 1：t=0..960，30ms 间隔 33 条进度（模拟详情页增强主循环的高频进度）
      for (let i = 1; i <= 33; i += 1) {
        if (i > 1) vi.advanceTimersByTime(30);
        center.handleMessage(
          { type: TASK_CENTER_MESSAGE.PROGRESS, payload: { taskId: 'b5-steady-budget-task', progressPct: i } },
          {} as chrome.runtime.MessageSender,
          () => undefined,
        );
      }
      // 阶段 2：间隙后 t=1960、t=2960 两条低频进度（模拟换页/暂停后的尾段）
      vi.advanceTimersByTime(1000);
      center.handleMessage(
        { type: TASK_CENTER_MESSAGE.PROGRESS, payload: { taskId: 'b5-steady-budget-task', progressPct: 98 } },
        {} as chrome.runtime.MessageSender,
        () => undefined,
      );
      vi.advanceTimersByTime(1000);
      center.handleMessage(
        { type: TASK_CENTER_MESSAGE.PROGRESS, payload: { taskId: 'b5-steady-budget-task', progressPct: 100 } },
        {} as chrome.runtime.MessageSender,
        () => undefined,
      );
      // 让所有待决防抖窗落下
      vi.advanceTimersByTime(4000);

      // 预算律：进度活动跨度 t=0..2960（≈3s）→ 至多 floor(3000/500)+1 = 7 次写；
      // 旧算法 = 每条进度立即直写 = 35 次
      expect(writes.length, '稳态进度写数应满足 500ms 窗预算律（≤7）').toBeLessThanOrEqual(7);
      expect(writes.length, '至少合并落盘一次').toBeGreaterThan(0);
      // 最终进度必须落盘
      const last = writes[writes.length - 1];
      const persisted = (last['taskCenter:snapshot'] as any)?.tasks?.find(
        (task: any) => task?.descriptor?.taskId === 'b5-steady-budget-task',
      );
      expect(persisted?.runtime?.progressPct).toBe(100);
    } finally {
      vi.useRealTimers();
      (globalThis as any).chrome.storage.local.set = previousSet;
    }
  });
});
