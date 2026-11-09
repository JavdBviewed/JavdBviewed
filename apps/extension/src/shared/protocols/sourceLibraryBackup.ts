/** @file sourceLibraryBackup.ts @description 来源资料本地文件及Dashboard消息，非Cloud协议 @module shared/protocols */
import type { SiteMovieRecord } from './siteMovie';
import type { SourceMovieHead, SourceMovieObservation } from './sourceMovie';
export const SOURCE_BACKUP_MAX_BYTES = 32 * 1024 * 1024;
export interface SourceLibraryBackup {
  format: 'javdb-source-library';
  version: 1;
  exportedAt: number;
  movieStates: SiteMovieRecord[];
  sourceHeads: SourceMovieHead[];
  sourceObservations: SourceMovieObservation[];
}
export interface SourceBackupImportSummary {
  addedStates: number;
  keptStates: number;
  addedSources: number;
  keptSources: number;
  addedObservations: number;
}
export type SourceBackupRequest = { type: 'SOURCE_BACKUP:EXPORT' } | { type: 'SOURCE_BACKUP:IMPORT'; text: string };
export type SourceBackupResponse = { success: true; text: string } | { success: true; summary: SourceBackupImportSummary } | { success: false; error: string };
