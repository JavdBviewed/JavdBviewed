/**
 * @file syncHistoryModel.test.ts
 * @description 同步记录换成一行字：时刻、状态、条数、耗时
 * @module apps/dashboard/pages/dataSync
 */
import { describe, expect, it } from 'vitest';
import {
  buildHistoryDetailText,
  buildSyncHistoryRow,
  buildSyncHistoryRows,
  formatDurationText,
  formatHistoryTime,
} from './syncHistoryModel';
import type { SyncRunRecord } from '../../../../platform/storage/syncHistory';

const NOW = new Date(2026, 11, 3, 22, 40, 0).getTime();

function record(overrides: Partial<SyncRunRecord> = {}): SyncRunRecord {
  return {
    id: 'id-1',
    kind: 'records',
    siteId: 'javdb',
    label: '已观看',
    startedAt: NOW - 60 * 1000,
    finishedAt: NOW - 30 * 1000,
    outcome: 'ok',
    message: '已观看同步完成',
    syncedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    progressPercent: 100,
    lastPage: null,
    ...overrides,
  };
}

describe('同步记录换成一行字', () => {
  it('今天 / 昨天 / 更早，各自说清是哪天，不显示秒', () => {
    expect(formatHistoryTime(new Date(2026, 11, 3, 22, 31, 45).getTime(), NOW)).toBe('今天 22:31');
    expect(formatHistoryTime(new Date(2026, 11, 2, 9, 5, 0).getTime(), NOW)).toBe('昨天 09:05');
    expect(formatHistoryTime(new Date(2026, 10, 28, 9, 5, 0).getTime(), NOW)).toBe('11-28 09:05');
  });

  it('耗时按人读得懂的粒度：不到 1 秒 / 秒 / 分秒 / 小时', () => {
    expect(formatDurationText(1000, 1500)).toBe('不到 1 秒');
    expect(formatDurationText(1000, 18_000)).toBe('17 秒');
    expect(formatDurationText(1000, 81_000)).toBe('1 分 20 秒');
    expect(formatDurationText(1000, 121_000)).toBe('2 分');
    expect(formatDurationText(1000, 3_901_000)).toBe('1 小时 5 分');
  });

  it('跑成的说条数；没有写入就说没有，不拿 0 条糊过去', () => {
    expect(buildHistoryDetailText(record({ syncedCount: 12, skippedCount: 3 }))).toBe('同步 12 条 · 跳过 3 条');
    expect(buildHistoryDetailText(record({}))).toBe('没有要写入的内容');
  });

  it('中断的说断在哪一页；没跑成的补断点与出错条数', () => {
    expect(buildHistoryDetailText(record({ outcome: 'cancelled', lastPage: 7, syncedCount: 240 })))
      .toBe('停在第 7 页 · 已同步 240 条');
    expect(buildHistoryDetailText(record({ outcome: 'failed', lastPage: 3, errorCount: 2 })))
      .toBe('停在第 3 页 · 出错 2 条');
    expect(buildHistoryDetailText(record({ outcome: 'failed' }))).toBe('');
  });

  it('状态三种说法，与结果一一对应', () => {
    expect(buildSyncHistoryRow(record({ outcome: 'ok' }), NOW).outcomeText).toBe('跑完了');
    expect(buildSyncHistoryRow(record({ outcome: 'failed' }), NOW).outcomeText).toBe('没跑成');
    expect(buildSyncHistoryRow(record({ outcome: 'cancelled' }), NOW).outcomeText).toBe('中途取消');
    expect(buildSyncHistoryRow(record({ outcome: 'failed' }), NOW).tone).toBe('failed');
  });

  it('一整张表新的在上', () => {
    const rows = buildSyncHistoryRows([
      record({ id: 'a', startedAt: NOW - 300_000, label: '老的' }),
      record({ id: 'b', startedAt: NOW - 10_000, label: '新的' }),
    ], NOW);
    expect(rows.map(row => row.id)).toEqual(['b', 'a']);
  });
});
