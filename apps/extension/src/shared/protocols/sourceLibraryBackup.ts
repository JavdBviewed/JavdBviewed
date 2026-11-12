/** @file sourceLibraryBackup.ts @description 来源资料本地文件及Dashboard消息，非Cloud协议 @module shared/protocols */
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
export type SourceBackupRequest = { type: 'SOURCE_BACKUP:EXPORT' } | { type: 'SOURCE_BACKUP:IMPORT'; text: string };
export type SourceBackupResponse = { success: true; text: string } | { success: true; summary: SourceBackupImportSummary } | { success: false; error: string };
