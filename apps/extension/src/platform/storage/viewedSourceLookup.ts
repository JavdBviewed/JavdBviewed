/** 单事务流式扫描旧库准确来源；同一批所有目标共用一次扫描，不按影片重复getAll。 */
import type { IDBPObjectStore, StoreNames } from 'idb';
import { initDB } from './indexedDbConnection';
import type { JavdbDB } from './indexedDbSchema';
import type { VideoRecord } from '../../types';
export type ViewedSourceIdentifier = (record: VideoRecord) => string | undefined;
/** 墓碑也占身份，避免重复活值绕过已删除的准确目标。 */
export async function scanViewedSourceMatches<Names extends Array<StoreNames<JavdbDB>>, Mode extends 'readonly' | 'readwrite'>(store: IDBPObjectStore<JavdbDB, Names, 'viewedRecords', Mode>, keys: ReadonlySet<string>, identify: ViewedSourceIdentifier): Promise<Map<string, VideoRecord | null>> {
  const matches = new Map<string, VideoRecord | null>();
  let cursor = await store.openCursor();
  while (cursor) {
    const row = cursor.value as VideoRecord; const key = identify(row);
    if (key && keys.has(key)) matches.set(key, matches.has(key) ? null : row);
    cursor = await cursor.continue();
  }
  return matches;
}
export async function readViewedSourceMatches(keys: string[], identify: ViewedSourceIdentifier): Promise<Map<string, VideoRecord | null>> {
  if (!keys.length) return new Map();
  const tx = (await initDB()).transaction('viewedRecords', 'readonly');
  try { const matches = await scanViewedSourceMatches(tx.store, new Set(keys), identify);await tx.done;return matches; }
  catch (error) { await tx.done.catch(() => {});throw error; }
}
export type ViewedSourceGuard = { key: string; additionalKeys?: string[]; identify: ViewedSourceIdentifier };
export async function assertViewedSourceTarget<Names extends Array<StoreNames<JavdbDB>>, Mode extends 'readonly' | 'readwrite'>(store: IDBPObjectStore<JavdbDB, Names, 'viewedRecords', Mode>, id: string, guard: ViewedSourceGuard): Promise<void> {
  const matches = await scanViewedSourceMatches(store, new Set([guard.key, ...(guard.additionalKeys ?? [])]), guard.identify);
  const match = matches.get(guard.key);
  if (!match || match.deletedAt || match.id !== id || [...matches.values()].some(row => !row || row.deletedAt || row.id !== id)) throw new Error('原站对应记录已变化，请重新读取后操作');
}
