import type { VideoRecord } from '../../types';
import type { NewWorkRecord } from './types';

export type ViewedStatusRecord = Pick<VideoRecord, 'id' | 'status'>;

export function getNewWorkMatchId(work: Pick<NewWorkRecord, 'id' | 'title'>): string {
  const codeMatch = work.title?.match(/^([A-Z]+-\d+)/);
  return codeMatch?.[1] ?? work.id;
}

export function collectNewWorkMatchIds(
  works: readonly Pick<NewWorkRecord, 'id' | 'title'>[],
): Map<string, string> {
  return new Map(works.map((work) => [work.id, getNewWorkMatchId(work)]));
}

export function buildViewedStatusMap(
  records: readonly ViewedStatusRecord[],
): Map<string, VideoRecord['status']> {
  return new Map(records
    .filter((record) => Boolean(record?.id))
    .map((record) => [record.id, record.status]));
}

/** 新作品记录里由番号库状态推导出的字段 */
export interface NewWorkViewedMapping {
  isRead: boolean;
  status: NonNullable<NewWorkRecord['status']>;
}

/**
 * 番号库状态 → 新作品的已读/状态（全量对账与事件局部对账共用同一口径）。
 * 番号库里查不到该作品（undefined）返回 null，调用方跳过不改动。
 */
export function mapViewedStatusToNewWork(
  status: VideoRecord['status'] | undefined,
): NewWorkViewedMapping | null {
  switch (status) {
    case 'viewed': return { isRead: true, status: 'viewed' };
    case 'browsed': return { isRead: true, status: 'browsed' };
    case 'want': return { isRead: false, status: 'want' };
    // 其余状态（如 untracked）沿用旧口径：按未读的 new 处理
    default: return status ? { isRead: false, status: 'new' } : null;
  }
}
