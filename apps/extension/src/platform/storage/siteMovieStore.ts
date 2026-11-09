/**
 * @file siteMovieStore.ts
 * @description 独立的多站点本地记录，不升级旧javdb_v1、不按站点增表
 * @module platform/storage
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
interface SiteMovieDatabase extends DBSchema {
  movieStates: { key: string; value: SiteMovieRecord };
}
let database: Promise<IDBPDatabase<SiteMovieDatabase>> | undefined;
function open(): Promise<IDBPDatabase<SiteMovieDatabase>> {
  if (!database) {
    database = openDB<SiteMovieDatabase>('javdb_multisite_v1', 1, {
      upgrade(db) { db.createObjectStore('movieStates', { keyPath: 'key' }); },
      blocking() { void closeSiteMovieStore(); },
      terminated() { database = undefined; },
    }).catch(error => { database = undefined; throw error; });
  }
  return database;
}
export async function closeSiteMovieStore(): Promise<void> {
  const existing = database; database = undefined;
  (await existing)?.close();
}
export async function readSiteMovie(ref: SiteMovieRef): Promise<SiteMovieRecord | undefined> {
  return (await open()).get('movieStates', siteMovieKey(ref));
}
export async function readSiteMovies(refs: SiteMovieRef[]): Promise<(SiteMovieRecord | undefined)[]> {
  const tx = (await open()).transaction('movieStates', 'readonly');
  const records = await Promise.all(refs.map(ref => tx.store.get(siteMovieKey(ref))));
  await tx.done;
  return records;
}
/** mutate必须同步：读取、版本检查和写入在同一IDB事务里完成。 */
export async function updateSiteMovie(ref: SiteMovieRef, mutate: (previous: SiteMovieRecord | undefined) => SiteMovieRecord): Promise<SiteMovieRecord> {
  const tx = (await open()).transaction('movieStates', 'readwrite');
  try {
    const next = mutate(await tx.store.get(siteMovieKey(ref)));
    if (next.key !== siteMovieKey(ref)) throw new Error('影片身份不匹配');
    await tx.store.put(next); await tx.done; return next;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
