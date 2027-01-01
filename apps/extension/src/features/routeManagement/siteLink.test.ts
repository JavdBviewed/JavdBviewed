/**
 * @file siteLink.test.ts
 * @description 站点链接解析：按站点域名族认站、换成当前首选线路、认不出的原样返回
 * @module features/routeManagement
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSiteLink, resolveSiteLinks, resolveStoredLink, siteLinkFieldsOfUrl, splitSiteLink } from './siteLink';

type StorageCb = (result: Record<string, unknown> | undefined) => void;

function installChromeMock() {
  const settings = {
    routes: {
      javdb: {
        primary: 'https://javdb.com',
        preferredUrl: 'https://javdb570.com',
        alternatives: [{ url: 'https://javdb570.com', enabled: true, description: '备用线路1' }],
      },
    },
  };
  const chromeMock = {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '3.0.0' }),
      sendMessage: vi.fn(),
    },
    storage: {
      local: {
        get: vi.fn((key: string | string[], cb?: StorageCb) => {
          const keys = Array.isArray(key) ? key : [key];
          const result: Record<string, unknown> = {};
          if (keys.includes('settings')) result.settings = settings;
          if (typeof cb === 'function') {
            cb(result);
            return undefined;
          }
          return Promise.resolve(result);
        }),
        set: vi.fn(),
      },
    },
  };
  vi.stubGlobal('chrome', chromeMock);
}

beforeEach(() => {
  installChromeMock();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('站点链接解析', () => {
  it('把地址拆成站点 + 站内路径，查询串与 hash 原样保留', () => {
    expect(splitSiteLink('https://javdb575.com/v/AbC123?x=1#top')).toEqual({
      siteId: 'javdb',
      path: '/v/AbC123?x=1#top',
    });
  });

  it('认不出的站点（仿冒域、站外地址）返回 null', () => {
    expect(splitSiteLink('https://javdb-fake.example/v/AbC123')).toBeNull();
    expect(splitSiteLink('not a url')).toBeNull();
    expect(splitSiteLink('javascript:alert(1)')).toBeNull();
  });

  it('编号镜像域名也认成 javdb（不只会认 javdb.com）', () => {
    expect(splitSiteLink('https://javdb575.com/v/AbC123')?.siteId).toBe('javdb');
    expect(splitSiteLink('https://javdb36.com/v/AbC123')?.siteId).toBe('javdb');
  });

  it('打开前换成当前首选线路，旧域名不再被使用', async () => {
    await expect(resolveSiteLink('https://javdb575.com/v/AbC123')).resolves.toBe('https://javdb570.com/v/AbC123');
    await expect(resolveSiteLink('https://javdb.com/v/AbC123?x=1#top')).resolves.toBe('https://javdb570.com/v/AbC123?x=1#top');
  });

  it('认不出站点或站点不在线路表里时原样返回，不猜一个地址出来', async () => {
    const outside = 'https://example.com/v/AbC123';
    await expect(resolveSiteLink(outside)).resolves.toBe(outside);
    const stripchat = 'https://stripchat.com/some/path';
    await expect(resolveSiteLink(stripchat)).resolves.toBe(stripchat);
  });

  it('批量解析逐个处理，失败的原样保留', async () => {
    await expect(resolveSiteLinks([
      'https://javdb575.com/v/AbC123',
      'https://example.com/v/AbC123',
    ])).resolves.toEqual([
      'https://javdb570.com/v/AbC123',
      'https://example.com/v/AbC123',
    ]);
  });

  it('写记录时从地址里取出站点与站内路径，认不出站点就不写', () => {
    expect(siteLinkFieldsOfUrl('https://javdb.com/v/AbC123?x=1')).toEqual({
      siteId: 'javdb',
      sitePath: '/v/AbC123?x=1',
    });
    expect(siteLinkFieldsOfUrl('https://example.com/v/AbC123')).toEqual({});
    expect(siteLinkFieldsOfUrl('')).toEqual({});
  });

  it('有站点 + 站内路径时直接按当前线路拼，旧域名认不出来也能打开', async () => {
    await expect(resolveStoredLink({
      url: 'https://dead-mirror.invalid/v/AbC123',
      siteId: 'javdb',
      sitePath: '/v/AbC123',
    })).resolves.toBe('https://javdb570.com/v/AbC123');
  });

  it('没有新字段时回落到旧地址认站换域，空链接返回空串', async () => {
    await expect(resolveStoredLink({ url: 'https://javdb575.com/v/AbC123' })).resolves.toBe('https://javdb570.com/v/AbC123');
    await expect(resolveStoredLink({})).resolves.toBe('');
  });
});
