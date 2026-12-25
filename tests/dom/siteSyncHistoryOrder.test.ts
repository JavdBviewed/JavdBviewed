/**
 * @file siteSyncHistoryOrder.test.ts
 * @description 同步记录先落地、页面再重画：刚跑失败的那一条当场就要出现在「同步记录」里，不用刷新页面
 * @module tests/dom
 *
 * 立约原因（12-04 复核）：一条同步记录是排着队写进存储的（`platform/storage/syncHistory.ts`
 * 的 `enqueueWrite`，最坏要排在前一笔后面），而两处结束点都是"记一条"不等写完就把消息发出去：
 * - `dashboard/tabs/sync.ts` 站点动作失败分支：`void recordSyncRun({ outcome:'failed' })`
 *   紧跟同一函数体内 `emit('data-sync-error', ...)`；
 * - `dashboard/dataSync/index.ts` 的 `makeRunRecorder.finish()`：同样 `void recordSyncRun(...)`，
 *   调用方紧接着 `ui.showError(...)` / `ui.showSuccess(...)`，而这两个方法内部就是 `emit`。
 * 这一页又订阅了这两条消息、一听就 `refreshView()` → 读到的是写入**前**那张表：
 * 失败当场看不见，非要刷新一次页面才出现。对照：同文件里云端同步那条走 `await recordSyncRun(...)`
 * 再重画，所以它当场就有。
 *
 * 修法取"重画那一头先等一次写完"：`refreshView()` 先 `await waitForSyncHistoryWrites()` 再取数。
 * 本文件钉三件事：
 * 1. 记录没写完之前，一次重画都不许发生（发生了就说明读的是写入前那张表）；
 * 2. 放行之后重画要把那条失败记录画出来 —— 当场就有，不靠刷新；
 * 3. 表里只许有真写进存储的记录，界面临时插一行也算红。
 *
 * 判定靠把存储写入扣住不放行，因此拦得住"不等写完就发消息再重画"这一类翻车；
 * 拦不住写队列之外新加的取数口——那属 review 面。
 *
 * MUTATION NOTES（12-04 变异验证读数，临时植入 → 本文件红 → 当场还原）：
 * - M1 把 `refreshView()` 里那句 `await waitForSyncHistoryWrites()` 删掉 → 1 条红
 *   （`记录没写完之前不许重画`）
 *   读数 `AssertionError: 记录没写完之前不许重画: expected 2 to be 1`（套件 `Tests 1 failed | 1 passed (2)`）
 * - M2 把 `syncHistory.ts` 的 `waitForSyncHistoryWrites()` 体改成 `await Promise.resolve()`（等个寂寞）
 *   → 同形状 **1 条红**，同一条用例、同一句读数 `expected 2 to be 1`
 * - 还原后重跑：`Test Files 1 passed (1)` / `Tests 2 passed (2)`
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

// 只测"记一条 → 消息 → 重画"这条接线的先后，不跑真同步
vi.mock('../../apps/extension/src/dashboard/ui/toast', () => ({ showMessage: vi.fn() }));
vi.mock('../../apps/extension/src/dashboard/logger', () => ({ logAsync: vi.fn(async () => {}) }));
vi.mock('../../apps/extension/src/dashboard/dataSync', () => ({ initDataSyncSection: vi.fn(async () => {}) }));
vi.mock('../../apps/extension/src/dashboard/dbClient', () => ({
  dbActorsPut: vi.fn(async () => {}),
  dbActorsQuery: vi.fn(async () => ({ items: [], total: 0 })),
}));
vi.mock('../../apps/extension/src/dashboard/stripchatFollowsEntry', () => ({
  runStripchatFollowRound: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../apps/extension/src/features/cloudSync', () => ({
  runCloudSyncExclusive: vi.fn(async () => ({ pushed: 0, pulled: 0 })),
}));
vi.mock('../../apps/extension/src/features/siteSupport/adapters/stripchat', () => ({
  STRIPCHAT_SITE_ID: 'stripchat',
}));
vi.mock('../../apps/extension/src/platform/storage/siteLastSync', () => ({
  recordSiteSyncCompleted: vi.fn(async () => {}),
}));
vi.mock('../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncSources', () => ({
  collectSiteSyncSources: vi.fn(async () => ({ model: null, history: [], displayNameOf: (id: string) => id })),
}));

import { emit } from '../../apps/extension/src/dashboard/services/eventBus';
import { dashboardTabLifecycle } from '../../apps/extension/src/dashboard/tabs/tabLifecycle';
import { syncTab } from '../../apps/extension/src/dashboard/tabs/sync';
import { collectSiteSyncSources } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncSources';
import { readSyncHistory } from '../../apps/extension/src/platform/storage/syncHistory';
import { runStripchatFollowRound } from '../../apps/extension/src/dashboard/stripchatFollowsEntry';
import type { SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

/** 界面拿"现在"算文案，这里跟着真实时刻走，免得排序被固定值拧反 */
const NOW = Date.now();
/** 那条失败记录的界面说法（口径在 `syncHistoryModel.ts`，用例只读不说） */
const FAILED_TEXT = '标签页开了，但页面在 45 秒内没出来，这次没采集。过一会儿再点一次。';

const collectMock = collectSiteSyncSources as unknown as Mock;
const stripchatMock = runStripchatFollowRound as unknown as Mock;

/** 存储里那张表：写入没放行前它保持旧内容（与真存储的"写完才看得见"同形状）。 */
let stored: Array<Record<string, unknown>> = [];
/** 攒着没放行的写入 */
let pendingWrites: Array<() => void> = [];

