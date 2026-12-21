/**
 * @file sourceDefaults.test.ts
 * @description 磁力来源默认值与旧配置合并测试
 * @module features/magnets
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../utils/config';
import { DEFAULT_MAGNET_SOURCES, mergeMagnetSourceSettings } from './sourceDefaults';
import {
  countUniqueResultsBySource,
  getMagnetSourceLabel,
} from '../application/sourceTagState';
import { getResultSources } from '../application/resultMerge';

describe('magnet source defaults', () => {
  it('exposes u9a9/sokitty default-on and btsearch default-off in config defaults', () => {
    expect(DEFAULT_MAGNET_SOURCES).toMatchObject({
      u9a9: true,
      sokitty: true,
      btsearch: false,
    });
    expect((DEFAULT_SETTINGS as any).magnetSearch.sources).toMatchObject({
      u9a9: true,
      sokitty: true,
      btsearch: false,
    });
  });

  it('fills missing keys from defaults and clones custom arrays', () => {
    const merged = mergeMagnetSourceSettings({ sukebei: false });
    expect(merged).toMatchObject({
      sukebei: false,
      btdig: true,
      u9a9: true,
      sokitty: true,
      btsearch: false,
    });
    expect(merged.custom).toEqual([]);
    expect(merged.custom).not.toBe(DEFAULT_MAGNET_SOURCES.custom);

    const custom = mergeMagnetSourceSettings({ custom: ['https://example.test/1'] });
    expect(custom.custom).toEqual(['https://example.test/1']);
  });

  it('keeps explicit overrides across multiple partial layers', () => {
    const merged = mergeMagnetSourceSettings(
      { u9a9: false, sokitty: false, btsearch: true },
      { u9a9: true },
    );
    expect(merged.u9a9).toBe(true);
    expect(merged.sokitty).toBe(false);
    expect(merged.btsearch).toBe(true);
  });
});

describe('new magnet source labels', () => {
  it('maps canonical result sources and compact tag labels', () => {
    expect(getMagnetSourceLabel('u9a9')).toBe('U9A9');
    expect(getMagnetSourceLabel('sokitty')).toBe('SoK');
    expect(getMagnetSourceLabel('btsearch')).toBe('BTS');

    const result = {
      name: 'SSIS-001',
      magnet: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      size: '1 GB',
      sizeBytes: 1024 ** 3,
      date: '2026-12-21',
      source: 'U9A9 / SoKitty / BTSearch',
      hasSubtitle: false,
    };
    expect(getResultSources(result)).toEqual(['U9A9', 'SoKitty', 'BTSearch']);
    expect(countUniqueResultsBySource([result])).toEqual({ u9a9: 1, sokitty: 1, btsearch: 1 });
  });
});
