/**
 * @file siteCookieReuse.test.ts
 * @description feat/site-cookie-sync：javbus/missav 镜像站会话复用（域重写注入）单测
 *
 * 口径：javdb 由 crosslineCookieBridge 覆盖（零改动）；本模块只处理 javbus/missav。
 * 复用桥复制会话时剔除 CF 绑定键（cf_clearance）与 CSRF 瞬态键（XSRF-TOKEN）——
 * 跨注册域必然失效且干扰站点新挑战，失败自然回退重新登录（文档如实说明）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SITE_SESSION_SPECS } from '../cloudSync/siteSessionVault';
import {
  bridgeSiteSessionCookie,
  initSiteCookieReuseBridge,
  injectCookiesForTargetOrigin,
  isReusableSessionCookie,
  reconcileSiteSessions,
  rewriteCookieForTargetOrigin,
  siteReuseHosts,
} from './siteCookieReuse';

type FullCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  session: boolean;
  expirationDate?: number;
  sameSite?: string;
  storeId?: string;
  partitionKey?: unknown;
};

function cookie(partial: Partial<FullCookie> & { name: string; value: string; domain: string }): FullCookie {
  return {
    path: '/', secure: true, httpOnly: false, session: true, storeId: '0',
    ...partial,
  } as FullCookie;
}

/** 按 query.url 过滤 cookie 域的 getAll stub（与 chrome 语义一致：域后缀匹配） */
function makeChromeStub(opts: {
  cookies?: FullCookie[];
  routes?: Record<string, unknown>;
  reuseEnabled?: boolean;
} = {}) {
  const store: Record<string, unknown> = {};
  if (opts.routes) store.settings = { routes: opts.routes };
  if (opts.reuseEnabled !== undefined) store.siteCookieReuseEnabled = opts.reuseEnabled;
  const jar = (opts.cookies ?? []).map((c) => ({ ...c }));
  const setCalls: Array<Record<string, unknown>> = [];
  const cookieListeners: Array<(change: unknown) => void> = [];
  const storageListeners: Array<(changes: Record<string, unknown>, area: string) => void> = [];
  const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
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
      },
      onChanged: {
        addListener: vi.fn((l: (changes: Record<string, unknown>, area: string) => void) => { storageListeners.push(l); }),
        removeListener: vi.fn(),
      },
    },
    cookies: {
      getAll: vi.fn((query: { url?: string } | undefined, cb: (cookies: FullCookie[]) => void) => {
        queueMicrotask(() => {
          let out = jar.map((c) => ({ ...c }));
          if (query?.url) {
            const h = hostOf(query.url);
            out = out.filter((c) => {
              const d = c.domain.replace(/^\./, '').toLowerCase();
              return h === d || h.endsWith(`.${d}`);
            });
          }
          if (query && 'name' in (query as object) && (query as { name?: string }).name) {
            out = out.filter((c) => c.name === (query as { name?: string }).name);
          }
          cb(out);
        });
      }),
      set: vi.fn((details: Record<string, unknown>, cb?: (res: unknown) => void) => {
        setCalls.push(structuredClone(details));
        jar.push({ ...(details as unknown as FullCookie), storeId: (details.storeId as string) ?? '0' } as FullCookie);
        queueMicrotask(() => cb?.({ ...details }));
      }),
      remove: vi.fn((_q: unknown, cb?: (r: unknown) => void) => { queueMicrotask(() => cb?.({})); }),
      onChanged: {
        addListener: vi.fn((l: (change: unknown) => void) => { cookieListeners.push(l); }),
        removeListener: vi.fn(),
      },
    },
    runtime: { id: 'test-extension-id', lastError: undefined },
  });
  return { getSetCalls: () => setCalls, getJar: () => jar, emitCookie: (c: unknown) => { for (const l of [...cookieListeners]) l(c); }, emitStorage: (ch: Record<string, unknown>, area = 'local') => { for (const l of [...storageListeners]) l(ch, area); }, counts: () => ({ cookie: cookieListeners.length, storage: storageListeners.length }) };
}

