/**
 * @file navModel.test.ts
 * @description Dashboard 9C 导航模型测试
 * @module dashboard/tabs
 */
import { describe, expect, it } from 'vitest';

import { canonicalTabHash } from '../../shared/utils/tabUrlSlugs';
import {
  DASHBOARD_NAV_GROUPS,
  buildDashboardNavHash,
  getDefaultNavState,
  resolveDashboardNavState,
} from './navModel';

describe('Dashboard 9C navigation model', () => {
  // 12-07：「来源资料」页整页删除。原先这一组钉的是"旧地址原样往返"（页面还在，
  // 地址就得留在自己身上）。页面没了，往返保持就不再是正确行为——这里改成钉"显式转发到新家"：
  // 每条旧地址都必须解析到该功能实际搬去的页面，回写出来的地址是新家而不是旧地址，
  // 且不许悄悄落回首页。范围是收紧不是放宽：旧地址一个都不许剩下。
  it.each([
    ['subscriptions', 'tab-actors', '#tab-info-actors'],
    ['discoveries', 'tab-new-works', '#tab-info-new-works'],
    ['backup', 'tab-backup', '#tab-tasks-backup'],
  ])('旧地址 #tab-sources/%s 转发到 %s', (view, tabId, canonicalHash) => {
    const state = resolveDashboardNavState('#tab-sources/' + view);
    expect(state.tabId).toBe(tabId);
    expect(state.tabId).not.toBe('tab-home');
    expect(buildDashboardNavHash(state)).toBe(canonicalHash);
  });
  // 12-07 同日：各站的拓展收藏补回收藏中心之后，#tab-sources/favorites 的家不再是番号库。
  // 这条是改准不是放宽：转发目标从"就近落在番号库"换成"落在真有收藏清单的那一类"。
  it('旧收藏汇总地址落到收藏中心的「各站收藏」，不落番号库', () => {
    const state = resolveDashboardNavState('#tab-sources/favorites');
    expect(state.tabId).toBe('tab-lists');
    expect(buildDashboardNavHash(state)).toBe('#tab-info-lists/favorites');
    expect(buildDashboardNavHash(state)).not.toBe('#tab-info-records');
  });
  it('裸的 #tab-sources 也转发到番号库，不落回首页', () => {
    const state = resolveDashboardNavState('#tab-sources');
    expect(state.tabId).toBe('tab-records');
    expect(buildDashboardNavHash(state)).toBe('#tab-info-records');
  });
  it('旧清单深链带着同一份清单标识转到收藏中心，坏标识只转到收藏中心本身', () => {
    const encoded = encodeURIComponent('local/作品');
    const state = resolveDashboardNavState('#tab-sources/lists/' + encoded);
    expect(state.tabId).toBe('tab-lists');
    expect(buildDashboardNavHash(state)).toBe('#tab-info-lists/sites/' + encoded);
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-sources/lists/%00'))).toBe('#tab-info-lists/sites');
  });
  it('没列进转发表的旧地址同样落到番号库，不静默回首页', () => {
    const state = resolveDashboardNavState('#tab-sources/whatever');
    expect(state.tabId).toBe('tab-records');
  });
  // 12-06：清单混看搬到收藏中心后，"看这一站的清单里有哪些片"的可恢复地址落在 #tab-lists/sites/<清单>。
  // 地址回写会把不带子路径的状态削成 #tab-lists，刷新就丢掉这一类——所以这里钉住往返。
  it('preserves the collection-center by-site list route and keeps other subtabs un routed', () => {
    const hash = '#tab-info-lists/sites/' + encodeURIComponent('local/作品');
    const state = resolveDashboardNavState(hash);
    expect(state.tabId).toBe('tab-lists');
    expect(state.subPath).toBe('sites/' + encodeURIComponent('local/作品'));
    expect(buildDashboardNavHash(state)).toBe(hash);
    // 12-07 补回「各站收藏」：这一类的地址同样要能往返保持，刷新后仍停在收藏清单上。
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-info-lists/favorites'))).toBe('#tab-info-lists/favorites');
    expect(resolveDashboardNavState('#tab-info-lists/favorites').subPath).toBe('favorites');
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-info-lists'))).toBe('#tab-info-lists');
    // 其余分类不写地址（与搬到之前一致）：点了不改变可恢复位置，就不会出现"刷新回到按站点"的错觉。
    expect(resolveDashboardNavState('#tab-info-lists/series').subPath).toBeUndefined();
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-info-lists/sites/%00'))).toBe('#tab-info-lists');
    // 改造前的锚点（收藏中心的 tabId 当过地址）进来的结果必须和新锚点完全一致。
    for (const legacy of ['#tab-lists', '#tab-lists/favorites', '#tab-lists/sites/' + encodeURIComponent('local/作品')]) {
      expect(resolveDashboardNavState(legacy)).toEqual(resolveDashboardNavState(canonicalTabHash(legacy)));
    }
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

  it('resolves the log center deep link with query parameters to the logs tab', () => {
    const state = resolveDashboardNavState('#tab-reports-logs?category=SYNC&query=%E5%90%8C%E6%AD%A5&source=GENERAL&level=ERROR');
    expect(state.tabId).toBe('tab-logs');
    expect(state.groupId).toBeTruthy();
    expect(resolveDashboardNavState('#tab-logs?category=SYNC').tabId).toBe('tab-logs');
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
      '演员库',
      '新作品',
      '收藏中心',
      '回收站',
    ]);

    const analysis = DASHBOARD_NAV_GROUPS.find(group => group.id === 'analysis');
    expect(analysis?.items.map(item => item.label)).toEqual(['报告', '日志']);

    const sync = DASHBOARD_NAV_GROUPS.find(group => group.id === 'sync');
    expect(sync?.defaultItemId).toBe('sync');
    expect(sync?.items.map(item => item.label)).toEqual(['数据同步', '下载任务', '备份与恢复', '识图']);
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

    expect(buildDashboardNavHash({ tabId: 'tab-media', subPath: 'jellyfin' })).toBe('#tab-media-library/jellyfin');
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

it('旧下载任务深链改成 tab-tasks-115 并保留分类，裸地址仍有落点', () => {
  for (const [legacy, canonical] of [
    ['#tab-drive115-tasks', '#tab-tasks-115'],
    ['#tab-drive115-tasks/115', '#tab-tasks-115/115'],
    ['#tab-drive115-tasks/openlist', '#tab-tasks-115/openlist'],
  ]) {
    expect(buildDashboardNavHash(resolveDashboardNavState(legacy))).toBe(canonical);
    // 新锚点自己也要能往返，刷新不掉分类。
    expect(buildDashboardNavHash(resolveDashboardNavState(canonical))).toBe(canonical);
  }
});

describe('来源资料页已从导航与路由里删除', () => {
  const library = DASHBOARD_NAV_GROUPS.find(group => group.id === 'library');

  it('导航里不再有这样一项，也没有任何 hidden 占位', () => {
    expect(library?.items.some(item => item.id === 'sources' || item.tabId === 'tab-sources')).toBe(false);
    expect(library?.items.filter(item => item.hidden).length).toBe(0);
  });

  it('默认落点与任何分组的直达项都不是它', () => {
    expect(getDefaultNavState().tabId).not.toBe('tab-sources');
    for (const group of DASHBOARD_NAV_GROUPS) {
      expect(group.items.map(item => item.tabId)).not.toContain('tab-sources');
    }
  });

  it('旧地址解析结果是"新家"而不是原页（这族断言由往返保持改成转发，12-07）', () => {
    for (const path of ['subscriptions', 'discoveries', 'lists/local', 'favorites', 'backup', '']) {
      expect(resolveDashboardNavState(`#tab-sources/${path}`.replace(/\/$/, '')).tabId).not.toBe('tab-sources');
    }
  });
});
