/**
 * @file siteSessionVault.hostFamily.test.ts
 * @description 域族判定接进会话探针与上行：镜像换号不再报"本地没有该站登录态"，仿冒后缀一条都不许漏
 * @module features/cloudSync
 *
 * 12-02 的现场：用户在 javdb568.com 上登录着，数据同步页四张卡全说"本地没有该站登录态"，
 * 而同一时刻云端管理台报 javdb valid——差的就是这一处域名判定。
 * 这里只断言域名、布尔与条数；cookie 值一律不进断言文本（用了一个显眼的哨兵值反查泄漏）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const enqueueMocks = vi.hoisted(() => ({ scheduleEnqueue: vi.fn() }));
vi.mock('./enqueueLocalChange', () => ({ scheduleEnqueue: enqueueMocks.scheduleEnqueue }));

import { SITE_LINE_TYPE_META, siteHostFamilyRules } from '../../shared/siteLines';
import { siteSessionCookiePolicy } from '../../shared/protocols/siteSessionCookies';
import {
  SITE_SESSION_SPECS,
  collectSiteSessionCookies,
  fetchSiteSessionOnDemand,
  hostMatchesSiteFamily,
  readLocalSiteSessionPresence,
} from './siteSessionVault';

type CookieStub = { name: string; value?: string; domain?: string; expirationDate?: number };

const SENTINEL = 'value-must-not-leak';

function makeChromeStub(cookies: CookieStub[] = [], routes?: Record<string, unknown>) {
  const store: Record<string, unknown> = {
    new_works_config: { cloudScan: { enabled: true, batchSize: 20, intervalMinutes: 60 } },
    cloud_sync_settings_v1: { deviceId: 'dev-1', accountPassword: 'pw-for-test', serverUrl: 'https://cloud.invalid' },
    cloud_sync_session_v1: { accessToken: 'a', refreshToken: 'r', userId: 'u', deviceId: 'dev-1', savedAt: 1 },
  };
  if (routes) store.settings = { routes };
  const cookieStore = cookies.map((c) => ({ ...c }));
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
          queueMicrotask(() => {
            const out: Record<string, unknown> = {};
            const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
            for (const k of list) if (store[k] !== undefined) out[k] = structuredClone(store[k]);
            cb(out);
          });
        }),
        set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
          Object.assign(store, structuredClone(items));
          queueMicrotask(() => cb?.());
        }),
        remove: vi.fn((_k: unknown, cb?: () => void) => queueMicrotask(() => cb?.())),
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    cookies: {
      getAll: vi.fn((_q: unknown, cb: (list: CookieStub[]) => void) => {
        queueMicrotask(() => cb(cookieStore.map((c) => ({ ...c }))));
      }),
      set: vi.fn((d: Record<string, unknown>, cb?: (res: unknown) => void) => queueMicrotask(() => cb?.({ ...d }))),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'test-extension-id', lastError: undefined },
  });
}

function makeVaultApi() {
  const putVault = vi.fn(async (_id: string, body: { item: Record<string, unknown> }) => ({ ...body.item }));
  const listVault = vi.fn(async () => ({ items: [] }));
  return { api: { putVault, listVault, deleteVault: vi.fn() } as never, putVault };
}

const JAVDB_MIRROR_COOKIES: CookieStub[] = [
  { name: '_jdb_session', value: SENTINEL, domain: '.javdb568.com' },
  { name: 'over18', value: '1', domain: '.javdb568.com' },
  { name: 'cf_clearance', value: 'cf', domain: '.javdb568.com' },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hostMatchesSiteFamily · 域名清单 + 域族形状规则', () => {
  const hosts = SITE_SESSION_SPECS.javdb.builtinHosts;
  const rules = siteHostFamilyRules('javdb');

  it('正例：换号镜像与它的子域命中', () => {
    expect(hostMatchesSiteFamily('javdb568.com', hosts, rules)).toBe(true);
    expect(hostMatchesSiteFamily('www.javdb568.com', hosts, rules)).toBe(true);
    expect(hostMatchesSiteFamily('.javdb568.com', hosts, rules)).toBe(true);
    expect(hostMatchesSiteFamily('javdb333.com', hosts, rules)).toBe(true);
  });

  it('反例：四类仿冒写法全部拒绝（这条边界不许因为放宽而松动）', () => {
    expect(hostMatchesSiteFamily('javdb.com.evil.com', hosts, rules)).toBe(false);
    expect(hostMatchesSiteFamily('eviljavdb.com', hosts, rules)).toBe(false);
    expect(hostMatchesSiteFamily('javdb568.evil.com', hosts, rules)).toBe(false);
    expect(hostMatchesSiteFamily('javdb568.com.', hosts, rules)).toBe(false);
  });

  it('只给清单不给规则时仍按老口径（清单没写到的镜像判不出来——这正是当初的假阴性）', () => {
    expect(hostMatchesSiteFamily('javdb.com', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('www.javdb.com', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('javdb568.com', hosts)).toBe(false);
  });

  it('别的站点不会沾到 javdb 的域族规则', () => {
    expect(hostMatchesSiteFamily('javdb568.com', SITE_SESSION_SPECS.javbus.builtinHosts, siteHostFamilyRules('javbus'))).toBe(false);
    expect(hostMatchesSiteFamily('javdb568.com', SITE_SESSION_SPECS.missav.builtinHosts, siteHostFamilyRules('missav'))).toBe(false);
  });
});

describe('取用清单的域名不再写死在策略表里当唯一依据', () => {
  it('javdb 的域名清单直接跟随站点注册表（同一份引用，抄第二份就会漂）', () => {
    expect(siteSessionCookiePolicy('javdb')?.builtinHosts).toBe(SITE_LINE_TYPE_META.javdb.builtinHosts);
  });

  it('javdb 登记了域族形状规则；javbus/missav 一条都不编', () => {
    expect(siteSessionCookiePolicy('javdb')?.hostFamilyRules).toEqual(SITE_LINE_TYPE_META.javdb.hostFamilyRules);
    expect(siteSessionCookiePolicy('stripchat')?.hostFamilyRules).toBeUndefined();
    expect(siteHostFamilyRules('missav')).toEqual([]);
  });
});

describe('数据同步页探针 · 按域族判', () => {
  it('用户在换号镜像上登录着：探针要说"有"，不能说"本地没有该站登录态"', async () => {
    makeChromeStub(JAVDB_MIRROR_COOKIES);
    const found = await readLocalSiteSessionPresence('javdb');
    expect(found).toMatchObject({ siteId: 'javdb', checkable: true, present: true });
  });

  // 12-02 第③项统一到线路表那 4 项之后，`www.javdb.com` 这一格的行为要显式钉住（不许"看起来一样"就放过）
  it('用户在 www.javdb.com 上登录着：探针照样说"有"，命中域就是 www.javdb.com', async () => {
    makeChromeStub([{ name: '_jdb_session', value: SENTINEL, domain: '.www.javdb.com' }]);
    const found = await readLocalSiteSessionPresence('javdb');
    expect(found.present).toBe(true);
    const snapshot = await collectSiteSessionCookies('javdb');
    expect(snapshot.host).toBe('www.javdb.com');
  });

  it('仿冒域上存着同名 cookie：探针仍然说没有（放宽没把边界放宽）', async () => {
    for (const spoof of ['javdb.com.evil.com', 'eviljavdb.com', 'javdb568.evil.com', 'javdb568.com.']) {
      makeChromeStub([{ name: '_jdb_session', value: SENTINEL, domain: `.${spoof}` }]);
      const found = await readLocalSiteSessionPresence('javdb');
      expect(found.present, spoof).toBe(false);
    }
  });

  it('JavBus 登录会话认 Discuz 的随机前缀 auth 键：只有 _auth 也算有登录态，只有 age 不算', async () => {
    makeChromeStub([{ name: 'wpBB3_auth', value: SENTINEL, domain: '.javbus.com' }]);
    expect((await readLocalSiteSessionPresence('javbus')).present).toBe(true);
    makeChromeStub([{ name: 'age', value: '1', domain: '.javbus.com' }]);
    expect((await readLocalSiteSessionPresence('javbus')).present).toBe(false);
  });

  it('只登记了域名清单的站点（missav）不跟着放宽：镜像域外的写法照样判不出', async () => {
    makeChromeStub([{ name: 'laravel_session', value: SENTINEL, domain: '.missav998.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(false);
    makeChromeStub([{ name: 'PHPSESSID', value: SENTINEL, domain: '.missav998.ws' }]);
    const found = await readLocalSiteSessionPresence('missav');
    expect(found.present).toBe(false);
    makeChromeStub([{ name: 'laravel_session', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(true);
    makeChromeStub([{ name: 'PHPSESSID', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(true);
  });

  it('MissAV 真实会话键 missav_session 命中，XSRF-TOKEN 与 cf_clearance 单独存在仍不算登录', async () => {
    makeChromeStub([{ name: 'missav_session', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(true);

    makeChromeStub([{ name: 'XSRF-TOKEN', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(false);

    makeChromeStub([{ name: 'cf_clearance', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(false);
  });

  it('MissAV 真实 remember_web 会话键按模式命中，user_uuid 不单独算登录', async () => {
    makeChromeStub([{ name: 'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(true);

    makeChromeStub([{ name: 'user_uuid', value: SENTINEL, domain: '.missav.ws' }]);
    expect((await readLocalSiteSessionPresence('missav')).present).toBe(false);
  });
});

describe('上行采集 · 镜像域也要真采到', () => {
  it('换号镜像上的三项登录态都采到', async () => {
    makeChromeStub(JAVDB_MIRROR_COOKIES);
    const snapshot = await collectSiteSessionCookies('javdb');
    expect(Object.keys(snapshot.cookies).sort()).toEqual(['_jdb_session', 'cf_clearance', 'over18']);
    expect(snapshot.host).toBe('javdb568.com');
  });

  it('用户自己加的线路域名继续算同族（清单∪线路∪规则三口径并存）', async () => {
    // 这条线路域名既不在清单里、也不符合域族形状，只有"跟随用户配置线路"这一路能命中
    makeChromeStub(
      [{ name: '_jdb_session', value: SENTINEL, domain: '.db-mirror.example' }],
      { javdb: { primary: 'https://db-mirror.example' } },
    );
    const snapshot = await collectSiteSessionCookies('javdb');
    expect(Object.keys(snapshot.cookies)).toEqual(['_jdb_session']);
  });

  // 12-02：JavDB 的域家族曾经含 javbus.com，而 cf_clearance 是 Cloudflare 通用名（两站同名），
  // 名字表挡不住——只能靠家族把别站的域挡在外面。这两条一起钉住"修了但没修过头"。
  it('JavBus 域上的 cf_clearance 不进 JavDB 的采集，也不顶掉命中域', async () => {
    makeChromeStub([
      { name: 'cf_clearance', value: SENTINEL, domain: '.javbus.com' },
      { name: '_jdb_session', value: SENTINEL, domain: '.javdb.com' },
    ]);
    const snapshot = await collectSiteSessionCookies('javdb');
    expect(Object.keys(snapshot.cookies)).toEqual(['_jdb_session']);
    expect(snapshot.host).toBe('javdb.com');
  });

  it('只有 JavBus 域上的 cf_clearance 时：JavDB 探针说没有（不再被别站的同名键顶成"有"）', async () => {
    makeChromeStub([{ name: 'cf_clearance', value: SENTINEL, domain: '.javbus.com' }]);
    const found = await readLocalSiteSessionPresence('javdb');
    expect(found.present).toBe(false);
  });

  it('别站域上就算存着 JavDB 的核心键名也不算这一站（修之前这里会误报"有"）', async () => {
    makeChromeStub([{ name: '_jdb_session', value: SENTINEL, domain: '.javbus.com' }]);
    const found = await readLocalSiteSessionPresence('javdb');
    expect(found.present).toBe(false);
    // 同一个键名放回 JavDB 自己的域里，照旧算有
    makeChromeStub([{ name: '_jdb_session', value: SENTINEL, domain: '.javdb568.com' }]);
    expect((await readLocalSiteSessionPresence('javdb')).present).toBe(true);
  });
});

describe('fetchSiteSessionOnDemand（点一次取一次）', () => {
  it('取到了就上传：写进既有那枚 vault 项，并报条数', async () => {
    makeChromeStub(JAVDB_MIRROR_COOKIES);
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('javdb', { vaultApi: api });

    expect(result).toEqual({ siteId: 'javdb', outcome: 'fetched', cookieCount: 3, host: 'javdb568.com' });
    // 现成通道 = 既有 JavDB 那枚 vault 项，没有第二条上传路径
    expect(putVault).toHaveBeenCalledTimes(1);
    expect(putVault.mock.calls[0]?.[0]).toBe('javdb-session');
    expect(JSON.stringify(putVault.mock.calls[0])).not.toContain(SENTINEL);
  });

  it('只有年龄门这类辅助 cookie 时不算获取到登录态：报 absent，不上传', async () => {
    makeChromeStub([{ name: 'age', value: '1', domain: '.javbus.com' }]);
    const { api, putVault } = makeVaultApi();
    const result = await fetchSiteSessionOnDemand('javbus', { vaultApi: api });
    expect(result).toEqual({ siteId: 'javbus', outcome: 'absent' });
    expect(putVault).not.toHaveBeenCalled();
  });

  it('JavBus 有 Discuz auth 键时按登录态上传并报 fetched', async () => {
    makeChromeStub([{ name: 'wpBB3_auth', value: SENTINEL, domain: '.javbus.com' }]);
    const { api, putVault } = makeVaultApi();
    const result = await fetchSiteSessionOnDemand('javbus', { vaultApi: api });
    expect(result.outcome).toBe('fetched');
    expect(putVault).toHaveBeenCalledTimes(1);
  });

  it('浏览器里确实没有这些名字：报 absent，一次 vault 都不碰', async () => {
    makeChromeStub([{ name: '_ga', value: 'GA1.3.x', domain: '.javdb568.com' }]);
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('javdb', { vaultApi: api });

    expect(result).toEqual({ siteId: 'javdb', outcome: 'absent' });
    expect(putVault).not.toHaveBeenCalled();
  });

  it('没登记名字的站点：报 unlisted，不去猜、也不上传', async () => {
    makeChromeStub([{ name: 'sess', value: SENTINEL, domain: 'newsite.example' }]);
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('newsite', { vaultApi: api });

    expect(result.outcome).toBe('unlisted');
    if (result.outcome !== 'unlisted') throw new Error('unreachable');
    expect(putVault).not.toHaveBeenCalled();
  });

  it('StripChat 登记了名字就照名单上传，与别的站走同一条路', async () => {
    makeChromeStub([
      { name: 'stripchat_com_sessionId', value: SENTINEL, domain: '.stripchat.com' },
      { name: '__Secure-csrf_token', value: SENTINEL, domain: '.stripchat.com' },
      { name: 'guestFavoriteIds', value: SENTINEL, domain: '.stripchat.com' },
    ]);
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('stripchat', { vaultApi: api });

    expect(result.outcome).toBe('fetched');
    if (result.outcome !== 'fetched') throw new Error('unreachable');
    // 名单里的两项上传，名单外的访客态不上传
    expect(result.cookieCount).toBe(2);
    expect(putVault).toHaveBeenCalledTimes(1);
  });

  it('压根没登记的站点同样走 unlisted（不当成"浏览器里没有"）', async () => {
    makeChromeStub([]);
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('never-registered', { vaultApi: api });

    expect(result).toEqual({ siteId: 'never-registered', outcome: 'unlisted', reconQuestions: [] });
    expect(putVault).not.toHaveBeenCalled();
  });

  it('云端没配好时如实报 failed，不糊成"没有登录态"', async () => {
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn((_keys: unknown, cb: (items: Record<string, unknown>) => void) => queueMicrotask(() => cb({}))),
          set: vi.fn((_i: unknown, cb?: () => void) => queueMicrotask(() => cb?.())),
          remove: vi.fn((_k: unknown, cb?: () => void) => queueMicrotask(() => cb?.())),
        },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      cookies: {
        getAll: vi.fn((_q: unknown, cb: (list: CookieStub[]) => void) => queueMicrotask(() => cb(JAVDB_MIRROR_COOKIES))),
        set: vi.fn(),
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      runtime: { id: 'test-extension-id', lastError: undefined },
    });
    const { api, putVault } = makeVaultApi();

    const result = await fetchSiteSessionOnDemand('javdb', { vaultApi: api });

    expect(result).toEqual({ siteId: 'javdb', outcome: 'failed', reason: 'no-credentials' });
    expect(putVault).not.toHaveBeenCalled();
  });
});