const JAVBUS_ROUTES = {
  javbus: {
    primary: 'https://www.javbus.com',
    alternatives: [
      { url: 'https://www.seejav.cyou', enabled: true },
      { url: 'https://busjav.cyou', enabled: false },
    ],
  },
  missav: { primary: 'https://missav.ws', alternatives: [] },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('rewriteCookieForTargetOrigin（域重写纯函数，含 https/wss 边界）', () => {
  const src = cookie({ name: 'PHPSESSID', value: 'v1', domain: '.www.javbus.com' });
  it('https 目标：url/domain/path/secure 正确', () => {
    const spec = rewriteCookieForTargetOrigin(src, 'https://www.seejav.cyou');
    expect(spec).toMatchObject({
      url: 'https://www.seejav.cyou/', domain: 'www.seejav.cyou',
      name: 'PHPSESSID', value: 'v1', path: '/', secure: true,
    });
  });
  it('http 目标：secure 降级 false（http 不能携带 secure cookie）', () => {
    const spec = rewriteCookieForTargetOrigin(src, 'http://www.javbus.com/');
    expect(spec).toMatchObject({ url: 'http://www.javbus.com/', secure: false });
  });
  it('wss 目标：映射为 https 注入（cookie jar 无 wss 域）', () => {
    const spec = rewriteCookieForTargetOrigin(src, 'wss://www.seejav.cyou');
    expect(spec).toMatchObject({ url: 'https://www.seejav.cyou/', secure: true });
  });
  it('非 http(s)/wss 与非法目标 → null', () => {
    expect(rewriteCookieForTargetOrigin(src, 'ftp://x.com')).toBeNull();
    expect(rewriteCookieForTargetOrigin(src, 'not a url')).toBeNull();
    expect(rewriteCookieForTargetOrigin(src, '')).toBeNull();
  });
  it('持久 cookie 保留 expirationDate；session cookie 不带过期；sameSite/httpOnly 透传', () => {
    const persistent = cookie({ name: 'age', value: 'verified', domain: '.www.javbus.com', session: false, expirationDate: 1_800_000_000 });
    expect(rewriteCookieForTargetOrigin(persistent, 'https://www.seejav.cyou')).toMatchObject({ expirationDate: 1_800_000_000 });
    expect(rewriteCookieForTargetOrigin(src, 'https://www.seejav.cyou')!.expirationDate).toBeUndefined();
    const strict = cookie({ name: 'PHPSESSID', value: 'v', domain: '.x.com', sameSite: 'Strict', httpOnly: true });
    expect(rewriteCookieForTargetOrigin(strict, 'https://www.seejav.cyou')).toMatchObject({ sameSite: 'Strict', httpOnly: true });
  });
});

describe('isReusableSessionCookie（复用键裁剪）', () => {
  it('javbus：核心会话/年龄门/Discuz 登录键可复用', () => {
    for (const c of [
      cookie({ name: 'PHPSESSID', value: 'p', domain: '.www.javbus.com' }),
      cookie({ name: 'age', value: 'verified', domain: '.www.javbus.com' }),
      cookie({ name: 'a1b2c3_auth', value: 'x', domain: '.www.javbus.com' }),
    ]) {
      expect(isReusableSessionCookie('javbus', c)).toBe(true);
    }
  });
  it('CF/CSRF 绑定键与非会话键不可复用', () => {
    expect(isReusableSessionCookie('javbus', cookie({ name: 'cf_clearance', value: 'c', domain: '.www.javbus.com' }))).toBe(false);
    expect(isReusableSessionCookie('javbus', cookie({ name: 'existmag', value: 'e', domain: '.www.javbus.com' }))).toBe(false);
    expect(isReusableSessionCookie('missav', cookie({ name: 'XSRF-TOKEN', value: 'x', domain: '.missav.ws' }))).toBe(false);
    expect(isReusableSessionCookie('missav', cookie({ name: 'cf_clearance', value: 'c', domain: '.missav.ws' }))).toBe(false);
  });
  it('空值/非根路径/partitionKey/已过期不可复用', () => {
    expect(isReusableSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: '', domain: '.www.javbus.com' }))).toBe(false);
    expect(isReusableSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p', domain: '.www.javbus.com', path: '/admin' }))).toBe(false);
    expect(isReusableSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p', domain: '.www.javbus.com', partitionKey: { topLevelSite: 'x' } }))).toBe(false);
    expect(isReusableSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p', domain: '.www.javbus.com', session: false, expirationDate: 1000 }))).toBe(false);
  });
  it('missav：PHPSESSID 可复用', () => {
    expect(isReusableSessionCookie('missav', cookie({ name: 'PHPSESSID', value: 'p', domain: '.missav.ws' }))).toBe(true);
  });
});

describe('siteReuseHosts（复用目标域 = 启用配置线路 ∪ 内置域）', () => {
  it('含 www.javbus.com/seejav.cyou，排除禁用线路与 javdb 域', () => {
    const hosts = siteReuseHosts('javbus', JAVBUS_ROUTES);
    expect(hosts).toContain('www.javbus.com');
    expect(hosts).toContain('www.seejav.cyou');
    expect(hosts).not.toContain('busjav.cyou');
    expect(hosts).not.toContain('missav.ws');
  });
  it('missav 无配置时=官方族八域（2026-11-20 定案）；仿冒/掉线/存疑域不在表内', () => {
    expect([...siteReuseHosts('missav', undefined)].sort()).toEqual(
      [...SITE_SESSION_SPECS.missav.builtinHosts].sort(),
    );
    expect(siteReuseHosts('missav', undefined)).toHaveLength(8);
    for (const bad of ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com', 'missav.life', 'missav.shop', 'missav.live']) {
      expect(siteReuseHosts('missav', undefined)).not.toContain(bad);
    }
  });
});

describe('bridgeSiteSessionCookie（镜像注入调用序）', () => {
  it('源域登录态 → 注入到启用的其它镜像域（每键一次 set）', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
        cookie({ name: 'age', value: 'verified', domain: '.www.javbus.com' }),
        cookie({ name: 'cf_clearance', value: 'cf', domain: '.www.javbus.com' }),
      ],
    });
    await bridgeSiteSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }));
    const targets = stub.getSetCalls().map((s) => `${s.domain}:${s.name}`);
    expect(targets).toContain('www.seejav.cyou:PHPSESSID');
    expect(targets.some((t) => t.includes('cf_clearance'))).toBe(false);
    expect(targets.some((t) => String(t).startsWith('www.javbus.com'))).toBe(false);
    expect(stub.getSetCalls().every((s) => s.secure === true && s.path === '/')).toBe(true);
  });
  it('目标域已有同键不同值（独立会话）→ 跳过该键不覆写', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
        cookie({ name: 'PHPSESSID', value: 'other-device', domain: '.www.seejav.cyou' }),
      ],
    });
    await bridgeSiteSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }));
    // 独立会话保护只约束该目标域的同名键；家族内其它缺键镜像正常补齐
    expect(stub.getSetCalls().some((s) => s.domain === 'www.seejav.cyou' && s.name === 'PHPSESSID')).toBe(false);
  });
  it('目标已有同值 → 不重复注入', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.seejav.cyou' }),
      ],
    });
    await bridgeSiteSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }));
    expect(stub.getSetCalls().some((s) => s.domain === 'www.seejav.cyou' && s.name === 'PHPSESSID')).toBe(false);
  });
  it('复用开关关闭 → 零注入', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES, reuseEnabled: false,
      cookies: [cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' })],
    });
    await bridgeSiteSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }));
    expect(stub.getSetCalls()).toHaveLength(0);
  });
  it('源域不在家族 → 拒绝桥接', async () => {
    const stub = makeChromeStub({ routes: JAVBUS_ROUTES });
    await bridgeSiteSessionCookie('javbus', cookie({ name: 'PHPSESSID', value: 'p1', domain: '.evil.com' }));
    expect(stub.getSetCalls()).toHaveLength(0);
  });
});

