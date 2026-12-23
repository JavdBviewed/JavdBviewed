/**
 * @file syncHistoryModel.test.ts
 * @description 同步记录换成一行字：时刻、状态、条数、耗时
 * @module apps/dashboard/pages/dataSync
 */
import { describe, expect, it } from 'vitest';
import {
  buildHistoryDetail,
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
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: '', lastPage: 3, errorCount: 2 })))
      .toBe('停在第 3 页 · 出错 2 条');
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: '' }))).toBe('');
  });

  it('状态三种说法，与结果一一对应', () => {
    expect(buildSyncHistoryRow(record({ outcome: 'ok' }), NOW).outcomeText).toBe('跑完了');
    expect(buildSyncHistoryRow(record({ outcome: 'failed' }), NOW).outcomeText).toBe('没跑成');
    expect(buildSyncHistoryRow(record({ outcome: 'cancelled' }), NOW).outcomeText).toBe('中途取消');
    expect(buildSyncHistoryRow(record({ outcome: 'failed' }), NOW).tone).toBe('failed');
  });

  it('没跑成：先说为什么，再补断在哪一页、错了几条', () => {
    expect(buildHistoryDetailText(record({
      outcome: 'failed',
      message: '用户未登录，请先登录 JavDB 账号',
      lastPage: 3,
      errorCount: 2,
    }))).toBe('用户未登录，请先登录 JavDB 账号 · 停在第 3 页 · 出错 2 条');
  });

  it('没跑成又没给原因：与今天一致，只报断点，不冒出 undefined', () => {
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: '' }))).toBe('');
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: '   ' }))).toBe('');
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: 'undefined' }))).toBe('');
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: '[object Object]' }))).toBe('');
    expect(buildHistoryDetailText(record({ outcome: 'failed', message: 'Error: ' }))).toBe('');
    expect(buildHistoryDetailText(record({ outcome: 'failed', lastPage: 5, message: '  at runSync (chrome-extension://abcdefghijklmnop/dashboard/sync.ts:88:9)' })))
      .toBe('停在第 5 页');
  });

  it('跑完与取消这两类一个字都不多说，也不给悬浮说明', () => {
    expect(buildHistoryDetailText(record({ outcome: 'ok', message: '已观看同步完成', syncedCount: 12, skippedCount: 3 })))
      .toBe('同步 12 条 · 跳过 3 条');
    expect(buildHistoryDetailText(record({ outcome: 'cancelled', message: '同步已取消', lastPage: 7, syncedCount: 240 })))
      .toBe('停在第 7 页 · 已同步 240 条');
    expect(buildHistoryDetailText(record({ outcome: 'cancelled', message: '' }))).toBe('已停止');
    expect(buildHistoryDetail(record({ outcome: 'ok', message: '后端一串原始错误 https://x.invalid/a?token=deadbeefdeadbeef' })).tip).toBe('');
    expect(buildHistoryDetail(record({ outcome: 'cancelled', message: 'TypeError: Failed to fetch' })).tip).toBe('');
  });

  it('后端原话不像人话：换一句看得懂的，堆栈网址令牌既不进那一格也不进悬浮说明', () => {
    const detail = buildHistoryDetail(record({
      outcome: 'failed',
      message: [
        'TypeError: Failed to fetch https://api.internal.invalid/v1/site-data?token=deadbeefdeadbeef&key=supersecretvalue',
        '    at runSync (chrome-extension://abcdefghijklmnop/dashboard/sync.ts:88:9)',
        '    at Object.<anonymous> (/home/testuser/Git/JavdBviewed-project/apps/extension/src/dashboard/tabs/sync.ts:12:3)',
      ].join('\n'),
      lastPage: 4,
    }));
    expect(detail.text).toBe('站点没连上，可能是网络不稳，也可能站点一时打不开 · 停在第 4 页');
    expect(detail.tip).toContain('Failed to fetch');
    expect(detail.tip).not.toContain('http');
    expect(detail.tip).not.toContain('token');
    expect(detail.tip).not.toContain('deadbeef');
    expect(detail.tip).not.toContain('supersecretvalue');
    expect(detail.tip).not.toContain('at runSync');
    expect(detail.tip).not.toContain('/home/testuser');
    expect(detail.tip).not.toContain('.ts:');
  });

  it('只有栈帧的一句话：宁可什么都不说', () => {
    expect(buildHistoryDetailText(record({
      outcome: 'failed',
      message: 'Error: \n    at Object.<anonymous> (dashboard/sync.js:1:1)',
    }))).toBe('');
  });

  it('原因太长：那一格只留一句，完整的话在悬浮说明里', () => {
    const long = '这一趟跑到一半的时候站点页面突然打不开了，来回重试了三次还是一样，最后没有再往下走';
    const detail = buildHistoryDetail(record({ outcome: 'failed', message: long, lastPage: 8 }));
    const shownReason = detail.text.split(' · ')[0];
    expect(Array.from(shownReason).length).toBeLessThanOrEqual(40);
    expect(shownReason.endsWith('…')).toBe(true);
    expect(detail.tip).toContain('来回重试了三次还是一样');
    expect(detail.tip.length).toBeGreaterThan(shownReason.length);
    expect(buildSyncHistoryRow(record({ outcome: 'failed', message: long }), NOW).detailTip).toBe(long);
  });

  it('一句短原因原样端出去，不加悬浮说明', () => {
    expect(buildHistoryDetail(record({ outcome: 'failed', message: '用户未登录，请先登录 JavDB 账号' })))
      .toEqual({ text: '用户未登录，请先登录 JavDB 账号', tip: '' });
  });

  it('页面关掉后补记的中断：说清原因、阶段与第几页/共几页', () => {
    const detail = buildHistoryDetail(record({
      outcome: 'interrupted',
      message: '控制台页面关闭或刷新，同步中途停止',
      lastPage: 4,
      totalPages: 67,
      stageName: '想看',
      syncedCount: 73,
    }));
    expect(detail.text).toBe('控制台页面关闭或刷新，同步中途停止 · 想看 · 第 4/67 页');
    expect(buildSyncHistoryRow(record({ outcome: 'interrupted', stageName: '想看' }), NOW).outcomeText).toBe('中途中断');
    expect(buildSyncHistoryRow(record({ outcome: 'interrupted' }), NOW).tone).toBe('interrupted');
    // 没有总页数时保持旧说法；旧记录（没有阶段/总页数字段）不受影响
    expect(buildHistoryDetailText(record({ outcome: 'cancelled', lastPage: 7, stageName: '已观看', syncedCount: 240 })))
      .toBe('已观看 · 停在第 7 页 · 已同步 240 条');
  });

  it('一整张表新的在上', () => {
    const rows = buildSyncHistoryRows([
      record({ id: 'a', startedAt: NOW - 300_000, label: '老的' }),
      record({ id: 'b', startedAt: NOW - 10_000, label: '新的' }),
    ], NOW);
    expect(rows.map(row => row.id)).toEqual(['b', 'a']);
  });
});
