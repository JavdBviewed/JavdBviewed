/**
 * @file syncCancelClickOnce.test.ts
 * @description 「取消同步」这颗按钮：一次点击恰好派发一次取消请求，且全仓只有数据同步模块给它绑点击
 * @module tests/dom
 *
 * 立约原因（12-04）：这颗按钮原先被两处各绑一次 —— `dashboard/dataSync/ui.ts` 的
 * `bindCancelSyncEvent()`（内部 `handleCancelSync()` 派发 `sync-cancel-requested`）与
 * `dashboard/tabs/sync.ts` 的 `bindCancelSyncButton()`（直接派发同一个事件）。
 * 两条的副作用一模一样，点一次就是两次取消请求：`handleCancelSyncRequest()` 跑两遍 →
 * 停一遍同步、复位两遍进度、并排出两条一模一样的「同步已取消」。
 * 更糟的是标签页那条只在初始化时绑、页面释放时没人解（`teardownEventListeners()` 只解事件总线订阅），
 * 每进一次这一页就多绑一次，点一下的派发次数会一路涨。
 * 修法是留功能完整的那一条（数据同步模块那条：按钮长在它管的进度块里，接收方与复位也在它里面），
 * 删掉标签页那条。本文件钉三件事：
 * 1. 一次点击恰好一次取消事件；
 * 2. 页面释放再进来，仍然是一次点击一次事件（不许有残留绑定叠上去）；
 * 3. 全仓给 `#cancelSyncBtn` 绑点击的地方只许有一处。
 *
 * MUTATION NOTES（12-04 变异验证读数，临时植入 → 本文件红 → 当场还原）：
 * - M1 把删掉的 `bindCancelSyncButton()` 连同 `setupEventListeners()` 里的调用一起绑回
 *   `dashboard/tabs/sync.ts`（= 修复前的形状）→ **3 条全红**：
 *   `点一次只派发一次 sync-cancel-requested` 读数 `AssertionError: expected 2 to be 1`；
 *   `页面释放再进来一次，点一次仍然只派发一次（残留绑定不许叠上来）` 读数 `expected 3 to be 1`
 *   （这就是"每进一次这一页多绑一次"的实测形状）；
 *   `给这颗按钮绑点击的地方全仓只有一处` 读数 `expected [ …(2) ] to deeply equal [ Array(1) ]`，
 *   两份分别是 `dashboard/dataSync/ui.ts` 与 `dashboard/tabs/sync.ts`。
 *   套件读数 `Tests 3 failed (3)`。
 * - 还原后重跑：`Test Files 1 passed (1)` / `Tests 3 passed (3)`。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// 只测这颗按钮的接线：拉取流程、取数、演员库都与本用例无关
vi.mock('../../apps/extension/src/dashboard/ui/toast', () => ({ showMessage: vi.fn() }));
vi.mock('../../apps/extension/src/dashboard/logger', () => ({ logAsync: vi.fn(async () => {}) }));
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
  collectSiteSyncSources: vi.fn(async () => ({ model: null, displayNameOf: (id: string) => id })),
}));
// 数据同步模块的初始化在真代码里就会绑一次取消按钮：这里把那条真实绑定原样接回来，
// 但不跑整条同步链路（syncers / api / 进度管理与本用例无关）。
vi.mock('../../apps/extension/src/dashboard/dataSync', async () => {
  const ui = await import('../../apps/extension/src/dashboard/dataSync/ui');
  return {
    initDataSyncSection: vi.fn(async () => {
      await ui.SyncUI.getInstance().init();
    }),
  };
});

import { dashboardTabLifecycle } from '../../apps/extension/src/dashboard/tabs/tabLifecycle';
import { syncTab } from '../../apps/extension/src/dashboard/tabs/sync';
import { collectSiteSyncSources } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncSources';
import type { SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

/** 按钮与进度块所在的模板出处（`partials/tabs/sync.html`），这里按同一批 id 搭最小画面。 */
const SYNC_TAB_MARKUP = `
  <div class="card sync-page">
    <div id="sync-site-overview" class="sync-view" data-sync-view="overview"></div>
    <div id="sync-site-detail" class="sync-view" data-sync-view="detail" hidden></div>
    <div id="syncProgress" class="sync-progress-container" style="display: none;">
      <div class="progress-controls">
        <button class="cancel-sync-btn" id="cancelSyncBtn" title="取消同步">取消同步</button>
      </div>
    </div>
    <div id="syncResult" class="sync-result" style="display: none;">
      <span id="syncResultText">同步完成</span>
    </div>
  </div>
`;

const collectMock = collectSiteSyncSources as unknown as Mock;
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);

/** 一次点击派发了几次取消事件。 */
let cancelEvents = 0;

function makeModel(): SiteSyncModelInput {
  return {
    sites: [
      {
        siteId: 'javdb',
        registered: true,
        dataKinds: ['video'],
        hasUploadableSession: true,
        actorCount: 10,
        movieCount: 20,
        lastSyncAt: NOW - 60_000,
        sessionPresence: null,
        lineLabel: 'JavDB',
      },
    ],
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
    now: NOW,
  };
}

function clickCancelButton(): void {
  const button = document.getElementById('cancelSyncBtn');
  expect(button, '同步进度里应有「取消同步」按钮').toBeTruthy();
  (button as HTMLElement | null)?.click();
}

beforeAll(() => {
  document.body.innerHTML = SYNC_TAB_MARKUP;
  // 计数器只挂一次：每条用例各自清零，免得三条叠成三倍
  document.addEventListener('sync-cancel-requested', () => { cancelEvents += 1; });
});

beforeEach(() => {
  cancelEvents = 0;
  collectMock.mockImplementation(async () => ({ model: makeModel(), history: [], displayNameOf: (id: string) => id }));
});

describe('「取消同步」按钮 · 一次点击恰好一次取消请求', () => {
  it('点一次只派发一次 sync-cancel-requested', async () => {
    await syncTab.initSyncTab();

    clickCancelButton();

    expect(cancelEvents).toBe(1);
  });

  it('页面释放再进来一次，点一次仍然只派发一次（残留绑定不许叠上来）', async () => {
    await syncTab.initSyncTab();
    dashboardTabLifecycle.notify('dispose', 'tab-sync');
    await syncTab.initSyncTab();

    clickCancelButton();

    expect(cancelEvents).toBe(1);
  });

  it('给这颗按钮绑点击的地方全仓只有一处', () => {
    const root = process.cwd();
    const scanDir = path.resolve(root, 'apps/extension/src');
    const boundIn: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.tsx?$/.test(entry.name) || /\.test\.[jt]sx?$/.test(entry.name)) continue;
        const source = fs.readFileSync(full, 'utf8');
        // 只数"找这颗按钮"的地方；模板里的 id 与注释不算绑定
        if (/getElementById\(\s*['"]cancelSyncBtn['"]/.test(source)) {
          boundIn.push(path.relative(root, full));
        }
      }
    };
    walk(scanDir);

    expect(boundIn).toEqual(['apps/extension/src/dashboard/dataSync/ui.ts']);
  });
});
