// @vitest-environment jsdom
/**
 * @file siteSyncGlobalTasksScope.test.ts
 * @description 数据同步页：全局任务那一块不被站点视图接管，点卡片开合容器也不影响它
 * @module tests/dom
 *
 * 立约原因（12-06 用户实测）：「媒体影片资料同步」那块挂在站点总览的**平级位置**
 * （12-01 那次改版为了不被整块重画抹掉，特意这么放的）。当时这一页会"整页切到单站视图"，
 * 于是从总览点进某一站之后，页面里仍露着与这一站无关的全局批次任务；
 * 12-06 的修法是切换画面时把它一起收起来。
 *
 * 12-13 这一页不再整页切换：站点卡就是入口，点开的是卡片行下方那块通用容器，
 * 总览一直在——所以那块全局任务也跟着一直在，没有人该去动它的可见性。
 * 本文件钉的就是这件事：
 *  ① 点开某一站的容器，那块照旧露着，总览也没被藏起来；
 *  ② 收起容器、重画数据都动不到那块节点（不是被拆掉，也没被谁藏）；
 *  ③ 模板里没有那块时，渲染与开合容器都不报错（老模板或改版删节点的场景）。
 */
import { describe, expect, it, vi } from 'vitest';

import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import { MEDIA_METADATA_SYNC_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches';
import type {
  SiteSyncEntryInput,
  SiteSyncModelInput,
} from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const OVERVIEW_ID = 'sync-site-overview';
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

function entry(siteId: string): SiteSyncEntryInput {
  return {
    siteId,
    registered: true,
    dataKinds: [],
    hasUploadableSession: true,
    actorCount: 0,
    movieCount: null,
  };
}

function model(siteIds: readonly string[]): SiteSyncModelInput {
  return {
    sites: siteIds.map(entry),
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
    now: NOW,
  };
}

/** 动作全部桩掉：渲染过程一次都不会调用它们，这里只求不炸。 */
function stubActions(): SiteSyncActions {
  return {
    syncAll: () => '',
    syncSite: () => '',
    syncContent: () => '',
    fetchSession: () => '',
    fetchAllSessions: () => '',
    canSyncSite: () => true,
    sitePullHint: () => '',
    sitePullActionLabel: () => '同步',
    siteActionHint: () => '',
  };
}

function mountDom(withGlobalPanel: boolean): void {
  const panel = withGlobalPanel ? `<div id="${MEDIA_METADATA_SYNC_MOUNT_ID}"></div>` : '';
  document.body.innerHTML = `
    <div id="${OVERVIEW_ID}" class="sync-view"></div>
    ${panel}
  `;
}

function makeView(): SiteSyncView {
  return new SiteSyncView({ actions: stubActions(), notify: vi.fn() });
}

function openCard(siteId: string): void {
  (document.querySelector(`[data-site-card="${siteId}"]`) as HTMLElement).click();
}

describe('全局任务那块不归站点视图管', () => {
  it('停在总览时，那块是可见的', () => {
    mountDom(true);
    makeView().render(model(['stripchat', 'javdb']));
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(false);
  });

  it('点开某一站的容器，那块照旧露着：这一页不再整页切换', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat', 'javdb']));
    openCard('stripchat');
    expect(document.getElementById('sync-site-container')!.classList.contains('is-open')).toBe(true);
    // 总览始终在，那块全局任务也就始终在——不许有人为了"进单站"把它收起来
    expect(document.getElementById(OVERVIEW_ID)!.hidden).toBe(false);
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(false);
  });

  it('收起容器、重画数据都动不到那块节点', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat']));
    const panel = document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!;
    openCard('stripchat');
    view.closeSite();
    expect(panel.hidden).toBe(false);
    view.render(model(['stripchat', 'javdb']));
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)).toBe(panel);
    expect(panel.isConnected).toBe(true);
    expect(panel.hidden).toBe(false);
  });

  it('模板里没有那块时，渲染与开合容器不报错（老模板或改版删节点的场景）', () => {
    mountDom(false);
    const view = makeView();
    expect(() => {
      view.render(model(['stripchat']));
      openCard('stripchat');
      view.closeSite();
    }).not.toThrow();
  });
});