describe('reconcileSiteSessions（线路变更/启动补齐）', () => {
  it('把家族内已存会话补齐到缺会话的启用镜像域', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
        cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
      ],
    });
    await reconcileSiteSessions();
    expect(stub.getSetCalls().some((s) => s.domain === 'www.seejav.cyou' && s.name === 'PHPSESSID')).toBe(true);
  });
  it('missav 族内桥接：正站会话补齐全部在用镜像域，仿冒/掉线域零注入（2026-11-20 八域定案）', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [cookie({ name: 'PHPSESSID', value: 'm', domain: '.missav.ws' })],
    });
    await reconcileSiteSessions();
    const targets = stub.getSetCalls().filter((s) => s.name === 'PHPSESSID').map((s) => String(s.domain));
    const mirrors = ['missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'];
    expect([...targets].sort()).toEqual([...mirrors].sort());
    expect(stub.getSetCalls().every((s) => s.secure === true && s.path === '/')).toBe(true);
    for (const bad of ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com', 'missav.life', 'missav.shop', 'missav.live']) {
      expect(targets).not.toContain(bad);
    }
  });
});

describe('initSiteCookieReuseBridge', () => {
  it('挂 cookies+storage 双监听；cookie 事件驱动的补齐全链路', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' })],
    });
    initSiteCookieReuseBridge();
    expect(stub.counts().cookie).toBe(1);
    expect(stub.counts().storage).toBe(1);
    stub.emitCookie({ removed: false, cookie: cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }) });
    await new Promise((r) => setTimeout(r, 20));
    expect(stub.getSetCalls().some((s) => s.domain === 'www.seejav.cyou')).toBe(true);
  });
  it('settings routes 变更触发 reconcile', async () => {
    const stub = makeChromeStub({
      routes: JAVBUS_ROUTES,
      cookies: [cookie({ name: 'age', value: 'verified', domain: '.www.javbus.com' })],
    });
    initSiteCookieReuseBridge();
    stub.emitStorage({ settings: { newValue: { routes: JAVBUS_ROUTES } } });
    await new Promise((r) => setTimeout(r, 20));
    expect(stub.getSetCalls().some((s) => s.domain === 'www.seejav.cyou' && s.name === 'age')).toBe(true);
  });
  it('javdb 域事件不由本模块处理（归 crosslineCookieBridge）', async () => {
    const stub = makeChromeStub({ routes: JAVBUS_ROUTES });
    initSiteCookieReuseBridge();
    stub.emitCookie({ removed: false, cookie: cookie({ name: 'PHPSESSID', value: 'p', domain: '.javdb.com' }) });
    await new Promise((r) => setTimeout(r, 20));
    expect(stub.getSetCalls()).toHaveLength(0);
  });
});

