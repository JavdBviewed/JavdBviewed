/**
 * @file networkTestSettingsModel.test.ts
 * @description 线路管理设置模型测试
 * @module apps/dashboard/pages/settings/networkTest
 */
import { describe, expect, it } from 'vitest';
import {
  addRoute,
  applyNetworkTestFormToSettings,
  buildRouteListItems,
  DEFAULT_NETWORK_TEST_FORM,
  DEFAULT_ROUTES,
  deleteRoute,
  formatLastTestTime,
  formatLatencyLabel,
  getLatencyLevel,
  getPreferredUrl,
  getPriorityText,
  getProxyBaseUrl,
  mapSettingsToNetworkTestForm,
  resetDefaultRoutes,
  resetServiceRoutesToDefault,
  setPreferredRoute,
  setRouteAdapted,
  stampEditedJavdbRoutes,
  toggleRoute,
  validateNetworkTestForm,
} from './networkTestSettingsModel';

describe('networkTestSettingsModel', () => {
  it('defaults match legacy NetworkTestSettings and cover all site types', () => {
    expect(DEFAULT_NETWORK_TEST_FORM.githubEnabled).toBe(true);
    expect(DEFAULT_NETWORK_TEST_FORM.proxyService).toBe('ghproxy');
    expect(DEFAULT_NETWORK_TEST_FORM.routes.javdb.primary).toBe('https://javdb.com');
    expect(DEFAULT_ROUTES.javdb.alternatives.length).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_ROUTES.javdb.alternatives.some((r) => r.url === 'https://javdb575.com')).toBe(true);
    expect(DEFAULT_ROUTES.javbus.primary).toBe('https://www.javbus.com');
    expect(DEFAULT_ROUTES.missav.primary).toBe('https://missav.ws');
    expect(DEFAULT_ROUTES.missav.alternatives).toEqual([]);
  });

  it('maps empty settings to defaults', () => {
    const form = mapSettingsToNetworkTestForm(undefined);
    expect(form.githubEnabled).toBe(true);
    expect(form.proxyService).toBe('ghproxy');
    expect(form.routes.javdb.primary).toBe('https://javdb.com');
    expect(form.routes.missav.primary).toBe('https://missav.ws');
    expect(form.routes.missav.alternatives).toEqual([]);
    expect(form.routes.javdb.primaryAdapted).toBeUndefined();
  });

  it('maps stored networkAcceleration and routes', () => {
    const form = mapSettingsToNetworkTestForm({
      networkAcceleration: {
        github: {
          enabled: false,
          proxyService: 'jsdelivr',
          customProxyUrl: 'https://proxy.example/',
        },
      },
      routes: {
        javdb: {
          primary: 'https://javdb.com',
          primaryAdapted: false,
          preferredUrl: 'https://javdb570.com',
          updatedAt: 1234,
          alternatives: [
            {
              url: 'https://javdb570.com',
              enabled: true,
              adapted: 'yes',
              description: '备用',
              addedAt: 1,
            },
          ],
        },
        javbus: {
          primary: 'https://www.javbus.com',
          alternatives: [],
        },
        missav: {
          primary: 'https://missav.ws',
          alternatives: [
            { url: 'https://missav123.com', enabled: true, adapted: false, description: '镜像', addedAt: 9 },
          ],
        },
      },
    } as any);

    expect(form.githubEnabled).toBe(false);
    expect(form.proxyService).toBe('jsdelivr');
    expect(form.customProxyUrl).toBe('https://proxy.example/');
    expect(form.routes.javdb.preferredUrl).toBe('https://javdb570.com');
    expect(form.routes.javdb.updatedAt).toBe(1234);
    expect(form.routes.javdb.alternatives).toHaveLength(1);
    // 适配旗标：boolean 透传；非 boolean 脏值视为未显式设置（undefined → 自动判定为已适配）
    expect(form.routes.javdb.primaryAdapted).toBe(false);
    expect(form.routes.javdb.alternatives[0].adapted).toBeUndefined();
    expect(form.routes.missav.alternatives[0].adapted).toBe(false);
    expect((applyNetworkTestFormToSettings({} as any, form) as any).routes.javdb.updatedAt).toBe(1234);
    expect((applyNetworkTestFormToSettings({} as any, form) as any).routes.missav.alternatives[0].adapted).toBe(false);
  });

  it('legacy stored routes without missav segment normalize to defaults', () => {
    const form = mapSettingsToNetworkTestForm({
      routes: { javdb: { primary: 'https://javdb.com', alternatives: [] }, javbus: { primary: 'https://www.javbus.com', alternatives: [] } },
    } as any);
    expect(form.routes.missav.primary).toBe('https://missav.ws');
    expect(form.routes.missav.alternatives).toEqual([]);
  });

  it('timestamps real JavDB edits monotonically and leaves JavBus unchanged', () => {
    const previous = { ...DEFAULT_ROUTES, javdb: { ...DEFAULT_ROUTES.javdb, updatedAt: 2000 } };
    const edited = { ...previous, javdb: { ...previous.javdb, preferredUrl: 'https://javdb575.com' } };
    const result = stampEditedJavdbRoutes(previous, edited, 1500);
    expect(result.javdb.updatedAt).toBe(2001);
    expect(result.javbus).toEqual(previous.javbus);
    expect(stampEditedJavdbRoutes(previous, previous, 4000).javdb.updatedAt).toBe(2000);
  });

  it('saving unrelated settings preserves a newer route pulled while the form was open', () => {
    const current = { routes: { javdb: { ...DEFAULT_ROUTES.javdb, preferredUrl: 'https://javdb580.com', updatedAt: 3000 }, javbus: DEFAULT_ROUTES.javbus } } as any;
    const form = { ...DEFAULT_NETWORK_TEST_FORM, routes: { ...DEFAULT_ROUTES, javdb: { ...DEFAULT_ROUTES.javdb, preferredUrl: 'https://javdb575.com', updatedAt: 1000 } }, githubEnabled: false };
    expect((applyNetworkTestFormToSettings(current, form) as any).routes.javdb.preferredUrl).toBe('https://javdb580.com');
  });

  it('applies form into networkAcceleration and routes', () => {
    const next = applyNetworkTestFormToSettings({} as any, {
      ...DEFAULT_NETWORK_TEST_FORM,
      githubEnabled: false,
      proxyService: 'custom',
      customProxyUrl: 'https://my-proxy/',
    });
    expect((next as any).networkAcceleration.github.enabled).toBe(false);
    expect((next as any).networkAcceleration.github.proxyService).toBe('custom');
    expect((next as any).routes.javdb.primary).toBe('https://javdb.com');
  });

  it('resolves proxy base urls', () => {
    expect(getProxyBaseUrl('ghproxy', '')).toBe('https://ghproxy.com/');
    expect(getProxyBaseUrl('custom', 'https://x/')).toBe('https://x/');
  });

  it('builds route list with preferred first', () => {
    const routes = {
      primary: 'https://javdb.com',
      preferredUrl: 'https://alt.com',
      alternatives: [
        { url: 'https://alt.com', enabled: true, description: 'A', addedAt: 1 },
        { url: 'https://other.com', enabled: false, description: 'B', addedAt: 2 },
      ],
    };
    const items = buildRouteListItems(routes);
    expect(items[0].url).toBe('https://alt.com');
    expect(getPreferredUrl(routes)).toBe('https://alt.com');
  });

  it('adds / toggles / prefers / deletes routes', () => {
    let routes = DEFAULT_ROUTES;
    const added = addRoute(routes, 'javdb', 'https://new-route.example', '新线路');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    routes = added.routes;
    expect(routes.javdb.alternatives.some((r) => r.url === 'https://new-route.example')).toBe(
      true,
    );

    const dup = addRoute(routes, 'javdb', 'https://javdb.com', '');
    expect(dup.ok).toBe(false);

    const invalid = addRoute(routes, 'javdb', 'not-a-url', '');
    expect(invalid.ok).toBe(false);

    const toggled = toggleRoute(routes, 'javdb', 'https://new-route.example', false);
    expect(toggled?.javdb.alternatives.find((r) => r.url === 'https://new-route.example')?.enabled).toBe(
      false,
    );

    const preferred = setPreferredRoute(routes, 'javdb', 'https://new-route.example');
    expect(preferred.javdb.preferredUrl).toBe('https://new-route.example');

    const deleted = deleteRoute(preferred, 'javdb', 'https://new-route.example');
    expect(
      deleted?.javdb.alternatives.some((r) => r.url === 'https://new-route.example'),
    ).toBe(false);
  });

  it('routes CRUD is site-type scoped (javbus/missav do not touch javdb)', () => {
    const added = addRoute(DEFAULT_ROUTES, 'missav', 'https://missav123.com', 'MissAV 备用');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.routes.missav.alternatives.some((r) => r.url === 'https://missav123.com')).toBe(true);
    expect(added.routes.javdb.alternatives).toHaveLength(DEFAULT_ROUTES.javdb.alternatives.length);

    const preferred = setPreferredRoute(DEFAULT_ROUTES, 'javbus', 'https://www.javbus.com');
    expect(preferred.javbus.preferredUrl).toBe('https://www.javbus.com');
    expect(preferred.javdb.preferredUrl).toBeUndefined();
  });

  it('setRouteAdapted writes primary flag and alternative flag', () => {
    const primaryOff = setRouteAdapted(DEFAULT_ROUTES, 'javdb', DEFAULT_ROUTES.javdb.primary, false);
    expect(primaryOff?.javdb.primaryAdapted).toBe(false);
    expect(primaryOff?.javdb.alternatives.every((r) => r.adapted === undefined)).toBe(true);

    const alt = DEFAULT_ROUTES.javdb.alternatives[0].url;
    const altOff = setRouteAdapted(DEFAULT_ROUTES, 'javdb', alt, false);
    expect(altOff?.javdb.primaryAdapted).toBeUndefined();
    expect(altOff?.javdb.alternatives.find((r) => r.url === alt)?.adapted).toBe(false);

    expect(setRouteAdapted(DEFAULT_ROUTES, 'javdb', 'https://ghost.example', false)).toBeNull();
  });

  it('buildRouteListItems reports adapted=true by default and false when flagged', () => {
    const items = buildRouteListItems(DEFAULT_ROUTES.javdb, 'javdb');
    expect(items.every((r) => r.adapted === true)).toBe(true);
    expect(items[0].siteType).toBe('javdb');
    expect(items[0].isPrimary).toBe(true);

    const flagged = setRouteAdapted(DEFAULT_ROUTES, 'javdb', DEFAULT_ROUTES.javdb.primary, false);
    if (!flagged) return;
    const items2 = buildRouteListItems(flagged.javdb, 'javdb');
    expect(items2.find((r) => r.isPrimary)?.adapted).toBe(false);
  });

  it('resets default routes', () => {
    const reset = resetDefaultRoutes();
    expect(reset.javdb.primary).toBe('https://javdb.com');
    expect(reset.javdb.alternatives).toHaveLength(2);
    expect(reset.javdb.alternatives[0].url).toBe('https://javdb570.com');
    expect(reset.javdb.alternatives[1].url).toBe('https://javdb575.com');
    expect(reset.missav.primary).toBe('https://missav.ws');
  });

  it('resetServiceRoutesToDefault only replaces the given site type', () => {
    const customized = addRoute(DEFAULT_ROUTES, 'missav', 'https://missav123.com', '自定义');
    if (!customized.ok) return;
    const reset = resetServiceRoutesToDefault(customized.routes, 'javdb');
    expect(reset.missav.alternatives.some((r) => r.url === 'https://missav123.com')).toBe(true);
    expect(reset.javdb.alternatives).toHaveLength(2);
    expect(reset.javdb.alternatives[0].addedAt).toBeGreaterThan(0);
  });

  it('latency helpers', () => {
    // 2026-11-16 分级口径：≤450 ok / 450~1000 slow（仍可用）/ >1000 或失败哨兵 down
    expect(getLatencyLevel(-1)).toBe('down');
    expect(getLatencyLevel(100)).toBe('ok');
    expect(getLatencyLevel(450)).toBe('ok');
    expect(getLatencyLevel(451)).toBe('slow');
    expect(getLatencyLevel(472)).toBe('slow');
    expect(getLatencyLevel(800)).toBe('slow');
    expect(getLatencyLevel(1000)).toBe('slow');
    expect(getLatencyLevel(1001)).toBe('down');
    expect(getLatencyLevel(1500)).toBe('down');
    expect(formatLatencyLabel(-1)).toBe('不可用');
    expect(formatLatencyLabel(42)).toBe('耗时 42ms');
    expect(formatLatencyLabel(472)).toBe('耗时 472ms');
    expect(formatLatencyLabel(1677)).toBe('耗时 1677ms');
    expect(getPriorityText('high')).toBe('高');
  });

  it('formats last test time', () => {
    expect(formatLastTestTime(null)).toBe('从未');
    expect(formatLastTestTime(new Date().toISOString())).toBe('刚刚');
  });

  it('validates custom proxy when enabled', () => {
    expect(validateNetworkTestForm(DEFAULT_NETWORK_TEST_FORM).isValid).toBe(true);
    const bad = validateNetworkTestForm({
      ...DEFAULT_NETWORK_TEST_FORM,
      proxyService: 'custom',
      customProxyUrl: '',
    });
    expect(bad.isValid).toBe(false);
  });
});
