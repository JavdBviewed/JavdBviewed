/**
 * @file syncHistoryModel.ts
 * @description 同步记录的显示口径：一条记录换一行字，纯函数，不碰存储也不碰 DOM
 * @module apps/dashboard/pages/dataSync
 *
 * 这一层只做翻译：什么时候 · 哪一项 · 什么状态 · 多少条 · 跑了多久。
 * 文案在这里定死，界面与用例读同一份，免得"页面上一句、测试里另一句"。
 */
import type { SyncRunRecord } from '../../../../platform/storage/syncHistory';
import { formatClockTime } from './siteSyncModel';

/** 一行同步记录。 */
export interface SyncHistoryRowModel {
  id: string;
  /** 时刻文案：今天 22:31 / 昨天 22:31 / 12-01 22:31 */
  timeText: string;
  /** 哪一项：JavDB · 已观看+想看 / StripChat / 云端同步 */
  label: string;
  /** 状态：跑完了 / 没跑成 / 中途取消 */
  outcomeText: string;
  /** 条数或断点：新增 12 · 更新 3；中断时给"停在第 7 页" */
  detailText: string;
  /** 耗时：1 分 20 秒 */
  durationText: string;
  /** 语义色：成功、失败、取消 */
  tone: 'ok' | 'failed' | 'cancelled';
}

const OUTCOME_TEXT: Readonly<Record<SyncRunRecord['outcome'], string>> = {
  ok: '跑完了',
  failed: '没跑成',
  cancelled: '中途取消',
};

/** 耗时按人读得懂的粒度说：不足一秒就说不足一秒，不写 0.3 秒。 */
export function formatDurationText(startedAt: number, finishedAt: number): string {
  const ms = Math.max(0, finishedAt - startedAt);
  if (ms < 1000) return '不到 1 秒';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/** 时刻：今天/昨天用相对日，其余按日期；不显示秒。 */
export function formatHistoryTime(stamp: number, now: number): string {
  const clock = formatClockTime(stamp, now) || '';
  const hhmm = clock.slice(-5);
  const dayStart = (value: number): number => {
    const d = new Date(value);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const today = dayStart(now);
  const target = dayStart(stamp);
  if (target === today) return `今天 ${hhmm}`;
  if (target === today - 24 * 60 * 60 * 1000) return `昨天 ${hhmm}`;
  return clock;
}

/**
 * 条数那一栏：跑成的说新增/更新，没跑成的说断在哪。
 *
 * 只说记录里真有的数：拿不到就不提，不拿 0 顶替（0 是"确实没有"，两者不是一件事）。
 */
export function buildHistoryDetailText(record: SyncRunRecord): string {
  const parts: string[] = [];
  if (record.outcome === 'ok') {
    if (record.syncedCount > 0) parts.push(`同步 ${record.syncedCount} 条`);
    if (record.skippedCount > 0) parts.push(`跳过 ${record.skippedCount} 条`);
    if (record.errorCount > 0) parts.push(`出错 ${record.errorCount} 条`);
    if (parts.length === 0) parts.push('没有要写入的内容');
    return parts.join(' · ');
  }
  if (record.outcome === 'cancelled') {
    if (record.lastPage != null) parts.push(`停在第 ${record.lastPage} 页`);
    if (record.syncedCount > 0) parts.push(`已同步 ${record.syncedCount} 条`);
    return parts.length > 0 ? parts.join(' · ') : '已停止';
  }
  // 没跑成：原因就在 message 里，这里只补断点
  if (record.lastPage != null) parts.push(`停在第 ${record.lastPage} 页`);
  if (record.errorCount > 0) parts.push(`出错 ${record.errorCount} 条`);
  return parts.join(' · ');
}

/** 一条记录 → 一行字。 */
export function buildSyncHistoryRow(record: SyncRunRecord, now: number): SyncHistoryRowModel {
  return {
    id: record.id,
    timeText: formatHistoryTime(record.startedAt, now),
    label: record.label,
    outcomeText: OUTCOME_TEXT[record.outcome],
    detailText: buildHistoryDetailText(record),
    durationText: formatDurationText(record.startedAt, record.finishedAt),
    tone: record.outcome,
  };
}

/** 一张表的显示模型：新的在上，最多显示多少条由存储那头定，这里不再裁。 */
export function buildSyncHistoryRows(records: readonly SyncRunRecord[], now: number): SyncHistoryRowModel[] {
  return [...records]
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(record => buildSyncHistoryRow(record, now));
}
