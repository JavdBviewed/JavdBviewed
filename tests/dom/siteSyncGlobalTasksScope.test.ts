// @vitest-environment jsdom
/**
 * @file siteSyncGlobalTasksScope.test.ts
 * @description 数据同步页：进入某一站的画面时，全局任务那一块必须收起来
 * @module tests/dom
 *
 * 立约原因（12-06 用户实测）：「媒体影片资料同步」那块挂在站点总览与单站画面的**平级位置**
 * （12-01 那次改版为了不被整块重画抹掉，特意这么放的），但切换画面时只动了那两个块的可见性，
 * 这块一直露着 —— 于是从站点总览点进 StripChat 之后，页面里仍显示与这一站无关的全局批次任务。
 * 它读的是本机媒体库与云端批次，本来就属于全局，不该出现在任何一站的画面里。
 */
import { describe, expect, it, vi } from 'vitest';

import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import { MEDIA_METADATA_SYNC_MOUNT_ID } from '../../apps/extension/src/apps/dashboard/components/mountMediaMetadataBatches';
import type {
  SiteSyncEntryInput,
  SiteSyncModelInput,
} from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const OVERVIEW_ID = 'sync-site-overview';
const DETAIL_ID = 'sync-site-detail';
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
    <div id="${DETAIL_ID}" class="sync-view" hidden></div>
    ${panel}
  `;
}

function makeView(): SiteSyncView {
  return new SiteSyncView({ actions: stubActions(), notify: vi.fn() });
}

describe('单站画面不显示全局任务那块', () => {
  it('停在总览时，那块是可见的', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat', 'javdb']));
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(false);
  });

  it('进入某一站后，那块收起来，且两个站点画面的切换照常', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat', 'javdb']));
    view.enterSite('stripchat');
    expect(document.getElementById(OVERVIEW_ID)!.hidden).toBe(true);
    expect(document.getElementById(DETAIL_ID)!.hidden).toBe(false);
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(true);
  });

  it('回到总览时，那块重新出现（不是被拆掉，只是收起来）', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat']));
    view.enterSite('stripchat');
    view.backToOverview();
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(false);
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.isConnected).toBe(true);
  });

  it('换一份数据重画但仍停在同一站时，那块保持收起', () => {
    mountDom(true);
    const view = makeView();
    view.render(model(['stripchat']));
    view.enterSite('stripchat');
    view.render(model(['stripchat', 'javdb']));
    expect(document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID)!.hidden).toBe(true);
  });

  it('模板里没有那块时，切换画面不报错（老模板或改版删节点的场景）', () => {
    mountDom(false);
    const view = makeView();
    expect(() => {
      view.render(model(['stripchat']));
      view.enterSite('stripchat');
      view.backToOverview();
    }).not.toThrow();
  });
});
