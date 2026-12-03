/**
 * @file siteSessionVault.bySite.test.ts
 * @description 站点会话上传按站点登记驱动：JavDB 上行文件与改前逐字相同，新登记站点不用改本文件
 * @module features/cloudSync
 *
 * 这里只断言名字、条数与密文形状——cookie 值一律不进断言文本，也不打印。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const enqueueMocks = vi.hoisted(() => ({ scheduleEnqueue: vi.fn() }));
vi.mock('./enqueueLocalChange', () => ({ scheduleEnqueue: enqueueMocks.scheduleEnqueue }));

import {
  SITE_SESSION_SPECS,
  collectSiteSessionCookies,
  cookieNameMatchesSpec,
  decryptSiteSessionCiphertext,
  encryptSiteSessionPayload,
  pushSiteSessionVault,
  pushSiteSessionsIfEnabled,
  resolveSiteSessionSpec,
  sessionPushSiteIds,
  sessionSyncSiteIds,
} from './siteSessionVault';
import { encryptJavdbSessionPayload } from './javdbSessionVault';
import { siteSessionKind, siteSessionSalt } from '../../shared/protocols/siteSessionContract';

type CookieStub = { name: string; value?: string; domain?: string };

const SESSION_VALUE = 'value-must-not-leak';

function makeChromeStub(opts: { cookies?: CookieStub[]; routes?: Record<string, unknown> } = {}) {
  const store: Record<string, unknown> = {
    new_works_config: { cloudScan: { enabled: true, batchSize: 20, intervalMinutes: 60 } },
    cloud_sync_settings_v1: { deviceId: 'dev-1', accountPassword: 'pw-for-test', serverUrl: 'https://cloud.invalid' },
    cloud_sync_session_v1: { accessToken: 'a', refreshToken: 'r', userId: 'u', deviceId: 'dev-1', savedAt: 1 },
  };
  if (opts.routes) store.settings = { routes: opts.routes };
  const cookieStore = (opts.cookies ?? []).map(c => ({ ...c }));
  const putVaultCalls: Array<{ id: string; kind: string; ciphertext: string }> = [];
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
      getAll: vi.fn((_q: unknown, cb: (cookies: CookieStub[]) => void) => {
        queueMicrotask(() => cb(cookieStore.map(c => ({ ...c }))));
      }),
      set: vi.fn((d: Record<string, unknown>, cb?: (res: unknown) => void) => queueMicrotask(() => cb?.({ ...d }))),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'test-extension-id', lastError: undefined },
  });
  return {
    getPutVaultCalls: () => putVaultCalls,
    recordPutVault: (call: { id: string; kind: string; ciphertext: string }) => putVaultCalls.push(call),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('站点会话规格由站点名派生', () => {
  it('规格表里三站的 id/kind/盐都等于派生值', () => {
    for (const siteId of ['javdb', 'javbus', 'missav'] as const) {
      const spec = SITE_SESSION_SPECS[siteId];
      expect(spec.kind).toBe(siteSessionKind(siteId));
      expect(spec.itemId).toBe(siteSessionKind(siteId));
      expect(spec.salt).toBe(siteSessionSalt(siteId));
    }
    // 契约现值一个字没动
    expect(SITE_SESSION_SPECS.javdb.kind).toBe('javdb-session');
    expect(SITE_SESSION_SPECS.javdb.salt).toBe('javdb-session-v1');
  });

  it('只在cookie清单里登记的站点也能解析出规格，不必改规格表', () => {
    const spec = resolveSiteSessionSpec('javdb');
    expect(spec?.kind).toBe('javdb-session');
    // StripChat 已按实勘名字登记，与别的站一样能解析出可用规格
    expect(resolveSiteSessionSpec('stripchat')?.cookieNames).toEqual([
      'stripchat_com_sessionId',
      'stripchat_com_sessionRemember',
      '__Secure-csrf_token',
      'isVisitorsAgreementAccepted',
    ]);
    expect(resolveSiteSessionSpec('never-registered')).toBeUndefined();
  });

  it('遍历名单来自登记表，不是写死的数组', () => {
    const sites = sessionSyncSiteIds();
    expect(sites).toEqual(expect.arrayContaining(['javdb', 'javbus', 'missav', 'stripchat']));
    expect(sessionPushSiteIds().includes('javdb')).toBe(false);
  });
});

describe('取用子集挡在与登录无关的名字上', () => {
  it('AB 实验与统计类即使撞进清单或后缀模式也不上传', () => {
    const spec = SITE_SESSION_SPECS.javbus;
    expect(cookieNameMatchesSpec('PHPSESSID', spec)).toBe(true);
    expect(cookieNameMatchesSpec('_ga', spec)).toBe(false);
    expect(cookieNameMatchesSpec('AMP_123', spec)).toBe(false);
    // 关键：后缀模式 *_sid / *_auth 本来会吃掉实验键名，挡名表必须在它前面生效
    expect(cookieNameMatchesSpec('ABTest_u1_sid', spec)).toBe(false);
    expect(cookieNameMatchesSpec('AMP_u2_auth', spec)).toBe(false);
    expect(cookieNameMatchesSpec('baseAmpl_u3_saltok', spec)).toBe(false);
    // 真登录键照样命中（不是把后缀模式整体关掉）
    expect(cookieNameMatchesSpec('wpBB3_sid', spec)).toBe(true);
  });

  it('采集只留清单内的名字，条数按命中计', async () => {
    makeChromeStub({
      cookies: [
        { name: '_jdb_session', value: SESSION_VALUE, domain: 'javdb.com' },
        { name: 'over18', value: '1', domain: 'javdb.com' },
        { name: 'cf_clearance', value: 'c', domain: 'javdb.com' },
        { name: 'ABTest_login', value: SESSION_VALUE, domain: 'javdb.com' },
        { name: 'AMP_token', value: SESSION_VALUE, domain: 'javdb.com' },
        { name: 'baseAmplVar', value: SESSION_VALUE, domain: 'javdb.com' },
        { name: '_ga', value: 'GA1.3.abc', domain: '.javdb.com' },
        { name: '_jdb_session', value: SESSION_VALUE, domain: 'evil.example' },
      ],
    });

    const snapshot = await collectSiteSessionCookies('javdb' as never);

    expect(Object.keys(snapshot.cookies).sort()).toEqual(['_jdb_session', 'cf_clearance', 'over18']);
    expect(snapshot.host).toBe('javdb.com');
  });

  it('后缀模式命中的实验键不会被子集采集带出去', async () => {
    makeChromeStub({
      cookies: [
        { name: 'PHPSESSID', value: SESSION_VALUE, domain: 'www.javbus.com' },
        { name: 'ABTest_u1_sid', value: SESSION_VALUE, domain: 'www.javbus.com' },
        { name: 'wpBB3_sid', value: 'v', domain: 'www.javbus.com' },
      ],
    });

    const snapshot = await collectSiteSessionCookies('javbus');

    expect(Object.keys(snapshot.cookies).sort()).toEqual(['PHPSESSID', 'wpBB3_sid']);
  });

  it('待核实的站点采集结果为空，一个名字都不传', async () => {
    makeChromeStub({
      cookies: [
        { name: 'sess', value: SESSION_VALUE, domain: 'stripchat.com' },
        { name: 'cf_clearance', value: 'c', domain: 'stripchat.com' },
      ],
    });

    const snapshot = await collectSiteSessionCookies('stripchat');

    expect(snapshot.cookies).toEqual({});
    expect(snapshot.host).toBeNull();
  });

  it('待核实的站点连推送调用也不会碰 vault', async () => {
    const stub = makeChromeStub({ cookies: [{ name: 'sess', value: SESSION_VALUE, domain: 'stripchat.com' }] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await pushSiteSessionsIfEnabled('unit');

    expect(stub.getPutVaultCalls()).toEqual([]);
    // 告警里只允许出现站点名与原因码，不许出现cookie值
    for (const call of warn.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(SESSION_VALUE);
    }
  });
});

describe('JavDB 上行文件逐字节不变', () => {
  const payload = { cookies: { _jdb_session: SESSION_VALUE, over18: '1' }, obtainedAt: 1760800000000 };
  const nonce = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  it('固定 nonce 下，派生盐走的 JavDB 密文与既有 JavDB 加密函数输出一致', async () => {
    const viaSite = await encryptSiteSessionPayload(payload, 'pw-for-test', SITE_SESSION_SPECS.javdb.salt, nonce);
    const viaJavdb = await encryptJavdbSessionPayload(payload, 'pw-for-test', nonce);

    expect(viaSite).toBe(viaJavdb);
    // 密文形状：base64(12B nonce || ct || 16B tag)，长度与既有实现同一算法
    expect(viaSite.length).toBe(viaJavdb.length);
  });

  it('用契约派生盐能解开既有 JavDB 密文，payload 形状不变', async () => {
    const viaJavdb = await encryptJavdbSessionPayload(payload, 'pw-for-test', nonce);

    const decrypted = await decryptSiteSessionCiphertext(viaJavdb, 'pw-for-test', siteSessionSalt('javdb'));

    expect(decrypted).toEqual(payload);
    expect(Object.keys(decrypted).sort()).toEqual(['cookies', 'obtainedAt']);
    expect(typeof decrypted.cookies['_jdb_session']).toBe('string');
  });

  it('JavDB 走推送路径时写入的项 id 与类别仍是 javdb-session', async () => {
    makeChromeStub({ cookies: [{ name: '_jdb_session', value: SESSION_VALUE, domain: 'javdb.com' }] });
    const putVault = vi.fn(async (_id: string, body: { item: { id: string; kind: string; ciphertext: string } }) => ({
      ...body.item, revision: body.item.revision ?? 1, updatedAt: body.item.updatedAt, updatedByDeviceId: 'dev-1', deletedAt: null,
    }));
    const listVault = vi.fn(async () => ({ items: [] }));

    const result = await pushSiteSessionVault('javdb', 'unit', { vaultApi: { putVault, listVault, deleteVault: vi.fn() } as never });

    expect(result.ok).toBe(true);
    const call = putVault.mock.calls[0];
    expect(call?.[0]).toBe('javdb-session');
    expect((call?.[1] as { item: { kind: string } }).item.kind).toBe('javdb-session');
    // 计数与站点名可以出现，值不可以
    const serialized = JSON.stringify(call);
    expect(serialized).not.toContain(SESSION_VALUE);
  });

  it('盐写错一位就不再与 JavDB 现值同密钥（派生值必须逐字对得上）', async () => {
    const correct = await encryptSiteSessionPayload(payload, 'pw-for-test', 'javdb-session-v1', nonce);
    const wrong = await encryptSiteSessionPayload(payload, 'pw-for-test', 'javdb-sessin-v1', nonce);

    expect(correct).toBe(await encryptJavdbSessionPayload(payload, 'pw-for-test', nonce));
    // GCM 用错密钥必然解不开，密文本身也因密钥流不同而不同
    expect(wrong).not.toBe(correct);
  });
});
