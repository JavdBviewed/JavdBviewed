/**
 * @file dataKinds.test.ts
 * @description 站点数据种类声明：上层按"有没有这类数据"判断，不比较站点名
 * @module features/siteSupport
 */
import { describe, expect, it } from 'vitest';
import {
  adapterDataKinds,
  createDataKindLookup,
  hasDataKind,
  REGISTERED_SITE_IDS,
  SITE_DATA_KINDS,
  siteDataKinds,
  siteHasDataKind,
} from '../../apps/extension/src/features/siteSupport/domain/dataKinds';
import { javdbAdapter, javbusAdapter, missavAdapter } from '../../apps/extension/src/features/siteSupport';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport';

describe('适配器声明', () => {
  it('三个影片站都声明了影片，没有一站声明主播身份', () => {
    for (const adapter of [javdbAdapter, javbusAdapter, missavAdapter]) {
      expect(hasDataKind(adapter.dataKinds, 'video')).toBe(true);
      expect(hasDataKind(adapter.dataKinds, 'streamer')).toBe(false);
    }
  });

  it('新作品监控只有 JavDB 那套；增强信息也只挂在 JavDB', () => {
    expect(hasDataKind(javdbAdapter.dataKinds, 'newWork')).toBe(true);
    expect(hasDataKind(javdbAdapter.dataKinds, 'enhancedData')).toBe(true);
    expect(hasDataKind(javbusAdapter.dataKinds, 'enhancedData')).toBe(false);
    expect(hasDataKind(missavAdapter.dataKinds, 'enhancedData')).toBe(false);
  });

  it('没声明的适配器按空集处理，不拿站点名猜', () => {
    expect(adapterDataKinds(undefined)).toEqual([]);
    expect(hasDataKind(undefined, 'video')).toBe(false);
  });

  it('适配器没写 dataKinds 时按站点名查那张表，两处口径不会分叉', () => {
    expect(adapterDataKinds({ siteId: 'javdb' })).toEqual(SITE_DATA_KINDS.javdb);
    expect(adapterDataKinds({ siteId: 'stripchat' })).toEqual([]);
    expect(adapterDataKinds({ siteId: 'javdb', dataKinds: [] })).toEqual([]);
  });
});

describe('按站点名登记的数据种类', () => {
  it('种类取值里没有类别名', () => {
    expect(SITE_DATA_KINDS.javdb).toEqual(['video', 'newWork', 'enhancedData']);
    for (const kinds of Object.values(SITE_DATA_KINDS)) {
      expect(kinds).not.toContain('streamer');
    }
  });

  it('未登记的站点（含以后接入的直播平台）回答空集，三类流程自然不碰它', () => {
    expect(siteDataKinds('totally-unknown')).toEqual([]);
    expect(siteDataKinds(undefined)).toEqual([]);
    expect(siteHasDataKind('totally-unknown', 'video')).toBe(false);
    expect(siteHasDataKind('totally-unknown', 'newWork')).toBe(false);
    expect(siteHasDataKind('javdb', 'video')).toBe(true);
  });

  it('适配器引用的就是那张表，两处不会各写一份', () => {
    expect(javdbAdapter.dataKinds).toBe(SITE_DATA_KINDS.javdb);
    expect(javbusAdapter.dataKinds).toBe(SITE_DATA_KINDS.javbus);
    expect(missavAdapter.dataKinds).toBe(SITE_DATA_KINDS.missav);
    expect(REGISTERED_SITE_IDS).toContain('javdb');
  });
});

describe('注册表注入', () => {
  it('页面上下文带上适配器声明的数据种类', () => {
    const registry = createSiteRegistry([{ adapter: javdbAdapter, origins: ['https://javdb.com'] }]);
    const page = registry.parse({ url: 'https://javdb.com/v/abc123', document: { querySelectorAll: () => [], querySelector: () => null, documentElement: { lang: 'zh-TW' }, getElementById: () => null, createTextNode: () => ({}) } as never, pageInstanceId: 'p1' });
    if ('snapshot' in page && page.snapshot.kind !== 'unsupported') {
      expect(page.snapshot.context.dataKinds).toEqual(SITE_DATA_KINDS.javdb);
    }
  });

  it('按站点标识查表：登记过的用登记表，没登记的落回站点种类表', () => {
    const lookup = createDataKindLookup([{ siteId: 'javdb', dataKinds: SITE_DATA_KINDS.javdb }]);
    expect(lookup('javdb')).toEqual(SITE_DATA_KINDS.javdb);
    // 没进这份注册的站点，落回按站点名的表：空集
    expect(lookup('stripchat')).toEqual([]);
    expect(lookup('never-heard')).toEqual([]);
    expect(lookup(undefined)).toEqual([]);
  });
});
