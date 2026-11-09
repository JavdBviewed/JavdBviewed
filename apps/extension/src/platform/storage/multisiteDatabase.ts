/** @file multisiteDatabase.ts @description 多站点本机通用库连接，旧javdb_v1不变 @module platform/storage */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead, SourceMovieObservation } from '../../shared/protocols/sourceMovie';
interface MultisiteDatabase extends DBSchema {
  movieStates: { key: string; value: SiteMovieRecord };
  sourceHeads: { key: string; value: SourceMovieHead };
  sourceObservations: { key: [string, number]; value: SourceMovieObservation; indexes: { 'by-head': string } };
}
let database: Promise<IDBPDatabase<MultisiteDatabase>> | undefined;
export function openMultisiteDatabase(): Promise<IDBPDatabase<MultisiteDatabase>> {
  if (!database) {
    database = openDB<MultisiteDatabase>('javdb_multisite_v1', 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) db.createObjectStore('movieStates', { keyPath: 'key' });
        if (oldVersion < 2) {
          db.createObjectStore('sourceHeads', { keyPath: 'key' });
          db.createObjectStore('sourceObservations', { keyPath: 'key' }).createIndex('by-head', 'headKey');
        }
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
