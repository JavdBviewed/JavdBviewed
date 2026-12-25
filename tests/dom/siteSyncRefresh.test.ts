/**
 * @file siteSyncRefresh.test.ts
 * @description 数据同步页的当场刷新：同步跑完（成功或失败）由页面内事件触发"重新取数 + 重画"，
 *              回调里绝不再发起同步动作，页面释放时监听要解干净
 * @module tests/dom
 *
 * 取数层在这里被替换成可控的假数据：要钉的是"消息一到就重取数重画"这条接线，
 * 至于取数本身读哪些来源、界面按模型怎么画，分别由 siteSyncSources 与 siteSyncPage.test.ts 负责。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

// 先把重依赖挡在门外：这一组用例只关心页面接线，不跑真实的拉取与存储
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
  collectSiteSyncSources: vi.fn(async () => ({ model: null, displayNameOf: (id: string) => id })),
}));

import { emit } from '../../apps/extension/src/dashboard/services/eventBus';
import { dashboardTabLifecycle } from '../../apps/extension/src/dashboard/tabs/tabLifecycle';
import { syncTab } from '../../apps/extension/src/dashboard/tabs/sync';
import { showMessage } from '../../apps/extension/src/dashboard/ui/toast';
import { collectSiteSyncSources } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncSources';
import { runStripchatFollowRound } from '../../apps/extension/src/dashboard/stripchatFollowsEntry';
import { runCloudSyncExclusive } from '../../apps/extension/src/features/cloudSync';
import { recordSiteSyncCompleted } from '../../apps/extension/src/platform/storage/siteLastSync';
import type { SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const collectMock = collectSiteSyncSources as unknown as Mock;
const stripchatMock = runStripchatFollowRound as unknown as Mock;
const cloudSyncMock = runCloudSyncExclusive as unknown as Mock;
const recordMock = recordSiteSyncCompleted as unknown as Mock;

/** 造一份最小可用的视图模型输入：时刻与失败留痕按用例切换。 */
function makeModel(overrides: { lastSyncAt: number | null; lastFailure?: { at: number; code: string; message: string } | null }): SiteSyncModelInput {
  return {
    sites: [
      {
        siteId: 'javdb',
        registered: true,
        dataKinds: ['video'],
        hasUploadableSession: true,
        actorCount: 10,
        movieCount: 20,
        lastSyncAt: overrides.lastSyncAt,
        sessionPresence: { checkable: true, present: true, expiresAt: NOW + 24 * 60 * 60 * 1000 },
        lineLabel: 'JavDB',
      },
      {
        siteId: 'stripchat',
        registered: true,
        dataKinds: [],
        hasUploadableSession: false,
        actorCount: 5,
        movieCount: null,
        lastSyncAt: overrides.lastSyncAt,
        sessionPresence: null,
        actorSourceLabel: 'StripChat',
      },
    ],
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: overrides.lastFailure ?? null,
    now: NOW,
  };
}

/** 让下一次"重新取数"返回这份模型。 */
function queueModel(model: SiteSyncModelInput): void {
  collectMock.mockImplementation(async () => ({ model, displayNameOf: (id: string) => id }));
}

