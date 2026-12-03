/**
 * @file routeManagerSiteRoster.test.ts
 * @description 云端下发线路按站点表收发合并落盘：老形状（缺 missav 段）不炸、不覆盖用户已配线路
 * @module tests/extension
 *
 * 背景：远程线路的接口形状与转换、合并、落盘三处都只写了 javdb / javbus 两站，
 * missav 拿不到云端下发的线路。现在这三处都按站点线路表遍历。
 *
 * 只用假线路地址（*.example）与假配置，不发真实请求。
 */
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getChromeStorageSnapshot, setChromeStorage } from '../setup/chrome';

/** 装好服务端地址缓存，让 checkAndUpdateRoutes 走 /v1/config 这条路。 */
async function primeServerEndpoint(): Promise<void> {
  const { SERVER_ENDPOINT_STATE_KEY } = await import('../../apps/extension/src/platform/network');
  setChromeStorage({
    [SERVER_ENDPOINT_STATE_KEY]: {
      apiBaseUrl: 'https://resolved-api.example',
      updatedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    },
  });
}

function stubConfigFetch(routes: unknown): void {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      schemaVersion: 1,
      updatedAt: '2026-12-01T00:00:00.000Z',
      routes,
      announcements: [],
      updatePolicy: { latestVersion: '1.20.2', minimumVersion: '1.18.0' },
      featureFlags: { remoteRoutesEnabled: true },
    }),
  }));
}

