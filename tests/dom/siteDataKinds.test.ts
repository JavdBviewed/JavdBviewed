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
  isStreamerSource,
  siteDataKinds,
  STREAMER_SITE_DATA_KINDS,
  VIDEO_SITE_DATA_KINDS,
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
    expect(adapterDataKinds({})).toEqual([]);
    expect(hasDataKind(undefined, 'video')).toBe(false);
  });
});

describe('直播平台种类', () => {
  it('主播站声明只有身份数据：没有影片、没有新作品、没有增强信息', () => {
    expect(STREAMER_SITE_DATA_KINDS).toEqual(['streamer']);
    expect(hasDataKind(STREAMER_SITE_DATA_KINDS, 'video')).toBe(false);
    expect(hasDataKind(STREAMER_SITE_DATA_KINDS, 'newWork')).toBe(false);
    expect(isStreamerSource('stripchat')).toBe(true);
  });

  it('JavDB 与未登记的来源都不算主播来源', () => {
    expect(isStreamerSource('javdb')).toBe(false);
    expect(isStreamerSource(undefined)).toBe(false);
    expect(siteDataKinds('totally-unknown')).toEqual([]);
  });

  it('影片类声明是共用常量，不在各适配器里抄一份', () => {
    expect(VIDEO_SITE_DATA_KINDS).toContain('video');
    expect(javbusAdapter.dataKinds).toEqual(['video', 'newWork']);
  });
});

describe('注册表注入', () => {
  it('页面上下文带上适配器声明的数据种类', () => {
    const registry = createSiteRegistry([{ adapter: javdbAdapter, origins: ['https://javdb.com'] }]);
    const page = registry.parse({ url: 'https://javdb.com/v/abc123', document: { querySelectorAll: () => [], querySelector: () => null, documentElement: { lang: 'zh-TW' }, getElementById: () => null, createTextNode: () => ({}) } as never, pageInstanceId: 'p1' });
    if ('snapshot' in page && page.snapshot.kind !== 'unsupported') {
      expect(page.snapshot.context.dataKinds).toEqual(['video', 'newWork', 'enhancedData']);
    }
  });

  it('按站点标识查表：登记过的用登记表，没登记的落回站点种类表', () => {
    const lookup = createDataKindLookup([{ siteId: 'javdb', dataKinds: VIDEO_SITE_DATA_KINDS }]);
    expect(lookup('javdb')).toEqual(VIDEO_SITE_DATA_KINDS);
    expect(lookup('stripchat')).toEqual(STREAMER_SITE_DATA_KINDS);
    expect(lookup('never-heard')).toEqual([]);
    expect(lookup(undefined)).toEqual([]);
  });
});
