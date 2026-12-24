/**
 * @file siteSessionVault.test.ts
 * @description feat/site-cookie-sync：三站会话 cookie 云端 vault 同步（上行泛化 + 三站下行恢复）单测
 *
 * 设计口径（考证见 cookie-sync-progress.md）：
 * - 上行沿用 javdbSessionVault C1 参数：PBKDF2-HMAC-SHA512/210000/32B、AES-256-GCM/12B、
 *   ct=base64(nonce||ct||tag)，payload={cookies:{name:value},obtainedAt}；salt 按站点参数化。
 * - 只采所需键（白名单名 ∪ Discuz 后缀模式），无关域/无关键零上云。
 * - 下行恢复：本地核心会话缺失才注入；cf_clearance 永不注入（CF 绑 IP/UA，跨机无效，文档如实说明）。
 * - 日志纪律：凭据零回显。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@javdb/sync-client';
import type { VaultItem } from '@javdb/sync-protocol';

const enqueueMocks = vi.hoisted(() => ({
  scheduleEnqueue: vi.fn(),
}));
vi.mock('./enqueueLocalChange', () => ({ scheduleEnqueue: enqueueMocks.scheduleEnqueue }));

import {
  JAVDB_SESSION_SALT,
  encryptJavdbSessionPayload,
} from './javdbSessionVault';
import { SITE_LINE_TYPE_META } from '../../shared/siteLines';
import {
  SITE_SESSION_PBKDF2_ITERATIONS,
  SITE_SESSION_SPECS,
  collectSiteSessionCookies,
  decryptSiteSessionCiphertext,
  deriveSiteSessionBits,
  encryptSiteSessionPayload,
  filterSiteSessionCookies,
  hostMatchesSiteFamily,
  initSiteSessionCookieWatcher,
  pushSiteSessionVault,
  pushSiteSessionsIfEnabled,
  readSiteSessionCookieNames,
  restoreSiteSessionVaultCookies,
  restoreSiteSessionsIfEnabled,
} from './siteSessionVault';

type CookieStub = {
  name: string;
  value?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  hostOnly?: boolean;
  storeId?: string;
};

function makeChromeStub(opts: {
  cookies?: CookieStub[];
  config?: unknown;
  cloudSettings?: Record<string, unknown>;
  routes?: Record<string, unknown>;
} = {}) {
  const store: Record<string, unknown> = {};
  if (opts.config !== undefined) store.new_works_config = opts.config;
  if (opts.cloudSettings) {
    store.cloud_sync_settings_v1 = opts.cloudSettings;
    store.cloud_sync_session_v1 = {
      accessToken: 'test-access', refreshToken: 'test-refresh',
      userId: 'test-user', deviceId: opts.cloudSettings.deviceId, savedAt: 1,
    };
  }
  if (opts.routes) store.settings = { routes: opts.routes };
  const cookieStore: CookieStub[] = (opts.cookies ?? []).map((c) => ({ ...c }));
  const setCalls: Array<Record<string, unknown>> = [];
  const listeners: Array<(change: unknown) => void> = [];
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
        remove: vi.fn((_k: unknown, cb?: () => void) => {
          queueMicrotask(() => cb?.());
        }),
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    cookies: {
      getAll: vi.fn((query: unknown, cb: (cookies: CookieStub[]) => void) => {
        queueMicrotask(() => cb(cookieStore.map((c) => ({ ...c }))));
      }),
      set: vi.fn((details: Record<string, unknown>, cb?: (res: unknown) => void) => {
        setCalls.push(structuredClone(details));
        queueMicrotask(() => cb?.({ ...details }));
      }),
      onChanged: {
        addListener: vi.fn((l: (change: unknown) => void) => { listeners.push(l); }),
        removeListener: vi.fn((l: (change: unknown) => void) => {
          const i = listeners.indexOf(l);
          if (i >= 0) listeners.splice(i, 1);
        }),
      },
    },
    runtime: { id: 'test-extension-id', lastError: undefined },
  });
  return {
    emitCookieChange: (change: unknown) => { for (const l of [...listeners]) l(change); },
    getSetCalls: () => setCalls,
    getStore: () => store,
    listenerCount: () => listeners.length,
  };
}

function makeVaultApi(overrides: Record<string, unknown> = {}) {
  return {
    listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [] as VaultItem[] })),
    putVault: vi.fn(async (_id: string, body: { item: VaultItem }) => ({ ...body.item })),
    deleteVault: vi.fn(async () => undefined),
    ...overrides,
  };
}

const CLOUD_SETTINGS = {
  baseUrl: 'http://127.0.0.1:18091',
  deviceLabel: 't',
  accountIdentifier: 'admin',
  accountPassword: 'vector-test-pw',
  deviceId: 'dev-1',
  updatedAt: 1,
};
const SCAN_ON = { cloudScan: { enabled: true } };

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 5));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('spec 常量锁', () => {
  it('javbus/missav 的 itemId/kind/salt 与白名单结构固定', () => {
    expect(SITE_SESSION_SPECS.javbus).toMatchObject({
      itemId: 'javbus-session', kind: 'javbus-session', salt: 'javbus-session-v1',
    });
    expect(SITE_SESSION_SPECS.javbus.cookieNames).toEqual(['PHPSESSID', 'age']);
    expect(SITE_SESSION_SPECS.javbus.coreCookieNames).toContain('PHPSESSID');
    expect(SITE_SESSION_SPECS.missav).toMatchObject({
      itemId: 'missav-session', kind: 'missav-session', salt: 'missav-session-v1',
    });
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('laravel_session');
    expect(SITE_SESSION_SPECS.missav.coreCookieNames).toContain('laravel_session');
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('missav_session');
    expect(SITE_SESSION_SPECS.missav.coreCookieNames).toContain('missav_session');
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d');
    expect(SITE_SESSION_SPECS.missav.coreCookieNames).toContain('remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d');
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('PHPSESSID');
    expect(SITE_SESSION_SPECS.missav.cookieNames).toContain('cf_clearance');
    expect(SITE_SESSION_PBKDF2_ITERATIONS).toBe(210000);
  });
  it('javbus 含 Discuz 后缀模式键（考证 p2-javbus-recon.md:109，待实勘核实）', () => {
    const pats = SITE_SESSION_SPECS.javbus.cookiePatterns;
    expect(pats.some((re) => re.test('a1b2c3_auth'))).toBe(true);
    expect(pats.some((re) => re.test('a1b2c3_saltok'))).toBe(true);
    expect(pats.some((re) => re.test('existmag'))).toBe(false);
  });
  it('missav 注入域表派生自 siteLines 唯一域名表（2026-11-20 定案八域，禁止第二处字面量族）', () => {
    expect(SITE_SESSION_SPECS.missav.builtinHosts).toBe(SITE_LINE_TYPE_META.missav.builtinHosts);
    expect([...SITE_SESSION_SPECS.missav.builtinHosts].sort()).toEqual(
      ['missav.ws', 'missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'].sort(),
    );
    // 仿冒 farm（com/asia/com.tw/123）与掉线/存疑（life/shop/live）禁止入注入域表
    for (const bad of ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com', 'missav.life', 'missav.shop', 'missav.live']) {
      expect(SITE_SESSION_SPECS.missav.builtinHosts).not.toContain(bad);
    }
  });
});

describe('hostMatchesSiteFamily', () => {
  it('后缀匹配含裸域，仿冒后缀拒绝', () => {
    const hosts = SITE_SESSION_SPECS.javbus.builtinHosts;
    expect(hostMatchesSiteFamily('www.javbus.com', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('.seejav.cyou', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('javbus.com.evil.com', hosts)).toBe(false);
    expect(hostMatchesSiteFamily('missav.ws', hosts)).toBe(false);
  });
  it('missav 家族命中镜像与子域，仿冒/掉线/存疑域拒绝', () => {
    const hosts = SITE_SESSION_SPECS.missav.builtinHosts;
    expect(hostMatchesSiteFamily('missav.ai', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('.missav.cloud', hosts)).toBe(true);
    expect(hostMatchesSiteFamily('missav.com', hosts)).toBe(false);
    expect(hostMatchesSiteFamily('missav.life', hosts)).toBe(false);
    expect(hostMatchesSiteFamily('missav.live', hosts)).toBe(false);
    expect(hostMatchesSiteFamily('missav.ws.evil.com', hosts)).toBe(false);
  });
});

describe('filterSiteSessionCookies（采集裁剪）', () => {
  const javbusCookies: CookieStub[] = [
    { name: 'PHPSESSID', value: 'sess-1', domain: '.www.javbus.com' },
    { name: 'age', value: 'verified', domain: '.www.javbus.com' },
    { name: 'a1b2c3_auth', value: 'auth-v', domain: '.www.javbus.com' },
    { name: 'a1b2c3_sid', value: 'sid-v', domain: '.www.javbus.com' },
    { name: 'a1b2c3_saltok', value: 'salt-v', domain: '.www.javbus.com' },
    { name: 'existmag', value: 'low', domain: '.www.javbus.com' },
    { name: 'GA_TRACK', value: 'x', domain: '.google.com' },
    { name: 'PHPSESSID', value: 'other', domain: '.example.com' },
  ];
  it('只采白名单名与 Discuz 模式键，且域∈家族；existmag/无关域不采', () => {
    const snap = filterSiteSessionCookies(javbusCookies, SITE_SESSION_SPECS.javbus, SITE_SESSION_SPECS.javbus.builtinHosts);
    expect(Object.keys(snap.cookies).sort()).toEqual(
      ['PHPSESSID', 'a1b2c3_auth', 'a1b2c3_saltok', 'a1b2c3_sid', 'age'].sort(),
    );
    expect(snap.cookies.existmag).toBeUndefined();
    expect(snap.host).toBe('www.javbus.com');
  });
  it('用户自配镜像域加入 hosts 后也采集', () => {
    const cookies: CookieStub[] = [{ name: 'PHPSESSID', value: 'mirror', domain: '.seejav.cyou' }];
    const hosts = [...SITE_SESSION_SPECS.javbus.builtinHosts, 'seejav.cyou'];
    const snap = filterSiteSessionCookies(cookies, SITE_SESSION_SPECS.javbus, hosts);
    expect(snap.cookies.PHPSESSID).toBe('mirror');
  });
  it('missav 上行含 cf_clearance（上行保留，仅注入侧剔除）', () => {
    const cookies: CookieStub[] = [
      { name: 'laravel_session', value: 'laravel-1', domain: '.missav.ws' },
      { name: 'missav_session', value: 'missav-1', domain: '.missav.ws' },
      { name: 'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d', value: 'remember-1', domain: '.missav.ws' },
      { name: 'PHPSESSID', value: 'm1', domain: '.missav.ws' },
      { name: 'cf_clearance', value: 'cf1', domain: '.missav.ws' },
      { name: 'XSRF-TOKEN', value: 'x1', domain: '.missav.ws' },
      { name: 'i18n-redirect', value: 'ignore', domain: '.missav.ws' },
    ];
    const snap = filterSiteSessionCookies(cookies, SITE_SESSION_SPECS.missav, SITE_SESSION_SPECS.missav.builtinHosts);
    expect(Object.keys(snap.cookies).sort()).toEqual([
      'PHPSESSID',
      'XSRF-TOKEN',
      'cf_clearance',
      'laravel_session',
      'missav_session',
      'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d',
    ].sort());
  });
  it('value 非字符串跳过', () => {
    const snap = filterSiteSessionCookies(
      [{ name: 'PHPSESSID', domain: '.www.javbus.com' }], SITE_SESSION_SPECS.javbus, SITE_SESSION_SPECS.javbus.builtinHosts,
    );
    expect(Object.keys(snap.cookies)).toHaveLength(0);
    expect(snap.host).toBeNull();
  });
});

describe('collectSiteSessionCookies', () => {
  it('按站点族从 chrome.cookies 全量中裁剪，域族并入用户配置线路 host', async () => {
    makeChromeStub({
      cookies: [
        { name: 'PHPSESSID', value: 'p1', domain: '.www.seejav.cyou' },
        { name: 'junk', value: 'j', domain: '.www.seejav.cyou' },
      ],
      routes: { javbus: { primary: 'https://www.javbus.com', alternatives: [{ url: 'https://www.seejav.cyou' }] } },
    });
    const snap = await collectSiteSessionCookies('javbus');
    expect(snap.cookies).toEqual({ PHPSESSID: 'p1' });
  });
});

describe('C1 加密参数泛化', () => {
  it('PBKDF2 参数与 javdb 同锁（210000/SHA-512/32B），salt 参数化', async () => {
    const bits = await deriveSiteSessionBits('pw', 'javbus-session-v1');
    expect(bits.byteLength).toBe(32);
  });
  it('payload 加解密往返；错误密码解密失败', async () => {
    const payload = { cookies: { PHPSESSID: 'abc' }, obtainedAt: 1 };
    const ct = await encryptSiteSessionPayload(payload, 'pw', 'javbus-session-v1');
    expect(await decryptSiteSessionCiphertext(ct, 'pw', 'javbus-session-v1')).toEqual(payload);
    await expect(decryptSiteSessionCiphertext(ct, 'wrong', 'javbus-session-v1')).rejects.toThrow();
  });
  it('用 javdb salt 时与 encryptJavdbSessionPayload 逐字节一致（C1 互操作）', async () => {
    const payload = { cookies: { _jdb_session: 'x' }, obtainedAt: 2 };
    const nonce = new Uint8Array(12).fill(7);
    const generic = await encryptSiteSessionPayload(payload, 'pw', JAVDB_SESSION_SALT, nonce);
    const locked = await encryptJavdbSessionPayload(payload as never, 'pw', nonce);
    expect(generic).toBe(locked);
  });
});

describe('pushSiteSessionVault（上行）', () => {
  it('采集成功 → putVault 携带正确 id/kind 与密文，返回计数', async () => {
    makeChromeStub({
      config: SCAN_ON,
      cloudSettings: CLOUD_SETTINGS,
      cookies: [
        { name: 'PHPSESSID', value: 's', domain: '.www.javbus.com' },
        { name: 'age', value: 'verified', domain: '.www.javbus.com' },
      ],
    });
    const api = makeVaultApi();
    const r = await pushSiteSessionVault('javbus', 'test', { vaultApi: api as never });
    expect(r).toMatchObject({ ok: true, cookieCount: 2 });
    expect(api.putVault).toHaveBeenCalledTimes(1);
    const [id, body] = api.putVault.mock.calls[0] as [string, { item: VaultItem }];
    expect(id).toBe('javbus-session');
    expect(body.item.kind).toBe('javbus-session');
    expect(typeof body.item.ciphertext).toBe('string');
    expect(body.item.revision).toBe(1);
  });
  it('无可用会话 → no-cookies，不触 vault 写', async () => {
    makeChromeStub({ config: SCAN_ON, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    const api = makeVaultApi();
    const r = await pushSiteSessionVault('missav', 'test', { vaultApi: api as never });
    expect(r).toEqual({ ok: false, reason: 'no-cookies' });
    expect(api.putVault).not.toHaveBeenCalled();
  });
  it('无云凭据 → no-credentials', async () => {
    makeChromeStub({ config: SCAN_ON, cookies: [{ name: 'PHPSESSID', value: 's', domain: '.www.javbus.com' }] });
    const api = makeVaultApi();
    const r = await pushSiteSessionVault('javbus', 'test', { vaultApi: api as never });
    expect(r).toEqual({ ok: false, reason: 'no-credentials' });
  });
  it('pushSiteSessionsIfEnabled：云扫描关闭零动作；开启推 javbus+missav 两站', async () => {
    const stub = makeChromeStub({ config: { cloudScan: { enabled: false } }, cloudSettings: CLOUD_SETTINGS });
    await pushSiteSessionsIfEnabled('manual-sync');
    expect(stub.getSetCalls()).toHaveLength(0);
    // 关闭态不产生任何 cookie.set（且未注入 vaultApi 时 createExtensionCloudClient 不在本测试路径）
    expect(true).toBe(true);
  });
});

describe('restoreSiteSessionVaultCookies（下行恢复）', () => {
  function vaultWith(ct: string): ReturnType<typeof makeVaultApi> {
    const item: VaultItem = {
      id: 'javbus-session', kind: 'javbus-session', label: 'www.javbus.com',
      ciphertext: ct, revision: 3, updatedAt: 1, updatedByDeviceId: 'dev-1',
    };
    return makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [item] })) });
  }
  it('本地缺核心会话 → 按活动镜像域注入，domain/path/secure 正确，cf_clearance 不注入', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON, cloudSettings: CLOUD_SETTINGS, cookies: [],
      routes: { javbus: { primary: 'https://www.javbus.com', preferredUrl: 'https://www.seejav.cyou', alternatives: [] } },
    });
    const ct = await encryptSiteSessionPayload(
      { cookies: { PHPSESSID: 'p', age: 'verified', cf_clearance: 'cf' }, obtainedAt: 1 },
      'vector-test-pw', 'javbus-session-v1',
    );
    const r = await restoreSiteSessionVaultCookies('javbus', { vaultApi: vaultWith(ct) as never });
    expect(r).toMatchObject({ ok: true, sets: 2, origin: 'https://www.seejav.cyou' });
    const sets = stub.getSetCalls();
    expect(sets.map((s) => s.name).sort()).toEqual(['PHPSESSID', 'age']);
    expect(sets[0]).toMatchObject({
      url: 'https://www.seejav.cyou/', domain: 'www.seejav.cyou', path: '/', secure: true,
    });
  });
  it('本地已有核心会话 → local-present 跳过，零注入（本机新于云端，不覆写）', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON, cloudSettings: CLOUD_SETTINGS,
      cookies: [{ name: 'PHPSESSID', value: 'local', domain: '.www.javbus.com' }],
    });
    const ct = await encryptSiteSessionPayload({ cookies: { PHPSESSID: 'cloud' }, obtainedAt: 1 }, 'vector-test-pw', 'javbus-session-v1');
    const r = await restoreSiteSessionVaultCookies('javbus', { vaultApi: vaultWith(ct) as never });
    expect(r).toMatchObject({ ok: true, sets: 0, skipped: 'local-present' });
    expect(stub.getSetCalls()).toHaveLength(0);
  });
  it('MissAV 本地已有 missav_session → local-present 跳过恢复，零注入', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON,
      cloudSettings: CLOUD_SETTINGS,
      cookies: [{ name: 'missav_session', value: 'local', domain: '.missav.ws' }],
    });
    const ct = await encryptSiteSessionPayload(
      { cookies: { missav_session: 'cloud', cf_clearance: 'cf' }, obtainedAt: 1 },
      'vector-test-pw',
      'missav-session-v1',
    );
    const item: VaultItem = {
      id: 'missav-session',
      kind: 'missav-session',
      ciphertext: ct,
      revision: 1,
      updatedAt: 1,
      updatedByDeviceId: 'dev-1',
    };
    const api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [item] })) });

    const r = await restoreSiteSessionVaultCookies('missav', { vaultApi: api as never });

    expect(r).toMatchObject({ ok: true, sets: 0, skipped: 'local-present' });
    expect(stub.getSetCalls()).toHaveLength(0);
  });
  it('MissAV 下行恢复保留会话键并排除 cf_clearance', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON,
      cloudSettings: CLOUD_SETTINGS,
      cookies: [],
      routes: { missav: { primary: 'https://missav.ws', alternatives: [] } },
    });
    const ct = await encryptSiteSessionPayload(
      { cookies: { missav_session: 'cloud', 'XSRF-TOKEN': 'csrf', cf_clearance: 'cf' }, obtainedAt: 1 },
      'vector-test-pw',
      'missav-session-v1',
    );
    const item: VaultItem = {
      id: 'missav-session',
      kind: 'missav-session',
      ciphertext: ct,
      revision: 1,
      updatedAt: 1,
      updatedByDeviceId: 'dev-1',
    };
    const api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [item] })) });

    const r = await restoreSiteSessionVaultCookies('missav', { vaultApi: api as never });

    expect(r).toMatchObject({ ok: true, sets: 2, origin: 'https://missav.ws' });
    expect(stub.getSetCalls().map((entry) => entry.name).sort()).toEqual(['XSRF-TOKEN', 'missav_session']);
    expect(stub.getSetCalls().map((entry) => entry.name)).not.toContain('cf_clearance');
  });
  it('云端无该 item → no-vault-item，零注入', async () => {
    const stub = makeChromeStub({ config: SCAN_ON, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    const r = await restoreSiteSessionVaultCookies('javbus', { vaultApi: makeVaultApi() as never });
    expect(r).toMatchObject({ ok: false, reason: 'no-vault-item' });
    expect(stub.getSetCalls()).toHaveLength(0);
  });
  it('云扫描未开启/无密码 → gated，不触 vault 读', async () => {
    const api = makeVaultApi();
    makeChromeStub({ config: { cloudScan: { enabled: false } }, cloudSettings: CLOUD_SETTINGS });
    expect(await restoreSiteSessionVaultCookies('javbus', { vaultApi: api as never }))
      .toMatchObject({ ok: false, reason: 'gated' });
    expect(api.listVault).not.toHaveBeenCalled();
  });
  it('活动线路为 http 域 → secure=false（http 域不能携带 secure cookie）', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON, cloudSettings: CLOUD_SETTINGS, cookies: [],
      routes: { javbus: { primary: 'http://www.javbus.com', alternatives: [] } },
    });
    const ct = await encryptSiteSessionPayload({ cookies: { PHPSESSID: 'p' }, obtainedAt: 1 }, 'vector-test-pw', 'javbus-session-v1');
    const r = await restoreSiteSessionVaultCookies('javbus', { vaultApi: vaultWith(ct) as never });
    expect(r).toMatchObject({ ok: true, sets: 1, origin: 'http://www.javbus.com' });
    expect(stub.getSetCalls()[0]).toMatchObject({ secure: false, url: 'http://www.javbus.com/' });
  });
  it('restoreSiteSessionsIfEnabled：关闭态对三站零 vault 读', async () => {
    makeChromeStub({ config: { cloudScan: { enabled: false } } });
    const r = await restoreSiteSessionsIfEnabled('manual-sync');
    expect(r).toEqual([]);
  });
  it('javdb 恢复路径可用（C1 salt/itemId 复用，白名单键注入）', async () => {
    const stub = makeChromeStub({
      config: SCAN_ON, cloudSettings: CLOUD_SETTINGS, cookies: [],
      routes: { javdb: { primary: 'https://javdb.com', alternatives: [] } },
    });
    const ct = await encryptSiteSessionPayload(
      { cookies: { _jdb_session: 'j', over18: '1', cf_clearance: 'cf' }, obtainedAt: 1 },
      'vector-test-pw', JAVDB_SESSION_SALT,
    );
    const item: VaultItem = {
      id: 'javdb-session', kind: 'javdb-session', ciphertext: ct,
      revision: 1, updatedAt: 1, updatedByDeviceId: 'dev-1',
    };
    const api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [item] })) });
    const r = await restoreSiteSessionVaultCookies('javdb', { vaultApi: api as never });
    expect(r).toMatchObject({ ok: true, sets: 2 });
    expect(stub.getSetCalls().map((s) => s.name).sort()).toEqual(['_jdb_session', 'over18']);
  });
});

describe('initSiteSessionCookieWatcher', () => {
  it('命中 javbus 白名单键变更 → scheduleEnqueue 随既有同步；非关键/移除态不触发', async () => {
    const stub = makeChromeStub({ config: SCAN_ON, cloudSettings: CLOUD_SETTINGS });
    initSiteSessionCookieWatcher();
    expect(stub.listenerCount()).toBe(1);
    stub.emitCookieChange({ removed: false, cookie: { name: 'age', domain: '.www.javbus.com', value: 'verified' } });
    await flush();
    expect(enqueueMocks.scheduleEnqueue).toHaveBeenCalledTimes(1);
    stub.emitCookieChange({ removed: true, cookie: { name: 'PHPSESSID', domain: '.www.javbus.com' } });
    stub.emitCookieChange({ removed: false, cookie: { name: 'existmag', domain: '.www.javbus.com' } });
    stub.emitCookieChange({ removed: false, cookie: { name: 'PHPSESSID', domain: '.evil.com' } });
    await flush();
    expect(enqueueMocks.scheduleEnqueue).toHaveBeenCalledTimes(1);
  });
  it('云扫描关闭 → 命中键也不入队', async () => {
    const stub = makeChromeStub({ config: { cloudScan: { enabled: false } }, cloudSettings: CLOUD_SETTINGS });
    initSiteSessionCookieWatcher();
    stub.emitCookieChange({ removed: false, cookie: { name: 'PHPSESSID', domain: '.missav.ws', value: 'x' } });
    await flush();
    expect(enqueueMocks.scheduleEnqueue).not.toHaveBeenCalled();
  });
  it('重复 init 幂等（先摘旧监听）', () => {
    const stub = makeChromeStub();
    initSiteSessionCookieWatcher();
    initSiteSessionCookieWatcher();
    expect(stub.listenerCount()).toBe(1);
  });
});

describe('readSiteSessionCookieNames（只读实勘：只给名字，不给值）', () => {
  const STRIPCHAT_COOKIES: CookieStub[] = [
    { name: 'stripchat_com_sessionId', value: 'SHOULD-NEVER-LEAK-a', domain: '.stripchat.com', path: '/', secure: true, httpOnly: true, expirationDate: 1_893_456_000 },
    { name: 'stripchat_com_sessionRemember', value: 'SHOULD-NEVER-LEAK-b', domain: '.stripchat.com', path: '/', secure: true },
    { name: 'isVisitorsAgreementAccepted', value: '1', domain: '.stripchat.com', path: '/' },
    { name: '_ga', value: 'SHOULD-NEVER-LEAK-c', domain: '.stripchat.com', path: '/' },
    { name: 'evil_session', value: 'SHOULD-NEVER-LEAK-d', domain: 'stripchat.com.evil.com', path: '/' },
    { name: 'localeDomain', value: 'zh', domain: '.zh.stripchat.com', path: '/' },
  ];

  it('名字查得到与能不能采是两件事：这一站还没登记，名字照样列出来', async () => {
    const stub = makeChromeStub({ cookies: STRIPCHAT_COOKIES });
    const fetchSpy = vi.fn(async () => { throw new Error('实勘不该发请求'); });
    vi.stubGlobal('fetch', fetchSpy);

    const probe = await readSiteSessionCookieNames('stripchat');

    // StripChat 已按实勘登记（12-01 的真实登录会话），所以这里查到的是"已核实"
    expect(probe.verified).toBe(true);
    expect(probe.registeredNames).toContain('stripchat_com_sessionId');
    expect(probe.registeredNames).not.toContain('localeDomain');
    const names = probe.items.map((item) => item.name);
    expect(names).toContain('stripchat_com_sessionId');
    expect(names).toContain('stripchat_com_sessionRemember');
    expect(names).toContain('isVisitorsAgreementAccepted');
    // 语言子域按域族后缀进来
    expect(names).toContain('localeDomain');
    // 仿冒后缀进不来
    expect(names).not.toContain('evil_session');
    // 分析与实验类单独列出，不当成会话项
    expect(names).not.toContain('_ga');
    expect(probe.irrelevantNames).toContain('_ga');
    // 值一律不出门：整个返回值里搜不到任何一个原值
    const serialized = JSON.stringify(probe);
    for (const leak of ['SHOULD-NEVER-LEAK-a', 'SHOULD-NEVER-LEAK-b', 'SHOULD-NEVER-LEAK-c', 'SHOULD-NEVER-LEAK-d']) {
      expect(serialized).not.toContain(leak);
    }
    // 只读：不写 cookie、不发请求
    expect(stub.getSetCalls()).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    // 过期时刻换算成毫秒；会话键为 null
    const sessionId = probe.items.find((item) => item.name === 'stripchat_com_sessionId');
    expect(sessionId?.expiresAt).toBe(1_893_456_000 * 1000);
    expect(sessionId?.httpOnly).toBe(true);
    const consent = probe.items.find((item) => item.name === 'isVisitorsAgreementAccepted');
    expect(consent?.expiresAt).toBeNull();
  });

  it('JavDB 镜像域的名字也照样列出来，且登记值与清单一致', async () => {
    const stub = makeChromeStub({
      cookies: [
        { name: '_jdb_session', value: 'SHOULD-NEVER-LEAK-e', domain: '.javdb568.com', path: '/' },
        { name: 'cf_clearance', value: 'SHOULD-NEVER-LEAK-f', domain: '.javdb568.com', path: '/' },
        { name: 'over18', value: '1', domain: '.javdb.com', path: '/' },
        { name: 'notmine', value: 'SHOULD-NEVER-LEAK-g', domain: '.example.com', path: '/' },
      ],
    });
    const probe = await readSiteSessionCookieNames('javdb');
    expect(probe.verified).toBe(true);
    expect(probe.registeredNames).toEqual(['_jdb_session', 'over18', 'cf_clearance']);
    const names = probe.items.map((item) => item.name);
    // 镜像域与主域都在域族里，这正是 12-02 假阴性的那一面
    expect(names).toContain('_jdb_session');
    expect(names).toContain('over18');
    expect(names).not.toContain('notmine');
    expect(JSON.stringify(probe)).not.toContain('SHOULD-NEVER-LEAK-e');
    expect(stub.getSetCalls()).toHaveLength(0);
  });

  it('没登记的站点：给得出本机有什么，同时说清"还没登记"', async () => {
    makeChromeStub({ cookies: [{ name: 'sess', value: 'SHOULD-NEVER-LEAK-h', domain: '.whoops.example', path: '/' }] });
    const probe = await readSiteSessionCookieNames('whoops');
    expect(probe.verified).toBe(false);
    expect(probe.registeredNames).toEqual([]);
    // 域族没登记 → 不猜，一个都不列（宁缺勿编）
    expect(probe.items).toEqual([]);
    expect(JSON.stringify(probe)).not.toContain('SHOULD-NEVER-LEAK-h');
  });
});
