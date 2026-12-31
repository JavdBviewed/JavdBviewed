/**
 * @file magnetFusionModel.test.ts
 * @description 磁链区融合定稿纯逻辑：筛选、搜索、分组、文件数、勾选键
 * @module features/magnets
 */
import { describe, expect, it } from 'vitest';
import type { MagnetResult } from '../domain/types';
import {
  extractMagnetCode,
  getMagnetSelectionKey,
  groupMagnetFusionResults,
  parseFileCount,
  selectMagnetFusionResults,
  type MagnetFusionState,
} from './magnetFusionModel';

function result(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABC-123 1080p 中文字幕',
    magnet: 'magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678',
    size: '14 GB',
    sizeBytes: 14 * 1024 ** 3,
    date: '2026-08-01',
    source: 'JavDB',
    hasSubtitle: true,
    quality: '1080p',
    ...overrides,
  };
}

const BASE_STATE: MagnetFusionState = {
  groupMode: 'none',
  sortMode: 'default',
  subtitleOnly: false,
  highQualityOnly: false,
  query: '',
  sourceFilter: 'all',
  page: 1,
};

describe('magnetFusionModel', () => {
  it('抽番号并生成跨重渲染稳定的勾选键', () => {
    expect(extractMagnetCode('[FHD]XVSR-219')).toBe('XVSR-219');
    expect(extractMagnetCode('fc2_ppv_1234567')).toBe('FC2-PPV-1234567');
    const row = result({ name: 'XVSR-219-LTX.无码破解.torrent' });
    expect(getMagnetSelectionKey(row)).toBe('XVSR-219::XVSR-219-LTX.无码破解.torrent');
  });

  it('解析中英文文件数', () => {
    expect(parseFileCount('14.09 GB · 64 个文件')).toBe(64);
    expect(parseFileCount('Files: 12')).toBe(12);
    expect(parseFileCount('12 files')).toBe(12);
    expect(parseFileCount('14.09 GB')).toBeUndefined();
  });

  it('来源 + 字幕 + 关键字叠加筛选，并按排序模式排序', () => {
    const rows = [
      result({ name: 'ABC-123 JavDB 无字幕', source: 'JavDB', hasSubtitle: false, sizeBytes: 10 }),
      result({ name: 'ABC-123 Sukebei 中文字幕', source: 'Sukebei', hasSubtitle: true, sizeBytes: 20 }),
      result({ name: 'ABC-123 BTdig 中文字幕 4K', source: 'BTdig', hasSubtitle: true, quality: '4K', sizeBytes: 5 }),
    ];
    const filtered = selectMagnetFusionResults(rows, {
      ...BASE_STATE,
      sourceFilter: 'sukebei',
      subtitleOnly: true,
      query: '中文字幕 abc',
      sortMode: 'size',
    });
    expect(filtered.map((row) => row.name)).toEqual(['ABC-123 Sukebei 中文字幕']);
    expect(selectMagnetFusionResults(rows, { ...BASE_STATE, subtitleOnly: true, sortMode: 'size' })
      .map((row) => row.name)[0]).toContain('Sukebei');
  });

  it('按来源 / 质量分组，空组不输出且组顺序固定', () => {
    const rows = [
      result({ name: 'A-001', source: 'BTdig', quality: '720p' }),
      result({ name: 'A-002', source: 'JavDB', quality: '4K' }),
      result({ name: 'A-003', source: 'Sukebei', quality: '1080p' }),
    ];
    const bySource = groupMagnetFusionResults(rows, 'source');
    expect(bySource.map((group) => group.label)).toEqual(['JavDB 原站', 'Sukebei 聚合', 'BTD 聚合']);
    const byQuality = groupMagnetFusionResults(rows, 'quality');
    expect(byQuality.map((group) => group.label)).toEqual(['4K', '1080p / 高清', '720p']);
    expect(groupMagnetFusionResults(rows, 'none')).toHaveLength(1);
  });
});
