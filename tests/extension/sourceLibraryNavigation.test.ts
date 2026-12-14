/**
 * @file sourceLibraryNavigation.test.ts
 * @description 来源资料页删除后的外壳接线：导航里没有它，旧地址逐条转发到新家
 * @module tests/extension
 *
 * 12-07 这页整页删除。原先这一份钉的是"入口撤下但外壳与路由仍可达"
 * （导航条目 `hidden: true`、`DASHBOARD_TAB_CONTENT_IDS` 含 `tab-sources`、
 * 直接写地址仍解析到本页）。三样都随页作废，这里改成钉新家：
 * 条目与外壳容器都不许存在，旧地址必须解析到该功能实际搬去的页面。
 */
import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAV_GROUPS, buildDashboardNavHash, resolveDashboardNavState } from '../../apps/extension/src/dashboard/tabs/navModel';
import { DASHBOARD_TAB_CONTENT_IDS } from '../../apps/extension/src/dashboard/tabs/tabContentIds';

describe('来源资料页删除后的导航与外壳接线', () => {
  it('导航里没有来源资料这一项，也没有隐藏占位', () => {
    for (const group of DASHBOARD_NAV_GROUPS) {
      expect(group.items.map(item => item.tabId)).not.toContain('tab-sources');
      expect(group.items.map(item => item.id)).not.toContain('sources');
    }
  });

  it('外壳容器名单里没有它（别再给一个没人挂的 div）', () => {
    expect(DASHBOARD_TAB_CONTENT_IDS).not.toContain('tab-sources');
  });

  it.each([
    ['#tab-sources', 'tab-records'],
    ['#tab-sources/favorites', 'tab-lists'],
    ['#tab-sources/backup', 'tab-backup'],
    ['#tab-sources/subscriptions', 'tab-actors'],
    ['#tab-sources/discoveries', 'tab-new-works'],
    ['#tab-sources/lists/one', 'tab-lists'],
  ])('旧地址 %s 显式落到 %s，不落回首页', (hash, tabId) => {
    const state = resolveDashboardNavState(hash);
    expect(state.tabId).toBe(tabId);
    expect(buildDashboardNavHash(state)).not.toContain('tab-sources');
  });

  it('清单深链把同一份清单标识带到收藏中心的对应地址上', () => {
    const encoded = encodeURIComponent('local/作品');
    expect(buildDashboardNavHash(resolveDashboardNavState('#tab-sources/lists/' + encoded)))
      .toBe('#tab-info-lists/sites/' + encoded);
  });

  // 12-07 同日补回各站的拓展收藏之后，旧收藏汇总地址的家从番号库改成收藏中心那一类。
  // 这条是改准：删页时它没有落点才就近指番号库，现在有家了就该指到家，书签不再停在没清单的页面。
  it('旧收藏汇总地址落到收藏中心的「各站收藏」', () => {
    const state = resolveDashboardNavState('#tab-sources/favorites');
    expect(state.tabId).toBe('tab-lists');
    expect(buildDashboardNavHash(state)).toBe('#tab-info-lists/favorites');
  });
});
