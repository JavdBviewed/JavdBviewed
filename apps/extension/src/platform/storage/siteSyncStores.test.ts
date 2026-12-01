/**
 * @file siteSyncStores.test.ts
 * @description 数据同步页新增的三处只读来源与一处写入：计数分组、同步时刻、本机登录态判定
 * @module platform/storage
 */
import { describe, expect, it, vi } from 'vitest';

const storageStub = vi.hoisted(() => {
  const bag: Record<string, unknown> = {};
  return {
    bag,
    getValue: vi.fn(async (key: string, fallback: unknown) => (key in bag ? bag[key] : fallback)),
    setValue: vi.fn(async (key: string, value: unknown) => { bag[key] = value; }),
  };
});

vi.mock('../../utils/storage', () => ({
  getValue: storageStub.getValue,
  setValue: storageStub.setValue,
}));

import {
  normalizeSiteLastSync,
  readSiteLastSync,
  recordSiteSyncCompleted,
} from './siteLastSync';
import { countSiteMovieRowsBySourceSite } from './multisiteDatabase';
import { pickLocalCoreSessionCookies } from '../../features/cloudSync/siteSessionVault';

describe('各站点最近一次同步时刻', () => {
  it('存储内容不可信：坏值当缺席，不猜也不报错', () => {
    expect(normalizeSiteLastSync(null)).toEqual({});
    expect(normalizeSiteLastSync('javdb=昨天')).toEqual({});
    expect(normalizeSiteLastSync({ javdb: '1700000000000', javbus: 0, missav: 'abc', stripchat: 12 }))
      .toEqual({ javdb: 1700000000000, stripchat: 12 });
    expect(normalizeSiteLastSync({ '': 12 })).toEqual({});
  });

  it('没记过就是空表，界面据此显示"从未同步"', async () => {
    storageStub.bag.length = 0;
    delete storageStub.bag['site_last_sync_v1'];
    await expect(readSiteLastSync()).resolves.toEqual({});
  });

  it('记一次只动这一站，别站的时刻不受影响', async () => {
    storageStub.bag.length = 0;
    storageStub.bag['site_last_sync_v1'] = { javbus: 1000 };
    await recordSiteSyncCompleted('javdb', 2000);
    expect(storageStub.bag['site_last_sync_v1']).toEqual({ javbus: 1000, javdb: 2000 });
  });

  it('站点名或时刻无效时什么都不写', async () => {
    storageStub.bag.length = 0;
    storageStub.bag['site_last_sync_v1'] = { javdb: 1000 };
    storageStub.setValue.mockClear();
    await recordSiteSyncCompleted('', 2000);
    await recordSiteSyncCompleted('javbus', 0);
    await recordSiteSyncCompleted('javbus', Number.NaN);
    expect(storageStub.setValue).not.toHaveBeenCalled();
    expect(storageStub.bag['site_last_sync_v1']).toEqual({ javdb: 1000 });
  });
});

describe('番号库按站点计数', () => {
  it('按 ref.siteId 分组数条数，站点名缺失的行归到空串桶', () => {
    const rows = [
      { ref: { siteId: 'javbus' } },
      { ref: { siteId: 'javbus' } },
      { ref: { siteId: 'missav' } },
      { ref: undefined },
      null,
    ] as never[];
    expect(countSiteMovieRowsBySourceSite(rows)).toEqual({ javbus: 2, missav: 1, '': 1 });
  });

  it('空库返回空表，不是各站 0 条', () => {
    expect(countSiteMovieRowsBySourceSite([])).toEqual({});
  });
});

describe('本机有没有这一站的登录态（只读判定）', () => {
  const cookies = [
    { name: '_jdb_session', value: 'v', domain: '.javdb.com', expirationDate: 0 },
    { name: 'locale', value: 'zh', domain: '.javdb.com', expirationDate: 0 },
    { name: 'PHPSESSID', value: '', domain: '.javbus.com', expirationDate: 0 },
  ];

  it('核心会话键在家族域里才算有；与分析类、空值无关', () => {
    const found = pickLocalCoreSessionCookies(cookies, ['_jdb_session'], ['javdb.com']);
    expect(found.present).toBe(true);
    expect(pickLocalCoreSessionCookies(cookies, ['PHPSESSID'], ['javbus.com']).present).toBe(false);
    // 与分析类、界面偏好类键无关：核心名单里没有它们就不算有登录态
    const onlyIrrelevant = [
      { name: 'locale', value: 'zh', domain: '.javdb.com', expirationDate: 0 },
      { name: '_ga', value: 'x', domain: '.javdb.com', expirationDate: 0 },
    ];
    expect(pickLocalCoreSessionCookies(onlyIrrelevant, ['_jdb_session'], ['javdb.com']).present).toBe(false);
    expect(pickLocalCoreSessionCookies(cookies, ['_jdb_session'], ['missav.ws']).present).toBe(false);
  });

  it('浏览器会话键没有过期时间时 expiresAt 为 null，不编一个时刻', () => {
    expect(pickLocalCoreSessionCookies(cookies, ['_jdb_session'], ['javdb.com']).expiresAt).toBeNull();
    const timed = pickLocalCoreSessionCookies(
      [{ name: '_jdb_session', value: 'v', domain: '.javdb.com', expirationDate: 2000 }],
      ['_jdb_session'],
      ['javdb.com'],
    );
    expect(timed).toEqual({ present: true, expiresAt: 2000_000 });
  });

  it('要求未过期时，过期那份不算有（与下行恢复同一口径）', () => {
    const expired = [{ name: '_jdb_session', value: 'v', domain: '.javdb.com', expirationDate: 1000 }];
    expect(pickLocalCoreSessionCookies(expired, ['_jdb_session'], ['javdb.com'], { now: 5000_000 }).present).toBe(true);
    expect(pickLocalCoreSessionCookies(expired, ['_jdb_session'], ['javdb.com'], { requireUnexpired: true, now: 5000_000 }).present).toBe(false);
  });

  it('仿冒后缀域不算这一站的登录态', () => {
    const evil = [{ name: '_jdb_session', value: 'v', domain: 'javdb.com.evil.io', expirationDate: 0 }];
    expect(pickLocalCoreSessionCookies(evil, ['_jdb_session'], ['javdb.com']).present).toBe(false);
  });
});