// spec 联动：复用键集合必须与上行白名单互斥于 CF 绑定键
describe('与上行 spec 的一致性', () => {
  it('上行白名单含 cf_clearance（missav），但复用判定不含', () => {
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('cf_clearance');
    expect(SITE_SESSION_SPECS.missav.reuseCookieNames ?? []).not.toContain('cf_clearance');
  });
});

// ---------------------------------------------------------------------------
// injectCookiesForTargetOrigin（lead 要求：可复用注入函数，增强适配代理后续直接调用）
// ---------------------------------------------------------------------------

describe('injectCookiesForTargetOrigin（参数化注入收口）', () => {
  it('注入两枚会话键到目标域：set 调用带重写后的 domain/url/secure', async () => {
    const stub = makeChromeStub({ cookies: [] });
    const res = await injectCookiesForTargetOrigin('https://www.seejav.cyou/', [
      cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
      cookie({ name: 'age', value: 'a1', domain: '.www.javbus.com' }),
    ]);
    expect(res.injected.sort()).toEqual(['PHPSESSID', 'age']);
    const sets = stub.getSetCalls();
    expect(sets.map((s) => s.name).sort()).toEqual(['PHPSESSID', 'age']);
    expect(sets.every((s) => s.domain === 'www.seejav.cyou' && s.url === 'https://www.seejav.cyou/' && s.secure === true && s.path === '/')).toBe(true);
  });
  it('目标已有同名键默认不覆写（overwrite=false 跳过）', async () => {
    const stub = makeChromeStub({ cookies: [cookie({ name: 'PHPSESSID', value: 'p2', domain: '.www.seejav.cyou' })] });
    const res = await injectCookiesForTargetOrigin('https://www.seejav.cyou', [
      cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
      cookie({ name: 'age', value: 'a1', domain: '.www.javbus.com' }),
    ]);
    expect(res.skipped).toEqual(['PHPSESSID']);
    expect(res.injected).toEqual(['age']);
    expect(stub.getSetCalls().map((s) => s.name)).toEqual(['age']);
  });
  it('overwrite=true 覆写同名键', async () => {
    const stub = makeChromeStub({ cookies: [cookie({ name: 'PHPSESSID', value: 'p2', domain: '.www.seejav.cyou' })] });
    const res = await injectCookiesForTargetOrigin('https://www.seejav.cyou', [
      cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' }),
    ], { overwrite: true });
    expect(res.injected).toEqual(['PHPSESSID']);
    expect(stub.getSetCalls()[0]?.value).toBe('p1');
  });
  it('非法目标 / ftp 目标 / 空集合 → 零动作', async () => {
    const stub = makeChromeStub({ cookies: [] });
    const src = [cookie({ name: 'PHPSESSID', value: 'p1', domain: '.www.javbus.com' })];
    expect((await injectCookiesForTargetOrigin('ftp://x.com', src)).failed).toEqual(['PHPSESSID']);
    expect((await injectCookiesForTargetOrigin('garbage', src)).failed).toEqual(['PHPSESSID']);
    expect((await injectCookiesForTargetOrigin('https://www.seejav.cyou', [])).injected).toEqual([]);
    expect(stub.getSetCalls()).toHaveLength(0);
  });
});
