/** @file sourceLibraryNavigation.test.ts @description 来源资料入口的导航与外壳接线 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAV_GROUPS, resolveDashboardNavState } from '../../apps/extension/src/dashboard/tabs/navModel';
import { DASHBOARD_TAB_CONTENT_IDS } from '../../apps/extension/src/dashboard/tabs/tabContentIds';

describe('source library dashboard wiring', () => {
  it('exposes a separate information-library entry and stable content host', () => {
    const library = DASHBOARD_NAV_GROUPS.find(group => group.id === 'library');
    expect(library?.items).toContainEqual({ id: 'sources', label: '来源资料', tabId: 'tab-sources' });
    expect(DASHBOARD_TAB_CONTENT_IDS).toContain('tab-sources');
    expect(resolveDashboardNavState('#tab-sources')).toMatchObject({ groupId: 'library', itemId: 'sources', tabId: 'tab-sources' });
  });
});
