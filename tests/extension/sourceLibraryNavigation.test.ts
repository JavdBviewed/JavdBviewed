/** @file sourceLibraryNavigation.test.ts @description 来源资料入口的导航与外壳接线 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAV_GROUPS, resolveDashboardNavState } from '../../apps/extension/src/dashboard/tabs/navModel';
import { DASHBOARD_TAB_CONTENT_IDS } from '../../apps/extension/src/dashboard/tabs/tabContentIds';

describe('source library dashboard wiring', () => {
  it('exposes a separate information-library entry and stable content host', () => {
    const library = DASHBOARD_NAV_GROUPS.find(group => group.id === 'library');
    const sourcesItem = library?.items.find(item => item.id === 'sources');
    expect(sourcesItem).toMatchObject({ id: 'sources', label: '来源资料', tabId: 'tab-sources' });
    // 12-06 按用户要求撤下二级菜单里的入口：条目仍在（直达与深链照旧），只是不再渲染成按钮。
    expect(sourcesItem?.hidden).toBe(true);
    expect(DASHBOARD_TAB_CONTENT_IDS).toContain('tab-sources');
    expect(resolveDashboardNavState('#tab-sources')).toMatchObject({ groupId: 'library', itemId: 'sources', tabId: 'tab-sources' });
  });
});
