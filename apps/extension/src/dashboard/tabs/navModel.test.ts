/**
 * @file navModel.test.ts
 * @description Dashboard 9C 导航模型测试
 * @module dashboard/tabs
 */
import { describe, expect, it } from 'vitest';

import {
  DASHBOARD_NAV_GROUPS,
  buildDashboardNavHash,
  getDefaultNavState,
  resolveDashboardNavState,
} from './navModel';

describe('Dashboard 9C navigation model', () => {
  it.each(['subscriptions', 'discoveries'])('preserves the source %s route', view => {
    const hash = '#tab-sources/' + view;expect(buildDashboardNavHash(resolveDashboardNavState(hash))).toBe(hash);
  });
  it('preserves exact local-list deep links and rejects malformed list identities', () => {
    const hash = '#tab-sources/lists/' + encodeURIComponent('local/作品');
    expect(buildDashboardNavHash(resolveDashboardNavState(hash))).toBe(hash);
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-sources/lists/%00'))).toBe('#tab-sources');
  });
  // 12-06：清单混看搬到收藏中心后，"看这一站的清单里有哪些片"的可恢复地址落在 #tab-lists/sites/<清单>。
  // 地址回写会把不带子路径的状态削成 #tab-lists，刷新就丢掉这一类——所以这里钉住往返。
  it('preserves the collection-center by-site list route and keeps other subtabs un routed', () => {
    const hash = '#tab-lists/sites/' + encodeURIComponent('local/作品');
    const state = resolveDashboardNavState(hash);
    expect(state.tabId).toBe('tab-lists');
    expect(state.subPath).toBe('sites/' + encodeURIComponent('local/作品'));
    expect(buildDashboardNavHash(state)).toBe(hash);
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-lists'))).toBe('#tab-lists');
    // 其余分类不写地址（与搬到之前一致）：点了不改变可恢复位置，就不会出现"刷新回到按站点"的错觉。
    expect(resolveDashboardNavState('#tab-lists/series').subPath).toBeUndefined();
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-lists/sites/%00'))).toBe('#tab-lists');
  });
  it('preserves settings drive subtab hashes during navigation', () => {
    const state = resolveDashboardNavState('#tab-settings/drive-settings/openlist');
    expect(state.subPath).toBe('drive-settings/openlist');
    expect(buildDashboardNavHash(state)).toBe('#tab-settings/drive-settings/openlist');
    for (const [legacy, canonical] of [
      ['#tab-settings/drive115-settings', '#tab-settings/drive-settings/115'],
      ['#tab-settings/drive115-settings/115', '#tab-settings/drive-settings/115'],
      ['#tab-settings/drive115-settings/openlist', '#tab-settings/drive-settings/openlist'],
    ]) {
      expect(buildDashboardNavHash(resolveDashboardNavState(legacy))).toBe(canonical);
    }
  });
  it('defines the accepted top-level groups with full second-level labels', () => {
    expect(DASHBOARD_NAV_GROUPS.map(group => group.label)).toEqual([
      '首页',
      '信息库',
      '媒体库',
      '任务与备份',
      '报告与日志',
      '设置',
    ]);

    const library = DASHBOARD_NAV_GROUPS.find(group => group.id === 'library');
    expect(library?.items.map(item => item.label)).toEqual([
      '番号库',
      '来源资料',
      '演员库',
      '新作品',
      '收藏中心',
      '回收站',
    ]);

    const analysis = DASHBOARD_NAV_GROUPS.find(group => group.id === 'analysis');
    expect(analysis?.items.map(item => item.label)).toEqual(['报告', '日志']);

    const sync = DASHBOARD_NAV_GROUPS.find(group => group.id === 'sync');
    expect(sync?.defaultItemId).toBe('sync');
    expect(sync?.items.map(item => item.label)).toEqual(['数据同步', '下载任务', '备份与恢复']);
  });

  it('resolves old direct tab hashes to the correct group and item', () => {
    expect(resolveDashboardNavState('#tab-records')).toMatchObject({
      groupId: 'library',
      itemId: 'records',
      tabId: 'tab-records',
    });

    expect(resolveDashboardNavState('#tab-drive115-tasks')).toMatchObject({
      groupId: 'sync',
      itemId: 'drive115-tasks',
      tabId: 'tab-drive115-tasks',
    });

    expect(resolveDashboardNavState('#tab-backup')).toMatchObject({
      groupId: 'sync',
      itemId: 'backup',
      tabId: 'tab-backup',
    });

    expect(resolveDashboardNavState('#tab-insights')).toMatchObject({
      groupId: 'analysis',
      itemId: 'insights',
      tabId: 'tab-insights',
    });

    expect(resolveDashboardNavState('#tab-logs')).toMatchObject({
      groupId: 'analysis',
      itemId: 'logs',
      tabId: 'tab-logs',
    });
  });

  it('resolves media source hashes to the single media entry while keeping the source subpath', () => {
    expect(resolveDashboardNavState('#tab-media/emby')).toEqual({
      groupId: 'media',
      itemId: 'media-library',
      tabId: 'tab-media',
      subPath: 'emby',
    });

    expect(resolveDashboardNavState('#tab-media')).toEqual({
      groupId: 'media',
      itemId: 'media-library',
      tabId: 'tab-media',
    });

    expect(buildDashboardNavHash({ tabId: 'tab-media', subPath: 'jellyfin' })).toBe('#tab-media/jellyfin');
  });

  it('keeps settings subpage hashes under the settings group', () => {
    expect(resolveDashboardNavState('#tab-settings/drive115-settings')).toEqual({
      groupId: 'settings',
      itemId: 'settings-center',
      tabId: 'tab-settings',
      subPath: 'drive-settings/115',
    });
  });

  it('falls back to the home overview state for empty or unknown hashes', () => {
    expect(resolveDashboardNavState('')).toEqual(getDefaultNavState());
    expect(resolveDashboardNavState('#unknown-tab')).toEqual(getDefaultNavState());
  });
});

it('preserves download service deep links while retaining the old bare task route', () => {
  for (const hash of ['#tab-drive115-tasks', '#tab-drive115-tasks/115', '#tab-drive115-tasks/openlist']) {
    expect(buildDashboardNavHash(resolveDashboardNavState(hash))).toBe(hash);
  }
});

describe('来源资料页的入口撤下但路由仍可达', () => {
  const library = DASHBOARD_NAV_GROUPS.find(group => group.id === 'library');
  const sources = library?.items.find(item => item.id === 'sources');

  it('这一项标记为不在二级菜单出现', () => {
    expect(sources?.hidden).toBe(true);
  });

  it('默认落点不是它（撤下入口不等于把它变成默认）', () => {
    expect(library?.defaultItemId).not.toBe('sources');
    expect(getDefaultNavState().tabId).not.toBe('tab-sources');
  });

  it('直接写地址仍然进得去（新作品页与演员页的链接靠这条）', () => {
    const state = resolveDashboardNavState('#tab-sources/subscriptions');
    expect(state.tabId).toBe('tab-sources');
    expect(state.groupId).toBe('library');
    expect(buildDashboardNavHash(state)).toBe('#tab-sources/subscriptions');
  });

  it('清单与收藏那几段深链同样不受影响', () => {
    for (const path of ['lists/local', 'favorites', 'backup']) {
      expect(resolveDashboardNavState(`#tab-sources/${path}`).tabId).toBe('tab-sources');
    }
  });
});
