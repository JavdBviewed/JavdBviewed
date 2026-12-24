/**
 * @file logCenterLink.test.ts
 * @description 日志中心深链参数生成与解析测试
 * @module dashboard/utils
 */
import { describe, expect, it } from 'vitest';
import { buildLogCenterHash, parseLogCenterHash } from './logCenterLink';

describe('logCenterLink', () => {
  it('builds and parses query/category/source/level/module parameters', () => {
    const hash = buildLogCenterHash({
      query: '同步失败',
      category: 'SYNC',
      source: 'DRIVE115',
      level: 'ERROR',
      module: 'sync',
    });
    expect(hash.startsWith('#tab-reports-logs?')).toBe(true);
    expect(parseLogCenterHash(hash)).toEqual({
      query: '同步失败',
      category: 'SYNC',
      source: 'DRIVE115',
      level: 'ERROR',
      module: 'sync',
    });
  });

  it('keeps the legacy short hash when there are no filters', () => {
    expect(buildLogCenterHash({})).toBe('#tab-reports-logs');
    expect(buildLogCenterHash({ query: '   ' })).toBe('#tab-reports-logs');
    expect(parseLogCenterHash('#tab-reports-logs')).toEqual({});
  });

  it('round-trips a legacy log anchor with query parameters', () => {
    const hash = buildLogCenterHash({ category: 'SYNC', query: '离线' });
    const legacy = hash.replace('#tab-reports-logs', '#tab-logs');
    expect(parseLogCenterHash(legacy)).toEqual({ category: 'SYNC', query: '离线' });
  });
});