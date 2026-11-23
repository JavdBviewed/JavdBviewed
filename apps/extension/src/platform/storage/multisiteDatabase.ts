/** @file multisiteDatabase.ts @description 多站点本机通用库连接，旧javdb_v1不变 @module platform/storage */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { NativeWriteJournalEntry, SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead, SourceMovieObservation } from '../../shared/protocols/sourceMovie';
import type { SourceSubscription, SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
export interface MultisiteDatabase extends DBSchema {
  sourceSubscriptions: { key: string; value: SourceSubscription };
  sourceWorks: { key: string; value: SourceDiscoveredWork };
  movieStates: { key: string; value: SiteMovieRecord; indexes: { 'by-legacy': string; 'by-source-target': [string, string, string] } };
  sourceHeads: { key: string; value: SourceMovieHead; indexes: { 'by-ref': [string, string, string]; 'by-identity-code': [string, string] } };
  sourceObservations: { key: [string, number]; value: SourceMovieObservation; indexes: { 'by-head': string } };
  nativeWriteJournal: { key: string; value: NativeWriteJournalEntry };
}
let database: Promise<IDBPDatabase<MultisiteDatabase>> | undefined;
export function openMultisiteDatabase(): Promise<IDBPDatabase<MultisiteDatabase>> {
  if (!database) {
    database = openDB<MultisiteDatabase>('javdb_multisite_v1', 8, {
      upgrade(db, oldVersion, _newVersion, tx) {
        if (oldVersion < 1) db.createObjectStore('movieStates', { keyPath: 'key' });
        if (oldVersion < 2) {
          db.createObjectStore('sourceHeads', { keyPath: 'key' });
          db.createObjectStore('sourceObservations', { keyPath: 'key' }).createIndex('by-head', 'headKey');
        }
        if (oldVersion < 3) {
          db.createObjectStore('sourceSubscriptions', { keyPath: 'key' });
          db.createObjectStore('sourceWorks', { keyPath: 'key' });
        }
        if (oldVersion < 4) {
          tx.objectStore('movieStates').createIndex('by-legacy', 'legacyRecordId');
          tx.objectStore('sourceHeads').createIndex('by-ref', ['ref.siteId', 'ref.kind', 'ref.externalId']);
        }
        if (oldVersion < 5) tx.objectStore('sourceHeads').createIndex('by-identity-code', ['identity.scheme', 'identity.code']);
        if (oldVersion < 6) tx.objectStore('movieStates').createIndex('by-source-target', ['sourceTarget.siteId', 'sourceTarget.kind', 'sourceTarget.externalId']);
        if (oldVersion < 7) db.createObjectStore('nativeWriteJournal', { keyPath: 'id' });
        // v8（第3批 3a）：SiteMovieRecord 仅扩可选字段（inheritedAt 等），不建索引、不重排数据；
        // 继承行的回滚/清点走游标扫描（legacyInheritance.resetLegacyInheritance），避免 schema 风险。
      },
      blocking() { void closeMultisiteDatabase(); },
      terminated() { database = undefined; },
    }).catch(error => { database = undefined; throw error; });
  }
  return database;
}
export async function closeMultisiteDatabase(): Promise<void> {
  const existing = database; database = undefined; (await existing)?.close();
}