/** 事件总线派发处理器排了一个 0 毫秒的延时，取数又是异步的：转几轮宏任务等它落地。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function lastSyncText(siteId: string): string | undefined {
  return document.querySelector(`[data-site-last-sync="${siteId}"]`)?.textContent ?? undefined;
}

let syncRequested = 0;

beforeAll(() => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
    </div>
  `;
});

beforeEach(() => {
  syncRequested = 0;
  document.addEventListener('sync-requested', () => { syncRequested += 1; });
});

describe('数据同步页 · 同步跑完当场刷新', () => {
  it('成功消息一到就重新取数重画，"上次同步"当场变新，且顺手不再发一次同步', async () => {
    queueModel(makeModel({ lastSyncAt: NOW - 2 * 60 * 1000 }));
    await syncTab.initSyncTab();
    await flush();
    expect(lastSyncText('javdb')).toBe('上次同步 2 分钟前');
    expect(collectMock).toHaveBeenCalledTimes(1);

    // 换一份"刚刚跑完"的数据，再发成功消息：界面必须重取数并重画
    queueModel(makeModel({ lastSyncAt: NOW - 1000 }));
    emit('data-sync-completed', { result: {} });
    await flush();
    expect(lastSyncText('javdb')).toBe('上次同步 刚刚');
    expect(collectMock).toHaveBeenCalledTimes(2);

    // 回调只做"重新取数 + 重渲染"：任何同步动作都不许被这条消息带出来
    expect(syncRequested).toBe(0);
    expect(cloudSyncMock).not.toHaveBeenCalled();
    expect(stripchatMock).not.toHaveBeenCalled();
  });

  it('失败消息也当场刷新：留痕变了界面就得跟着变', async () => {
    queueModel(makeModel({ lastSyncAt: NOW - 1000, lastFailure: { at: NOW - 60 * 1000, code: '403', message: '无法连接 Cloud' } }));
    emit('data-sync-error', { error: '拉取没有完成' });
    await flush();

    // 「今天」里"最近一次同步结果"那一格当场报出失败
    const cells = Array.from(document.querySelectorAll('.sync-metric'));
    const resultCell = cells.find(cell => cell.querySelector('.sync-metric-label')?.textContent === '最近一次同步结果');
    expect(resultCell?.querySelector('.sync-metric-value')?.textContent).toBe('没成功');
    expect(resultCell?.querySelector('.sync-metric-note')?.textContent).toContain('无法连接 Cloud');

    // 同样不许带出同步动作
    expect(syncRequested).toBe(0);
    expect(cloudSyncMock).not.toHaveBeenCalled();
    expect(stripchatMock).not.toHaveBeenCalled();
  });

  it('StripChat 采集跑完一轮：记完时刻发消息，这一页当场把"上次同步"重画出来', async () => {
    // 采集返回"跑完一轮"，并预置采集完成后要取回来的新时刻
    stripchatMock.mockResolvedValueOnce({ ok: true, applied: true, written: 2, plan: { trusted: true } });
    queueModel(makeModel({ lastSyncAt: NOW - 2000 }));
    (document.querySelector('[data-site-card="stripchat"]') as HTMLElement).click();
    const button = document.querySelector('#sync-site-container .sync-row[data-row="演员库"] [data-sync-action="sync-content"]') as HTMLElement | null;
    expect(button, 'StripChat 演员库行应有可点的行级同步按钮').toBeTruthy();

    button?.click();
    await flush();

    expect(stripchatMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledWith('stripchat');
    // 采集结束这条消息让页面又取数一次，卡上的"上次同步"当场换成新时刻
    expect(collectMock).toHaveBeenCalledTimes(1);
    expect(lastSyncText('stripchat')).toBe('上次同步 刚刚');
    // 这一步只允许"记时刻 + 重取数"，不许把任何别的同步带出来
    expect(syncRequested).toBe(0);
    expect(cloudSyncMock).not.toHaveBeenCalled();
  });

  it('页面释放后监听解干净：之后的同步消息不再触发取数，也不报错', async () => {
    queueModel(makeModel({ lastSyncAt: NOW - 60 * 1000 }));
    const before = collectMock.mock.calls.length;

    dashboardTabLifecycle.notify('dispose', 'tab-sync');
    emit('data-sync-completed', { result: {} });
    emit('data-sync-error', { error: '释放后的消息' });
    emit('user-login-status-changed', { isLoggedIn: true });
    await flush();

    expect(collectMock.mock.calls.length).toBe(before);
    expect(syncRequested).toBe(0);
    expect(cloudSyncMock).not.toHaveBeenCalled();
  });

  it('JavDB 番号库行派发的是既有 all 同步', async () => {
    dashboardTabLifecycle.notify('dispose', 'tab-sync');
    window.history.replaceState({}, '', '/dashboard/dashboard.html#tab-tasks-sync');
    queueModel(makeModel({ lastSyncAt: NOW - 1000 }));
    await syncTab.initSyncTab();
    await flush();

    const types: string[] = [];
    const listener = (event: Event): void => {
      types.push(String((event as CustomEvent).detail?.type ?? ''));
    };
    document.addEventListener('sync-requested', listener);
    try {
      const button = document.querySelector('.sync-row[data-row="番号库"] [data-sync-action="sync-content"]') as HTMLElement | null;
      expect(button, 'JavDB 番号库行应有「同步」按钮').toBeTruthy();
      button?.click();
      await flush();
      expect(types.length).toBeGreaterThan(0);
      expect(types.every(type => type === 'all')).toBe(true);
    } finally {
      document.removeEventListener('sync-requested', listener);
    }
  });

  it('同步设置深链会打开同步设置弹窗，并把地址收敛回数据同步页', async () => {
    dashboardTabLifecycle.notify('dispose', 'tab-sync');
    window.history.replaceState({}, '', '/dashboard/dashboard.html#tab-tasks-sync/settings');
    queueModel(makeModel({ lastSyncAt: NOW - 1000 }));

    await syncTab.initSyncTab();
    await flush();

    expect(window.location.hash).toBe('#tab-tasks-sync');
    expect(document.getElementById('sync-settings-modal')?.getAttribute('role')).toBe('dialog');
    expect(document.getElementById('sync-settings-body')).toBeTruthy();
    window.history.replaceState({}, '', '/dashboard/dashboard.html');
  });

  it('存储里的 actorSync.enabled 为 false 时，演员库行「同步」仍派发 actors', async () => {
    dashboardTabLifecycle.notify('dispose', 'tab-sync');
    window.history.replaceState({}, '', '/dashboard/dashboard.html#tab-tasks-sync');
    queueModel(makeModel({ lastSyncAt: NOW - 1000 }));
    const originalGet = chrome.storage.local.get;
    chrome.storage.local.get = vi.fn((key: string | string[], callback: (data: Record<string, unknown>) => void) => {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.includes('settings')) {
        callback({ settings: { actorSync: { enabled: false } } });
        return;
      }
      callback({});
    }) as unknown as typeof chrome.storage.local.get;

    try {
      await syncTab.initSyncTab();
      await flush();

      const types: string[] = [];
      const listener = (event: Event): void => {
        types.push(String((event as CustomEvent).detail?.type ?? ''));
      };
      document.addEventListener('sync-requested', listener);
      try {
        const button = document.querySelector('.sync-row[data-row="演员库"] [data-sync-action="sync-content"]') as HTMLElement | null;
        expect(button, 'JavDB 演员库行应有「同步」按钮').toBeTruthy();
        button?.click();
        await flush();

        expect(types.length).toBeGreaterThan(0);
        expect(types.every(type => type === 'actors')).toBe(true);
        expect(showMessage).not.toHaveBeenCalledWith(
          '演员同步还没开启：先打开「演员库」这一行右侧的开关，再点「同步」。',
          'info',
        );
      } finally {
        document.removeEventListener('sync-requested', listener);
      }
    } finally {
      chrome.storage.local.get = originalGet;
    }
  });
});
