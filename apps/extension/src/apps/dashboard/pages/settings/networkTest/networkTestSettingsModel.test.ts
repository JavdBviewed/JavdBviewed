/**
 * @file networkTestSettingsModel.test.ts
 * @description 线路管理设置模型测试
 * @module apps/dashboard/pages/settings/networkTest
 */
import { describe, expect, it } from 'vitest';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from '../../../../../shared/siteLines';
import { createDefaultRouteSettings } from '../../../../../features/routeManagement/defaultRoutes';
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

/** 按键名排序的序列化：用来做「逐字节不变」的比较，不受对象键顺序影响 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 站点表登记的出厂线路（URL + 说明），比较时不看运行时字段 */
function tableLineShape(siteType: (typeof SITE_LINE_TYPES)[number]): { primary: string; alternatives: string[] } {
  const meta = SITE_LINE_TYPE_META[siteType];
  return {
    primary: meta.defaultPrimary,
    alternatives: meta.defaultAlternatives.map((line) => `${line.url}|${line.description}`),
  };
}

describe('networkTestSettingsModel', () => {
  it('defaults are derived from the site table and cover all site types', () => {
    expect(DEFAULT_NETWORK_TEST_FORM.githubEnabled).toBe(true);
    expect(DEFAULT_NETWORK_TEST_FORM.proxyService).toBe('ghproxy');
    expect(DEFAULT_NETWORK_TEST_FORM.routes.javdb.primary).toBe('https://javdb.com');
    expect(DEFAULT_ROUTES.javdb.alternatives.length).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_ROUTES.javdb.alternatives.some((r) => r.url === 'https://javdb575.com')).toBe(true);
    expect(DEFAULT_ROUTES.javbus.primary).toBe('https://www.javbus.com');
    expect(DEFAULT_ROUTES.missav.primary).toBe('https://missav.ws');
    expect(DEFAULT_ROUTES.missav.alternatives).toEqual([]);
    // 12-04 收口：默认线路不再各处手抄，站点表登记的每一站都派生出来（新增站点自动带上）
    for (const siteType of SITE_LINE_TYPES) {
      expect({
        primary: DEFAULT_ROUTES[siteType].primary,
        alternatives: DEFAULT_ROUTES[siteType].alternatives.map((r) => `${r.url}|${r.description}`),
      }).toEqual(tableLineShape(siteType));
    }
    expect(Object.keys(DEFAULT_ROUTES).sort()).toEqual([...SITE_LINE_TYPES].sort());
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
            { url: 'https://missav.ai', enabled: true, adapted: false, description: '镜像', addedAt: 9 },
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
    const added = addRoute(DEFAULT_ROUTES, 'missav', 'https://missav.ai', 'MissAV 备用');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.routes.missav.alternatives.some((r) => r.url === 'https://missav.ai')).toBe(true);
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

  it('resets default routes to the same factory lines as the defaults', () => {
    const reset = resetDefaultRoutes();
    expect(reset.javdb.primary).toBe('https://javdb.com');
    // 改前的真相：恢复默认只给两条（首条说明写成「备用线路」），与出厂默认的三条不一致。
    // 收口后恢复出来的就是站点表登记的那三条，条数与说明文字都跟出厂值一样。
    expect(reset.javdb.alternatives.map((r) => r.url)).toEqual([
      'https://javdb570.com',
      'https://javdb575.com',
      'https://javdb36.com',
    ]);
    expect(reset.javdb.alternatives.map((r) => r.description)).toEqual(['备用线路1', '备用线路2', '备用线路3']);
    expect(reset.javbus.alternatives.map((r) => r.url)).toEqual([
      'https://www.seejav.cyou',
      'https://www.busjav.cyou',
      'https://www.fanbus.cyou',
    ]);
    expect(reset.missav.primary).toBe('https://missav.ws');
    expect(reset.missav.alternatives).toEqual([]);
    for (const siteType of SITE_LINE_TYPES) {
      // addedAt 是运行时字段：恢复默认时必须重新计时，不能带出 0
      expect(reset[siteType].alternatives.every((r) => r.addedAt > 0), siteType).toBe(true);
    }
  });

  it('resetServiceRoutesToDefault only replaces the given site type', () => {
    const customized = addRoute(DEFAULT_ROUTES, 'missav', 'https://missav.ai', '自定义');
    if (!customized.ok) return;
    const reset = resetServiceRoutesToDefault(customized.routes, 'javdb');
    expect(reset.missav.alternatives.some((r) => r.url === 'https://missav.ai')).toBe(true);
    expect(reset.javdb.alternatives).toHaveLength(SITE_LINE_TYPE_META.javdb.defaultAlternatives.length);
    expect(reset.javdb.alternatives[0].addedAt).toBeGreaterThan(0);
    // 其它站点段一个字都不动：逐站比对该段的规范序列化
    for (const siteType of SITE_LINE_TYPES) {
      if (siteType === 'javdb') continue;
      expect(canonical(reset[siteType]), siteType).toBe(canonical(customized.routes[siteType]));
    }
  });

  it('page defaults, factory settings and reset all come from one place', () => {
    const factory = createDefaultRouteSettings(0);
    for (const siteType of SITE_LINE_TYPES) {
      expect(canonical(DEFAULT_ROUTES[siteType]), siteType).toBe(canonical(factory[siteType]));
      const reset = resetServiceRoutesToDefault(DEFAULT_ROUTES, siteType);
      expect(
        reset[siteType].alternatives.map((r) => `${r.url}|${r.description}|${r.enabled}`),
        siteType,
      ).toEqual(factory[siteType].alternatives.map((r) => `${r.url}|${r.description}|${r.enabled}`));
    }
  });

  it('stored routes are read back unchanged, byte for byte', () => {
    // 用户已经配好的线路：含用户自加的两条、被停用的、被关掉适配的、以及只有本页认识的额外字段
    const stored = {
      javdb: {
        primary: 'https://mirror-user.example',
        primaryAdapted: false,
        preferredUrl: 'https://alt-user.example',
        updatedAt: 1760000000000,
        alternatives: [
          { url: 'https://alt-user.example', enabled: false, adapted: true, description: '我自己的', addedAt: 1750000000001 },
          { url: 'https://javdb570.com', enabled: true, adapted: false, description: '出厂域但被我关了适配', addedAt: 1750000000002 },
        ],
      },
      javbus: {
        primary: 'https://bus-user.example',
        alternatives: [
          { url: 'https://www.seejav.cyou', enabled: true, description: '保留着的那条', addedAt: 1750000000003 },
        ],
      },
      missav: {
        primary: 'https://missav.ws',
        alternatives: [],
      },
      avmoo: {
        primary: 'https://avmoo.shop',
        alternatives: [],
      },
      javlibrary: {
        primary: 'https://www.javlibrary.com',
        alternatives: [],
      },
    };
    const form = mapSettingsToNetworkTestForm({ routes: stored } as any);
    // 逐字节不变：五站段的规范序列化与存储里的一模一样，
    // 出厂默认一条都没混进来（JavDB 只有一条 570 且适配被关，用户自己删掉的那些没被补回来）
    for (const siteType of SITE_LINE_TYPES) {
      expect(canonical(form.routes[siteType]), siteType).toBe(canonical(stored[siteType]));
    }
    expect(form.routes.javdb.alternatives).toHaveLength(2);
    expect(form.routes.javdb.alternatives[1].adapted).toBe(false);
    expect(form.routes.javbus.alternatives).toHaveLength(1);
    expect(form.routes.missav.alternatives).toEqual([]);
  });

  it('only missing site segments fall back to the derived defaults', () => {
    const storedUserJavdb = {
      primary: 'https://mirror-user.example',
      alternatives: [{ url: 'https://alt-user.example', enabled: true, description: '用户自加', addedAt: 1750000000009 }],
    };
    const form = mapSettingsToNetworkTestForm({ routes: { javdb: storedUserJavdb } } as any);
    // 已有那一站原样读出
    expect(canonical(form.routes.javdb)).toBe(canonical(storedUserJavdb));
    // 缺的两站才用派生默认填
    for (const siteType of ['javbus', 'missav'] as const) {
      expect(
        form.routes[siteType].alternatives.map((r) => `${r.url}|${r.description}`),
        siteType,
      ).toEqual(SITE_LINE_TYPE_META[siteType].defaultAlternatives.map((l) => `${l.url}|${l.description}`));
    }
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
