/**
 * @file listsPageSyncDispatch.dom.test.ts
 * @description DOM 锁：收藏中心那五枚按钮点下去派发的是各自那一份，不是清一色 'all'
 * @module tests/dom
 *
 * 立约原因（12-08 第一件）：数据同步页 12-01 改版后只剩 `'all'` 与 `'actors'` 两个派发点，
 * 清单页那五句空态却还在让人去点三枚不存在的按钮。修法是给每一屏接一枚真按钮，
 * 派发内容全部由 `syncRowExecutors.ts` 那张表决定。
 *
 * 回归面（这一族以前栽过的形状）：
 *  - 按钮存在但点了不派发（派发点又写回站点级那一条）；
 *  - 派发类型被写死成第二份（改名后界面说 A、机器跑 B）；
 *  - 「去同步」退化成纯传送门（把人送进没有按钮的一页）；
 *  - 空态文案与按钮分家（改了按钮忘改文案）。
 *  - 派发前没接接收端（用户在清单页点了叫不到人，页面零反应）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ListsTab } from '../../apps/extension/src/dashboard/tabs/lists';
import { LISTS_PAGE_SYNC_EXECUTORS } from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncRowExecutors';

const mountTabIfNeeded = vi.fn(async () => true);
const initDataSyncSection = vi.fn(async () => {});

vi.mock('../../apps/extension/src/dashboard/tabs/mount', () => ({
  mountTabIfNeeded: (...args: unknown[]) => mountTabIfNeeded(...args),
}));
vi.mock('../../apps/extension/src/dashboard/dataSync', () => ({
  initDataSyncSection: (...args: unknown[]) => initDataSyncSection(...args),
}));
vi.mock('../../apps/extension/src/dashboard/dbClient', () => ({
  dbListsGetAllNormalized: vi.fn(async () => []),
  dbListsPut: vi.fn(async () => true),
  dbListsDelete: vi.fn(async () => true),
}));
vi.mock('../../apps/extension/src/dashboard/services/state', () => ({ STATE: {} }));
vi.mock('../../apps/extension/src/dashboard/components/confirmModal', () => ({
  showConfirm: vi.fn(async () => true),
}));

function buildTemplate(): void {
  document.body.innerHTML = `
    <div class="card lists-page">
      <div class="lists-toolbar">
        <input id="listsSearchInput" type="text" />
        <button id="listsCreateBtn">新建清单</button>
        <button id="listsRefreshBtn">刷新</button>
        <button id="listsGoSyncBtn" type="button" data-lists-sync-panel="lists">把这份清单重新拉一遍</button>
      </div>
      ${['series', 'labels', 'makers', 'directors'].map(panel => `
        <div id="lists-panel-${panel}" class="lists-panel">
          <div class="lists-collection-notice">
            <button class="lists-collection-sync-btn" type="button" data-lists-sync-panel="${panel}">按钮</button>
          </div>
          <div id="lists${panel[0].toUpperCase()}${panel.slice(1)}Container" class="lists-list"></div>
          <span id="lists${panel[0].toUpperCase()}${panel.slice(1)}Count">0</span>
        </div>`).join('')}
      <div id="listsLocalContainer"></div>
      <div id="listsMineContainer"></div>
      <div id="listsFavContainer"></div>
      <div id="listsEmptyTip" class="lists-empty-tip"></div>
    </div>`;
}

describe('收藏中心的同步入口', () => {
  let dispatched: Array<{ type?: string }> = [];
  let tab: InstanceType<typeof ListsTab>;
  /** 探针挂在 document 上：不摘掉就会跨用例累加，一次点击数出好几条。 */
  let probeHandler: ((event: Event) => void) | null = null;

  afterEach(() => {
    if (probeHandler) document.removeEventListener('sync-requested', probeHandler);
    probeHandler = null;
    document.body.innerHTML = '';
  });

  beforeEach(async () => {
    vi.resetModules();
    buildTemplate();
    dispatched = [];
    mountTabIfNeeded.mockClear();
    initDataSyncSection.mockClear();
    probeHandler = (event: Event) => {
      dispatched.push((event as CustomEvent).detail);
    };
    document.addEventListener('sync-requested', probeHandler);
    tab = new ListsTab();
    // 只装事件绑定这一段，绕开整页初始化对存储与 React 的依赖
    (tab as unknown as { bindEvents: () => void }).bindEvents();
  });

  it('五枚按钮都在，且都带面板标识', () => {
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      expect(document.querySelector(`[data-lists-sync-panel="${executor.panel}"]`),
        `${executor.panel} 这一枚没画出来`).not.toBeNull();
    }
  });

  it('点每一枚：派发的是这一屏那一份，不是清一色 all', async () => {
    for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
      dispatched = [];
      document.querySelector<HTMLButtonElement>(`[data-lists-sync-panel="${executor.panel}"]`)!.click();
      // 派发排在「接接收端」之后，而那一步含动态 import：必须等一个真实宏任务
      await new Promise(r => setTimeout(r, 10));
      expect(dispatched.map(d => d.type), `${executor.panel} 派发错了类型`).toEqual([executor.syncType]);
    }
    expect(dispatched.map(d => d.type)).not.toContain('all');
  });

  it('派发之前一定先把数据同步页接上（否则点了叫不到人）', async () => {
    document.querySelector<HTMLButtonElement>('[data-lists-sync-panel="series"]')!.click();
    await new Promise(r => setTimeout(r, 10));
    expect(mountTabIfNeeded).toHaveBeenCalledWith('tab-sync');
    expect(initDataSyncSection).toHaveBeenCalled();
    expect(dispatched.map(d => d.type)).toEqual(['series']);
  });

  it('"去同步"不再是纯传送门：它派发清单那一份', async () => {
    dispatched = [];
    document.querySelector<HTMLButtonElement>('[data-lists-sync-panel="lists"]')!.click();
    await new Promise(r => setTimeout(r, 10));
    expect(dispatched.map(d => d.type)).toEqual(['lists']);
  });

  it('空态文案由同源函数出，指得到本屏那枚按钮', async () => {
    (tab as unknown as { lists: unknown[] }).lists = [];
    (tab as unknown as { renderSeriesPanel: () => void }).renderSeriesPanel();
    const empty = document.querySelector('#listsSeriesContainer .lists-empty');
    expect(empty, '系列那一屏没出空态').not.toBeNull();
    expect(empty!.textContent).toContain('把收藏的系列重新拉一遍');
    expect(empty!.textContent).not.toMatch(/请先到"数据同步"里执行/);
  });
});
