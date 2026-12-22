/** @file sourceLibraryBackup.ts @description 来源资料本机文件形状（完整备份内嵌段），非Cloud协议 @module shared/protocols */
import type { SourceSubscription, SourceDiscoveredWork } from './sourceSubscription';
import type { NativeWriteJournalEntry, SiteMovieRecord } from './siteMovie';
import type { SourceMovieHead, SourceMovieObservation } from './sourceMovie';
export const SOURCE_BACKUP_MAX_BYTES = 32 * 1024 * 1024;
interface SourceLibraryBackupBase {
  format: 'javdb-source-library';
  exportedAt: number;
  movieStates: SiteMovieRecord[];
  sourceHeads: SourceMovieHead[];
  sourceObservations: SourceMovieObservation[];
}
export type SourceLibraryBackup = SourceLibraryBackupBase & (
  { version: 1; sourceSubscriptions?: never; sourceWorks?: never; nativeWriteJournal?: never } |
  { version: 2 | 3 | 4 | 5; sourceSubscriptions: SourceSubscription[]; sourceWorks: SourceDiscoveredWork[]; nativeWriteJournal?: never } |
  { version: 6; sourceSubscriptions: SourceSubscription[]; sourceWorks: SourceDiscoveredWork[]; nativeWriteJournal: NativeWriteJournalEntry[] }
);
export interface SourceBackupImportSummary {
  addedSubscriptions: number;
  keptSubscriptions: number;
  addedWorks: number;
  keptWorks: number;
  addedStates: number;
  keptStates: number;
  addedSources: number;
  keptSources: number;
  addedObservations: number;
  addedJournal?: number;
  keptJournal?: number;
}

/** 备份快照按集合语义去类别重项；旧库继承行的超长/含控制字符标题省略，正文仍随旧库完整备份。 */
export function normalizeSourceBackupMovieStates(rows: readonly SiteMovieRecord[]): SiteMovieRecord[] {
  return rows.map(row => {
    let next = row;
    if (Array.isArray(row.categories) && row.categories.every(item => typeof item === 'string')) {
      const categories = [...new Set(row.categories)];
      if (categories.length !== row.categories.length) next = { ...next, categories };
    }
    if (next.schemaVersion === 2 && typeof next.legacyRecordId === 'string' && typeof next.title === 'string'
      && (next.title.trim().length === 0 || next.title.length > 4096 || /[\u0000-\u001f\u007f]/.test(next.title))) {
      next = { ...next };
      delete next.title;
    }
    return next;
  });
}