/** 接管 `chrome.storage.local`：读走当前表，写要等放行（`platform/storage/chromeStorage.ts` 走的就是这两个）。 */
function stubChromeStorage(): void {
  const local = chrome.storage.local as unknown as { get: Mock; set: Mock };
  local.get.mockImplementation((keys: unknown, callback?: (items: Record<string, unknown>) => void) => {
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : [];
    const out: Record<string, unknown> = {};
    if (list.includes('sync_history_v1')) out.sync_history_v1 = structuredClone(stored);
    queueMicrotask(() => callback?.(out));
    return undefined;
  });
  local.set.mockImplementation((payload: Record<string, unknown>, callback?: () => void) => {
    pendingWrites.push(() => {
      if (Array.isArray(payload.sync_history_v1)) {
        stored = structuredClone(payload.sync_history_v1) as Array<Record<string, unknown>>;
      }
      callback?.();
    });
    return undefined;
  });
}

function releaseWrites(): void {
  const queued = pendingWrites;
  pendingWrites = [];
  for (const applyWrite of queued) applyWrite();
}

/** `emit()` 的处理器排了 setTimeout(0)，取数又是异步的：转几轮宏任务等它落地。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function makeModel(): SiteSyncModelInput {
  return {
    sites: [{
      siteId: 'stripchat',
      registered: true,
      dataKinds: [],
      hasUploadableSession: false,
      actorCount: 5,
      movieCount: null,
      lastSyncAt: NOW - 60_000,
      sessionPresence: null,
      actorSourceLabel: 'StripChat',
    }],
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
    now: NOW,
  };
}

/** 界面「同步记录」里现有的行。 */
function historyRows(): Array<{ id: string; outcome: string; detail: string }> {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-sync-history]')).map(row => ({
    id: row.getAttribute('data-sync-history') ?? '',
    outcome: row.querySelector('.sync-history-outcome')?.textContent?.trim() ?? '',
    detail: row.querySelector('.sync-history-detail')?.textContent?.trim() ?? '',
  }));
}

/** 表里那条没跑成的记录的 id（拼接规则：`开始时刻-来源-站点`）。 */
function failedRecordId(): string {
  const failed = stored.find(item => item.outcome === 'failed');
  return typeof failed?.id === 'string' ? failed.id : '';
}

beforeEach(async () => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view" data-sync-view="overview"></div>
    </div>
  `;
  pendingWrites = [];
  stored = [{
    id: 'seed-old-1',
    kind: 'cloud',
    siteId: null,
    label: '云端同步',
    startedAt: NOW - 3600_000,
    finishedAt: NOW - 3590_000,
    outcome: 'ok',
    message: '预置的老记录',
    syncedCount: 3,
    skippedCount: 0,
    errorCount: 0,
    progressPercent: 100,
    lastPage: null,
  }];
  stubChromeStorage();
  stripchatMock.mockResolvedValue({ ok: false, reason: 'page-not-ready', message: FAILED_TEXT });
  // 取数层只替掉别的那些来源，同步记录这一路仍走真读函数：
  // 要钉的正是"重画读到的那张表新不新"，替成假数据这条用例就什么都测不到
  collectMock.mockImplementation(async () => ({
    model: makeModel(),
    history: await readSyncHistory(),
    displayNameOf: (id: string) => id,
  }));
  // 页面节点是整块换掉的：先按释放走一遍，让视图连同它的点击转接在新节点上重建
  dashboardTabLifecycle.notify('dispose', 'tab-sync');
  await syncTab.initSyncTab();
  await flush();
});

describe('数据同步页 · 记录先落地，页面再重画', () => {
  it('站点动作当场失败：那一行当场就在，不需要刷新页面', async () => {
    expect(historyRows().map(row => row.id)).toEqual(['seed-old-1']);
    const collectsBefore = collectMock.mock.calls.length;

    (document.querySelector('[data-site-card="stripchat"]') as HTMLElement).click();
    const button = document.querySelector('#sync-site-container .sync-row[data-row="演员库"] [data-sync-action="sync-content"]');
    expect(button, 'StripChat 演员库行应有可点的行级同步按钮').toBeTruthy();
    (button as HTMLElement).click();
    await flush();

    // 前提：消息已经发出去了（重画就是被它触发的），而那条记录还压在写队列里没落地
    expect(failedRecordId(), '这条用例的前提：写入还没放行，表里不该有它').toBe('');

    // 1) 没落地就不许重画；2) 也不许界面临时插一行凑数
    expect(collectMock.mock.calls.length, '记录没写完之前不许重画').toBe(collectsBefore);
    expect(historyRows().map(row => row.id), '不许由界面临时插一行').toEqual(['seed-old-1']);

    // 放行写入 → 重画才该往下走，读到的就是含那条失败记录的表
    releaseWrites();
    await flush();

    expect(collectMock.mock.calls.length, '放行之后才重画').toBe(collectsBefore + 1);
    expect(failedRecordId()).not.toBe('');
    const rows = historyRows();
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toBe(failedRecordId());
    expect(rows[0].outcome).toBe('没跑成');
    expect(rows[0].detail).toContain('标签页开了，但页面在 45 秒内没出来');
    expect(rows[1].id).toBe('seed-old-1');
  });

  it('没有新记录要写时，重画只认真表：多一次消息也不许多出一行', async () => {
    const before = historyRows().map(row => row.id);

    emit('data-sync-error', { error: '这一条没跟着任何新记录' });
    emit('data-sync-completed', { result: {} });
    await flush();

    expect(historyRows().map(row => row.id)).toEqual(before);
    expect(document.querySelectorAll('[data-sync-history]')).toHaveLength(1);
  });
});
