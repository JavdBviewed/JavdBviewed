/**
 * @file javdbSessionVault.test.ts
 * @description 10-19 线 2：javdb 会话 cookie 采集 + 云端 vault 桥接（A.2）单测
 *
 * C1 互操作向量（与线 1 /tmp/c1vec/main.go 定案一致，逐字锁）：
 * salt="javdb-session-v1"（16B）/ PBKDF2-HMAC-SHA512 / 210000 / 32B key
 * AES-256-GCM / 12B nonce / ct=base64(nonce||ct||tag)
 * 日志纪律：只断言布尔/计数/原因码（凭据零回显，不进日志）
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@javdb/sync-client';
import { SITE_LINE_TYPE_META } from '../../shared/siteLines';
import type { VaultItem } from '@javdb/sync-protocol';

const enqueueMocks = vi.hoisted(() => ({
  scheduleEnqueue: vi.fn(),
}));
vi.mock('./enqueueLocalChange', () => ({ scheduleEnqueue: enqueueMocks.scheduleEnqueue }));

import {
  JAVDB_MIRROR_HOSTS,
  JAVDB_SESSION_COOKIE_WHITELIST,
  JAVDB_SESSION_PBKDF2_ITERATIONS,
  JAVDB_SESSION_SALT,
  JAVDB_SESSION_VAULT_ITEM_ID,
  JAVDB_SESSION_VAULT_KIND,
  collectJavdbSessionCookies,
  decryptJavdbSessionCiphertext,
  deleteJavdbSessionVault,
  deriveJavdbSessionBits,
  encryptJavdbSessionPayload,
  fetchJavdbSessionVaultStatus,
  filterJavdbSessionCookies,
  hostMatchesJavdbFamily,
  initJavdbSessionCookieWatcher,
  pushJavdbSessionVault,
  pushJavdbSessionVaultIfEnabled,
  pushJavdbSessionVaultManual,
  readCloudScanConfig,
} from './javdbSessionVault';

type CookieStub = { name: string; value?: string; domain?: string; hostOnly?: boolean };

function makeChromeStub(opts: { cookies?: CookieStub[]; config?: unknown; cloudSettings?: Record<string, unknown> } = {}) {
  const store: Record<string, unknown> = {};
  if (opts.config !== undefined) store.new_works_config = opts.config;
  if (opts.cloudSettings) {
    store.cloud_sync_settings_v1 = opts.cloudSettings;
    store.cloud_sync_session_v1 = { accessToken: 'test-access', refreshToken: 'test-refresh', userId: 'test-user', deviceId: opts.cloudSettings.deviceId, savedAt: 1 };
  }
  const cookieStore: CookieStub[] = (opts.cookies ?? []).map((c) => ({ ...c }));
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
    },
    cookies: {
      getAll: vi.fn((_q: unknown, cb: (cookies: CookieStub[]) => void) => {
        queueMicrotask(() => cb(cookieStore.map((c) => ({ ...c }))));
      }),
      onChanged: {
        addListener: vi.fn((l: (change: unknown) => void) => {
          listeners.push(l);
        }),
        removeListener: vi.fn((l: (change: unknown) => void) => {
          const i = listeners.indexOf(l);
          if (i >= 0) listeners.splice(i, 1);
        }),
      },
    },
    runtime: { id: 'test-extension-id', lastError: undefined },
  });
  return {
    emitCookieChange: (change: unknown) => {
      for (const l of [...listeners]) l(change);
    },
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

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('javdbSessionVault C1 加密互操作', () => {
  it('锁值常量与线 1 一致（salt/迭代/白名单/域家族/vault id+kind）', () => {
    expect(JAVDB_SESSION_SALT).toBe('javdb-session-v1');
    expect(JAVDB_SESSION_PBKDF2_ITERATIONS).toBe(210000);
    expect(JAVDB_SESSION_COOKIE_WHITELIST).toEqual(['_jdb_session', 'cf_clearance', 'over18']);
    // 12-02 改锁：`javbus.com` 是 JavBus 的主域，不属于 JavDB 家族——留在这一列里会让
    // filterJavdbSessionCookies 把 JavBus 域上的 cookie（含 Cloudflare 通用名 cf_clearance）
    // 当成 JavDB 的自己人采走。这里从 4 域收窄到 3 域是**收紧**判定边界，不是放宽断言；
    // 两站家族不相交由 siteHostFamilyDisjoint.test.ts 那道闸钉住。
    // 12-02 第③项：这一列不再是自己写死的清单，而是**站点注册表里 JavDB 那一行本身**（同引用）。
    // 于是"同族两处登记、改一处漏一处"这个根因没了：线路表 4 项（含 www.javdb.com）现在就是家族清单。
    // 接受集没变——www.javdb.com 本来就通过 javdb.com 的点分隔后缀命中（用例见 siteHostFamilyDisjoint.test.ts）。
    expect(JAVDB_MIRROR_HOSTS).toBe(SITE_LINE_TYPE_META.javdb.builtinHosts);
    expect([...JAVDB_MIRROR_HOSTS]).toEqual(['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com']);
    expect(JAVDB_SESSION_VAULT_ITEM_ID).toBe('javdb-session');
    expect(JAVDB_SESSION_VAULT_KIND).toBe('javdb-session');
  });

  it('PBKDF2 密钥 hex 与线 1 Go 向量逐字一致', async () => {
    const bits = await deriveJavdbSessionBits('vector-test-pw');
    expect(bits.byteLength).toBe(32);
    expect(toHex(bits)).toBe('6ff2f42eb4db26af734f39b73fd49a60577e52a511d16f61692d9d7b615f53b0');
  });

  it('固定 nonce 密文 b64 与线 1 Go 向量逐字一致 + 解密往返', async () => {
    const payload = { cookies: { auth_token: 'abc123', locale: 'zh' }, obtainedAt: 1760800000000 };
    const nonce = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const b64 = await encryptJavdbSessionPayload(payload, 'vector-test-pw', nonce);
    expect(b64).toBe(
      'AQIDBAUGBwgJCgsMp0K4z4fVut4pv/epKB/fHdgVK9dZTfJEAr7u8pkY+o1xUi9068FwLNlPpFZT7PynSwFBtiY3MflsLNWkAvc64KPmEPfz9u5TW63qDhNRL1aGlRus+6lSgjVpwbs=',
    );
    const back = await decryptJavdbSessionCiphertext(b64, 'vector-test-pw');
    expect(back).toEqual(payload);
  });

  it('错误密码解密必败（GCM 认证性）', async () => {
    const b64 = await encryptJavdbSessionPayload(
      { cookies: { a: 'b' }, obtainedAt: 1 },
      'vector-test-pw',
    );
    await expect(decryptJavdbSessionCiphertext(b64, 'wrong-pw')).rejects.toThrow();
  });
});

describe('javdbSessionVault cookie 过滤（纯函数）', () => {
  it('白名单 3 项 + javdb 域家族取交集；label host=首个命中域', () => {
    const snap = filterJavdbSessionCookies([
      { name: '_jdb_session', value: 'S1', domain: '.javdb570.com' },
      { name: 'cf_clearance', value: 'CF1', domain: 'javdb570.com' },
      { name: 'over18', value: '1', domain: '.javdb.com' },
      { name: 'list_mode', value: 'all', domain: '.javdb570.com' },
      { name: 'theme', value: 'dark', domain: '.javdb570.com' },
      { name: '_jdb_session', value: 'OTHER', domain: '.evil.com' },
    ]);
    expect(snap.cookies).toEqual({ _jdb_session: 'S1', cf_clearance: 'CF1', over18: '1' });
    expect(snap.host).toBe('javdb570.com');
  });

  it('子域命中（sub.javdb.com）与仿冒后缀拒绝（javdb.com.evil.com）', () => {
    expect(hostMatchesJavdbFamily('sub.javdb.com')).toBe(true);
    expect(hostMatchesJavdbFamily('javdb570.com')).toBe(true);
    expect(hostMatchesJavdbFamily('javdb.com.evil.com')).toBe(false);
    expect(hostMatchesJavdbFamily('evil.com')).toBe(false);
  });

  // 12-02：这一路与数据同步页探针共用同一处域族判定，镜像换号不再两头不一致
  it('换号镜像命中，四类仿冒写法照样拒绝', () => {
    expect(hostMatchesJavdbFamily('javdb568.com')).toBe(true);
    expect(hostMatchesJavdbFamily('.www.javdb568.com')).toBe(true);
    expect(hostMatchesJavdbFamily('eviljavdb.com')).toBe(false);
    expect(hostMatchesJavdbFamily('javdb568.evil.com')).toBe(false);
    expect(hostMatchesJavdbFamily('javdb568.com.')).toBe(false);
    expect(hostMatchesJavdbFamily('javdb.cc')).toBe(false);
  });

  it('空输入 → 空子集 + host null', () => {
    const snap = filterJavdbSessionCookies([]);
    expect(snap.cookies).toEqual({});
    expect(snap.host).toBeNull();
  });
});

describe('javdbSessionVault 配置读取（new_works_config.cloudScan）', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('缺省 = 关/20/60', async () => {
    makeChromeStub({});
    expect(await readCloudScanConfig()).toEqual({ enabled: false, batchSize: 20, intervalMinutes: 60 });
  });

  it('显式值透传', async () => {
    makeChromeStub({ config: { cloudScan: { enabled: true, batchSize: 50, intervalMinutes: 90 } } });
    expect(await readCloudScanConfig()).toEqual({ enabled: true, batchSize: 50, intervalMinutes: 90 });
  });

  it('越界夹取（batchSize 1-50 / intervalMinutes 60-1440）', async () => {
    makeChromeStub({ config: { cloudScan: { batchSize: 999, intervalMinutes: 0 } } });
    expect(await readCloudScanConfig()).toEqual({ enabled: false, batchSize: 50, intervalMinutes: 60 });
  });

  it('旧存量值夹取（存 10→60 / 存 80 批→50）', async () => {
    makeChromeStub({ config: { cloudScan: { batchSize: 80, intervalMinutes: 10 } } });
    expect(await readCloudScanConfig()).toEqual({ enabled: false, batchSize: 50, intervalMinutes: 60 });
  });

  it('垃圾形状 → 缺省（不抛）', async () => {
    makeChromeStub({ config: 'garbage' });
    expect(await readCloudScanConfig()).toEqual({ enabled: false, batchSize: 20, intervalMinutes: 60 });
  });
});

describe('javdbSessionVault 推送门控', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('无已存云密码 → no-credentials（不触 vault api）', async () => {
    makeChromeStub({ cloudSettings: { ...CLOUD_SETTINGS, accountPassword: '' }, cookies: [{ name: '_jdb_session', value: 'S', domain: '.javdb570.com' }] });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVault('test', { vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'no-credentials' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('白名单 cookie 为零 → no-cookies（不触 vault api）', async () => {
    makeChromeStub({ cloudSettings: CLOUD_SETTINGS, cookies: [{ name: 'theme', value: 'dark', domain: '.javdb570.com' }] });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVault('test', { vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'no-cookies' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('成功路径：vault 项 id/kind/label=采集 host，密文可解密回原 payload，protocolVersion 在位', async () => {
    makeChromeStub({
      cloudSettings: CLOUD_SETTINGS,
      cookies: [{ name: '_jdb_session', value: 'S-live', domain: '.javdb570.com' }],
    });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r.ok).toBe(true);
    expect(api.putVault).toHaveBeenCalledTimes(1);
    const [id, body] = api.putVault.mock.calls[0] as unknown as [string, { protocolVersion: number; item: VaultItem }];
    expect(id).toBe('javdb-session');
    expect(body.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(body.item.id).toBe('javdb-session');
    expect(body.item.kind).toBe('javdb-session');
    expect(body.item.label).toBe('javdb570.com');
    expect(body.item.revision).toBe(1);
    expect(body.item.updatedByDeviceId).toBe('dev-1');
    expect(typeof body.item.updatedAt).toBe('number');
    const plain = await decryptJavdbSessionCiphertext(body.item.ciphertext, CLOUD_SETTINGS.accountPassword);
    expect(plain.cookies).toEqual({ _jdb_session: 'S-live' });
    expect(typeof plain.obtainedAt).toBe('number');
  });

  it('putVault 失败 → push-failed（不外抛）', async () => {
    makeChromeStub({
      cloudSettings: CLOUD_SETTINGS,
      cookies: [{ name: '_jdb_session', value: 'S', domain: '.javdb570.com' }],
    });
    const api = makeVaultApi({ putVault: vi.fn(async () => { throw new Error('boom'); }) });
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'push-failed' });
  });

  it('collectJavdbSessionCookies 走 chrome.cookies.getAll（回调形态）', async () => {
    // 夹具原来用的是 javbus.com——那正是本次要摘掉的跨站污染，改回 JavDB 自己的镜像域，
    // 这条用例的本意只是验证 getAll 的回调形态与首个命中域被记为 host。
    const stub = makeChromeStub({ cookies: [{ name: 'over18', value: '1', domain: 'javdb570.com' }] });
    const snap = await collectJavdbSessionCookies();
    expect(snap.cookies).toEqual({ over18: '1' });
    expect(snap.host).toBe('javdb570.com');
    expect(stub.getStore()).toBeDefined();
  });

  // 12-02：cf_clearance 是 Cloudflare 的通用名，JavDB 与 JavBus 两站都可能出这个名字，
  // 名字白名单挡不住它——只能靠域家族把别站的域挡在外面。
  it('JavBus 域上的 cf_clearance 不再被当成 JavDB 的会话项采走', async () => {
    const stub = makeChromeStub({
      cookies: [
        { name: 'cf_clearance', value: 'from-javbus', domain: '.javbus.com' },
        { name: 'over18', value: '1', domain: '.javbus.com' },
      ],
    });
    const snap = await collectJavdbSessionCookies();
    expect(snap.cookies).toEqual({});
    expect(snap.host).toBeNull();
    expect(stub.getStore()).toBeDefined();
  });

  it('JavDB 自己域上的 cf_clearance 照旧采到（没把这一项一起摘掉）', async () => {
    makeChromeStub({ cookies: [{ name: 'cf_clearance', value: 'from-javdb', domain: '.javdb.com' }] });
    const snap = await collectJavdbSessionCookies();
    expect(Object.keys(snap.cookies)).toEqual(['cf_clearance']);
    expect(snap.host).toBe('javdb.com');
  });
});

describe('javdbSessionVault push revision read-then-bump（云侧 PutVault 静默 no-op 守卫）', () => {
  afterEach(() => vi.unstubAllGlobals());

  const COOKIES = [{ name: '_jdb_session', value: 'S', domain: '.javdb570.com' }];

  function putRevision(api: ReturnType<typeof makeVaultApi>): number {
    const [, body] = api.putVault.mock.calls[0] as unknown as [string, { item: VaultItem }];
    return body.item.revision;
  }

  it('既有项 rev=3 → PUT 正序 rev=4（18091 盘上场景复现）', async () => {
    makeChromeStub({ cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi({
      listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [{ id: 'javdb-session', kind: 'javdb-session', ciphertext: 'stale-ct', revision: 3, updatedAt: 1 }] })),
    });
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r.ok).toBe(true);
    expect(putRevision(api)).toBe(4);
  });

  it('墓碑项（deletedAt 在位）同样正序 bump（移除后重设登录态=期望复活）', async () => {
    makeChromeStub({ cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi({
      listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [{ id: 'javdb-session', kind: 'javdb-session', ciphertext: 'stale-ct', revision: 5, updatedAt: 1, deletedAt: 2 }] })),
    });
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r.ok).toBe(true);
    expect(putRevision(api)).toBe(6);
  });

  it('listVault 读失败 → 明确失败且不猜测 revision 上传', async () => {
    makeChromeStub({ cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi({
      listVault: vi.fn(async () => {
        throw new Error('net');
      }),
    });
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'push-failed' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('既有项脏形状 rev=0 → fallback 1', async () => {
    makeChromeStub({ cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi({
      listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [{ id: 'javdb-session', kind: 'javdb-session', ciphertext: 'stale-ct', revision: 0, updatedAt: 1 }] })),
    });
    const r = await pushJavdbSessionVault('manual-sync', { vaultApi: api });
    expect(r.ok).toBe(true);
    expect(putRevision(api)).toBe(1);
  });
});

describe('javdbSessionVault vault 状态与删除', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('present / absent（无项）/ absent（墓碑）/ error 四态', async () => {
    const item = { id: 'javdb-session', kind: 'javdb-session', ciphertext: 'x', revision: 1, updatedAt: 1 };
    makeChromeStub({});
    let api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [item] })) });
    expect(await fetchJavdbSessionVaultStatus({ vaultApi: api })).toBe('present');

    api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [] })) });
    expect(await fetchJavdbSessionVaultStatus({ vaultApi: api })).toBe('absent');

    api = makeVaultApi({ listVault: vi.fn(async () => ({ protocolVersion: PROTOCOL_VERSION, items: [{ ...item, deletedAt: 2 }] })) });
    expect(await fetchJavdbSessionVaultStatus({ vaultApi: api })).toBe('absent');

    api = makeVaultApi({ listVault: vi.fn(async () => { throw new Error('net'); }) });
    expect(await fetchJavdbSessionVaultStatus({ vaultApi: api })).toBe('error');
  });

  it('删除成功/失败', async () => {
    makeChromeStub({});
    const api = makeVaultApi();
    expect(await deleteJavdbSessionVault({ vaultApi: api })).toEqual({ ok: true });
    expect(api.deleteVault).toHaveBeenCalledWith('javdb-session');
    const bad = makeVaultApi({ deleteVault: vi.fn(async () => { throw new Error('net'); }) });
    expect(await deleteJavdbSessionVault({ vaultApi: bad })).toEqual({ ok: false, reason: 'delete-failed' });
  });
});

describe('javdbSessionVault cookie watcher（background 接线）', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  const enabledConfig = { cloudScan: { enabled: true, batchSize: 20, intervalMinutes: 60 } };

  async function emitAndSettle(change: unknown, stub: ReturnType<typeof makeChromeStub>): Promise<void> {
    stub.emitCookieChange(change);
    await flush();
  }

  it('未开启云扫描 → 白名单 cookie 变更零入队（零自动推送）', async () => {
    const stub = makeChromeStub({ config: {}, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    initJavdbSessionCookieWatcher();
    await emitAndSettle({ cookie: { name: '_jdb_session', domain: '.javdb570.com', value: 'x' }, removed: false }, stub);
    expect(enqueueMocks.scheduleEnqueue).not.toHaveBeenCalled();
  });

  it('开启但无云密码 → 零入队', async () => {
    const stub = makeChromeStub({ config: enabledConfig, cloudSettings: { ...CLOUD_SETTINGS, accountPassword: '' }, cookies: [] });
    initJavdbSessionCookieWatcher();
    await emitAndSettle({ cookie: { name: '_jdb_session', domain: '.javdb570.com', value: 'x' }, removed: false }, stub);
    expect(enqueueMocks.scheduleEnqueue).not.toHaveBeenCalled();
  });

  it('开启+有密码：白名单 cookie 于 javdb 域变更 → 入队一次（随既有同步推送）', async () => {
    const stub = makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    initJavdbSessionCookieWatcher();
    await emitAndSettle({ cookie: { name: 'cf_clearance', domain: 'javdb570.com', value: 'y' }, removed: false }, stub);
    expect(enqueueMocks.scheduleEnqueue).toHaveBeenCalledTimes(1);
    expect(typeof enqueueMocks.scheduleEnqueue.mock.calls[0][0]).toBe('function');
  });

  it('非白名单名 / 非 javdb 域 / removed → 均不入队', async () => {
    const stub = makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    initJavdbSessionCookieWatcher();
    await emitAndSettle({ cookie: { name: 'list_mode', domain: '.javdb570.com', value: 'z' }, removed: false }, stub);
    await emitAndSettle({ cookie: { name: '_jdb_session', domain: '.evil.com', value: 'z' }, removed: false }, stub);
    await emitAndSettle({ cookie: { name: '_jdb_session', domain: '.javdb570.com', value: 'z' }, removed: true }, stub);
    expect(enqueueMocks.scheduleEnqueue).not.toHaveBeenCalled();
  });

  it('init 幂等（重复调用不重复挂监听）', async () => {
    const stub = makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: [] });
    initJavdbSessionCookieWatcher();
    initJavdbSessionCookieWatcher();
    expect(stub.listenerCount()).toBe(1);
  });

  it('pushJavdbSessionVaultIfEnabled：未开启零副作用且永不抛', async () => {
    makeChromeStub({ config: {} });
    await expect(pushJavdbSessionVaultIfEnabled('toggle-on')).resolves.toBeUndefined();
    expect(enqueueMocks.scheduleEnqueue).not.toHaveBeenCalled();
  });
});

describe('javdbSessionVault 手动入口（设置页「设置登录态」按钮，10-28）', () => {
  afterEach(() => vi.unstubAllGlobals());

  const COOKIES = [{ name: '_jdb_session', value: 'S-manual', domain: '.javdb570.com' }];
  const enabledConfig = { cloudScan: { enabled: true, batchSize: 20, intervalMinutes: 60 } };

  it('云扫描未开启 → cloud-scan-disabled（不触 vault api）', async () => {
    makeChromeStub({ config: {}, cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'cloud-scan-disabled' });
    expect(api.listVault).not.toHaveBeenCalled();
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('已开启但无云密码 → no-credentials 透传（不触 vault api）', async () => {
    makeChromeStub({ config: enabledConfig, cloudSettings: { ...CLOUD_SETTINGS, accountPassword: '' }, cookies: COOKIES });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'no-credentials' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('已开启但白名单 cookie 为零 → no-cookies 透传（不触 vault api）', async () => {
    makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: [{ name: 'theme', value: 'dark', domain: '.javdb570.com' }] });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'no-cookies' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('putVault 失败 → push-failed 透传（不外抛）', async () => {
    makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi({ putVault: vi.fn(async () => { throw new Error('boom'); }) });
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'push-failed' });
  });

  it('cookie 采集异常（getAll 同步抛错 → reject）→ push-failed（不外抛，不触 vault api）', async () => {
    makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    (globalThis as { chrome: { cookies: { getAll: unknown } } }).chrome.cookies.getAll = vi.fn(
      (_q: unknown, _cb: (c: unknown[]) => void) => {
        throw new Error('simulated getAll failure');
      },
    );
    const api = makeVaultApi();
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: false, reason: 'push-failed' });
    expect(api.putVault).not.toHaveBeenCalled();
  });

  it('成功路径 → ok + host + cookieCount（reason=manual，vault 项形状不变）', async () => {
    makeChromeStub({ config: enabledConfig, cloudSettings: CLOUD_SETTINGS, cookies: COOKIES });
    const api = makeVaultApi();
    const r = await pushJavdbSessionVaultManual({ vaultApi: api });
    expect(r).toEqual({ ok: true, host: 'javdb570.com', cookieCount: 1 });
    expect(api.putVault).toHaveBeenCalledTimes(1);
    const [id, body] = api.putVault.mock.calls[0] as unknown as [string, { protocolVersion: number; item: VaultItem }];
    expect(id).toBe('javdb-session');
    expect(body.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(body.item.id).toBe('javdb-session');
    expect(body.item.kind).toBe('javdb-session');
  });
});
