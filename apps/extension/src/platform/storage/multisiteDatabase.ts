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

/**
 * 番号库按站点计数（只读）：扫 `movieStates` 按 `ref.siteId` 分组数条数。
 *
 * 为什么现扫而不是另存一份计数：这些行本来就带站点标识（shared/protocols/siteMovie.ts 的 `ref.siteId`），
 * 计数只是把它们数一遍；新建一张计数表就要负责它和行数据一致，那是白添的麻烦。
 * 不建索引、不升库版本、不碰任何写入路径；站点名缺失的旧行归到空串桶，由调用方决定怎么显示。
 */
export function countSiteMovieRowsBySourceSite(
  rows: Iterable<Pick<SiteMovieRecord, 'ref'> | null | undefined>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    if (!row) continue;
    const siteId = String(row.ref?.siteId ?? '');
    counts[siteId] = (counts[siteId] ?? 0) + 1;
  }
  return counts;
}

export async function countSiteMoviesBySourceSite(): Promise<Record<string, number>> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction('movieStates', 'readonly');
  try {
    const rows: Array<Pick<SiteMovieRecord, 'ref'>> = [];
    let cursor = await tx.store.openCursor();
    while (cursor) {
      rows.push({ ref: cursor.value.ref });
      cursor = await cursor.continue();
    }
    await tx.done;
    return countSiteMovieRowsBySourceSite(rows);
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}