describe('云端线路按站点表收发', () => {
  it('服务端带了 missav 时，missav 也收得到并落盘，两站行为不变', async () => {
    stubConfigFetch({
      javdb: { primary: 'https://javdb.example', alternatives: [{ url: 'https://javdb-server.example', status: 'active', description: 'server javdb' }] },
      javbus: { primary: 'https://www.javbus.example', alternatives: [] },
      missav: { primary: 'https://missav-server.example', alternatives: [{ url: 'https://missav-alt.example', status: 'active', description: 'server missav' }] },
    });
    setChromeStorage({ settings: { ...DEFAULT_SETTINGS } });
    await primeServerEndpoint();

    const { RouteManager } = await import('../../apps/extension/src/features/routeManagement');
    await expect(RouteManager.getInstance().checkAndUpdateRoutes(true)).resolves.toBe(true);

    const routes = getChromeStorageSnapshot().settings.routes;
    expect(routes.missav.primary).toBe('https://missav-server.example');
    expect(routes.missav.alternatives).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: 'https://missav-alt.example', enabled: true, description: 'server missav' }),
    ]));
    expect(routes.javdb.primary).toBe('https://javdb.example');
    expect(routes.javbus.primary).toBe('https://www.javbus.example');
  });

  it('老形状配置（routes 里没有 missav 段）：不炸，并按默认线路表给出正确默认', async () => {
    const legacyRoutes = {
      javdb: { ...(DEFAULT_SETTINGS as any).routes.javdb, preferredUrl: 'https://javdb570.com' },
      javbus: { ...(DEFAULT_SETTINGS as any).routes.javbus },
    };
    expect(legacyRoutes.missav).toBeUndefined();
    stubConfigFetch({
      javdb: { primary: 'https://javdb.example', alternatives: [] },
      javbus: { primary: 'https://www.javbus.example', alternatives: [] },
      missav: { primary: 'https://missav-server.example', alternatives: [] },
    });
    setChromeStorage({ settings: { ...(DEFAULT_SETTINGS as any), routes: legacyRoutes } });
    await primeServerEndpoint();

    const { RouteManager } = await import('../../apps/extension/src/features/routeManagement');
    const manager = RouteManager.getInstance();

    // 合并前先读一次：老形状缺 missav 段也不能炸，按默认线路表给出主线路
    await expect(manager.getCurrentRoute('missav')).resolves.toBe('https://missav.ws');
    expect(await manager.getAllEnabledRoutes('missav')).toEqual(['https://missav.ws']);

    await expect(manager.checkAndUpdateRoutes(true)).resolves.toBe(true);
    manager.clearCache();

    const missav = getChromeStorageSnapshot().settings.routes.missav;
    expect(missav.primary).toBe('https://missav-server.example');
    // 老 javdb 段里的用户首选线路照旧保留
    expect(getChromeStorageSnapshot().settings.routes.javdb.preferredUrl).toBe('https://javdb570.com');
  });

  it('服务端没给 missav 这一格时，不动用户已配的 missav 线路（缺段不等于空表）', async () => {
    stubConfigFetch({
      javdb: { primary: 'https://javdb.example', alternatives: [] },
      javbus: { primary: 'https://www.javbus.example', alternatives: [] },
    });
    setChromeStorage({
      settings: {
        ...(DEFAULT_SETTINGS as any),
        routes: {
          ...(DEFAULT_SETTINGS as any).routes,
          missav: {
            primary: 'https://missav-user.example',
            alternatives: [{ url: 'https://missav-user-2.example', enabled: true, description: '用户自配', addedAt: 1 }],
          },
        },
      },
    });
    await primeServerEndpoint();

    const { RouteManager } = await import('../../apps/extension/src/features/routeManagement');
    const manager = RouteManager.getInstance();
    await manager.checkAndUpdateRoutes(true);
    manager.clearCache();

    const routes = getChromeStorageSnapshot().settings.routes;
    expect(routes.missav.primary).toBe('https://missav-user.example');
    expect(routes.missav.alternatives).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: 'https://missav-user-2.example', enabled: true }),
    ]));
    await expect(manager.getCurrentRoute('missav')).resolves.toBe('https://missav-user.example');
  });

  it('missav 的用户自定义线路与云端线路合并时都保住，同 URL 保留用户的适配覆盖', async () => {
    stubConfigFetch({
      javdb: { primary: 'https://javdb.example', alternatives: [] },
      javbus: { primary: 'https://www.javbus.example', alternatives: [] },
      missav: {
        primary: 'https://missav.ws',
        alternatives: [{ url: 'https://missav-shared.example', status: 'active', description: '云端线路', addedAt: '2026-01-01T00:00:00.000Z' }],
      },
    });
    setChromeStorage({
      settings: {
        ...(DEFAULT_SETTINGS as any),
        routes: {
          ...(DEFAULT_SETTINGS as any).routes,
          missav: {
            primary: 'https://missav.ws',
            alternatives: [
              { url: 'https://missav-shared.example', enabled: true, adapted: false, addedAt: 123 },
              { url: 'https://missav-only-user.example', enabled: true, description: '用户自配', addedAt: 456 },
            ],
          },
        },
      },
    });
    await primeServerEndpoint();

    const { RouteManager } = await import('../../apps/extension/src/features/routeManagement');
    await RouteManager.getInstance().checkAndUpdateRoutes(true);

    const alternatives = getChromeStorageSnapshot().settings.routes.missav.alternatives;
    expect(alternatives).toEqual(expect.arrayContaining([
      // 同 URL：云端描述，但保留用户的适配覆盖与 addedAt
      expect.objectContaining({ url: 'https://missav-shared.example', adapted: false, addedAt: 123, description: '云端线路' }),
      // 用户独有的一条不少
      expect.objectContaining({ url: 'https://missav-only-user.example', enabled: true }),
    ]));
  });

  it('missav 的线路读路径可用（启用/停用都能正确算出来）', async () => {
    setChromeStorage({
      settings: {
        ...(DEFAULT_SETTINGS as any),
        routes: {
          ...(DEFAULT_SETTINGS as any).routes,
          missav: {
            primary: 'https://missav-a.example',
            alternatives: [
              { url: 'https://missav-b.example', enabled: true },
              { url: 'https://missav-c.example', enabled: false },
            ],
          },
        },
      },
    });

    const { RouteManager } = await import('../../apps/extension/src/features/routeManagement');
    const manager = RouteManager.getInstance();

    expect(await manager.getAllEnabledRoutes('missav')).toEqual([
      'https://missav-a.example',
      'https://missav-b.example',
    ]);
    await expect(manager.getCurrentRoute('missav')).resolves.toBe('https://missav-a.example');
  });
});
