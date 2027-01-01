/**
 * @file lineHealth.test.ts
 * @description 线路可用性探活：首选可用不切换、首选成了停放页自动换能用的线路并写回首选、全不可用不阻断
 * @module features/routeManagement
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLineHealthCache, ensureUsableSiteOrigin, looksParkedPageBody } from './lineHealth';
import { resolveStoredLinkForOpen } from './siteLink';
import { getRouteManager } from './index';

type StorageCb = (result: Record<string, unknown> | undefined) => void;

function installChromeMock(routes: Record<string, unknown>) {
  const state: Record<string, unknown> = { settings: { routes } };
  const chromeMock = {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '3.0.0' }),
      sendMessage: vi.fn(),
    },
    storage: {
      local: {
        get: vi.fn((key: string | string[] | Record<string, unknown>, cb?: StorageCb) => {
          const keys = Array.isArray(key) ? key : typeof key === 'string' ? [key] : Object.keys(key ?? {});
          const result: Record<string, unknown> = {};
          for (const k of keys) {
            if (k in state) result[k] = state[k];
          }
          if (typeof cb === 'function') {
            cb(result);
            return undefined;
          }
          return Promise.resolve(result);
        }),
        set: vi.fn((obj: Record<string, unknown>, cb?: () => void) => {
          Object.assign(state, obj);
          cb?.();
          return Promise.resolve();
        }),
        remove: vi.fn((key: string, cb?: () => void) => {
          delete state[key];
          cb?.();
          return Promise.resolve();
        }),
      },
    },
  };
  vi.stubGlobal('chrome', chromeMock);
  return { state, chromeMock };
}

function javdbRoutes(preferredUrl: string, alternatives: string[]) {
  return {
    javdb: {
      primary: 'https://javdb.com',
      preferredUrl,
      alternatives: alternatives.map((url) => ({ url, enabled: true })),
    },
  };
}

function responseFor(url: string, body = '<html><div class="movie-list"></div></html>', ok = true) {
  return {
    ok,
    url,
    text: async () => body,
  };
}

function stubFetch(handler: (url: string) => unknown) {
  const fetchMock = vi.fn(async (url: unknown) => handler(String(url)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const PARKED_BODY = '<html><title>javdb575.com</title><body>已过期且免费停放，由 GoDaddy.com 提供。</body></html>';

beforeEach(() => {
  clearLineHealthCache();
  getRouteManager().clearCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('线路探活', () => {
  it('首选线路可用时不切换、不写设置', async () => {
    const { state } = installChromeMock(javdbRoutes('https://javdb570.com', ['https://javdb570.com', 'https://javdb580.com']));
    const fetchMock = stubFetch((url) => responseFor(url));

    const result = await ensureUsableSiteOrigin('javdb');

    expect(result).toEqual({ origin: 'https://javdb570.com', switched: false });
    expect(fetchMock).toHaveBeenCalledWith('https://javdb570.com/', expect.objectContaining({ method: 'GET' }));
    expect((state.settings as { routes: { javdb: { preferredUrl: string } } }).routes.javdb.preferredUrl).toBe('https://javdb570.com');
  });

  it('首选成了停放页时换到同站能用的线路并写回首选', async () => {
    const { state } = installChromeMock(javdbRoutes('https://javdb575.com', ['https://javdb575.com', 'https://javdb580.com', 'https://javdb.com']));
    stubFetch((url) => (url.startsWith('https://javdb575.com') ? responseFor(url, PARKED_BODY) : responseFor(url)));

    const result = await ensureUsableSiteOrigin('javdb');

    expect(result).toMatchObject({ switched: true, from: 'https://javdb575.com' });
    expect(result.origin).toMatch(/^https:\/\//);
    expect(result.origin).not.toBe('https://javdb575.com');
    expect((state.settings as { routes: { javdb: { preferredUrl: string } } }).routes.javdb.preferredUrl).toBe(result.origin);
    expect(await getRouteManager().getCurrentRoute('javdb')).toBe(result.origin);
  });

  it('全部线路都不可用时沿用原首选，不阻断', async () => {
    const { state } = installChromeMock(javdbRoutes('https://javdb575.com', ['https://javdb575.com', 'https://javdb580.com']));
    stubFetch((url) => responseFor(url, PARKED_BODY));

    const result = await ensureUsableSiteOrigin('javdb');

    expect(result).toEqual({ origin: 'https://javdb575.com', switched: false });
    expect((state.settings as { routes: { javdb: { preferredUrl: string } } }).routes.javdb.preferredUrl).toBe('https://javdb575.com');
  });

  it('停放页判定只认明确标记：正常页面不算', () => {
    expect(looksParkedPageBody(PARKED_BODY)).toBe(true);
    expect(looksParkedPageBody('<html><body>normal page</body></html>')).toBe(false);
    expect(looksParkedPageBody('')).toBe(false);
  });

  it('打开前解析：站点 + 路径按可用线路拼，换过线路时带上说明', async () => {
    installChromeMock(javdbRoutes('https://javdb575.com', ['https://javdb575.com', 'https://javdb.com']));
    stubFetch((url) => (url.startsWith('https://javdb575.com') ? responseFor(url, PARKED_BODY) : responseFor(url)));

    const result = await resolveStoredLinkForOpen({ url: '', siteId: 'javdb', sitePath: '/v/AbC123' });

    expect(result.url).toBe('https://javdb.com/v/AbC123');
    expect(result.switchedFrom).toBe('https://javdb575.com');
    expect(result.switchedTo).toBe('https://javdb.com');
  });

  it('探活结果有缓存：同一条线路短时间内不重复请求', async () => {
    installChromeMock(javdbRoutes('https://javdb570.com', ['https://javdb570.com']));
    const fetchMock = stubFetch((url) => responseFor(url));

    await ensureUsableSiteOrigin('javdb');
    await ensureUsableSiteOrigin('javdb');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
