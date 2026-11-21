/**
 * @file siteMovieStore.ts
 * @description 独立的多站点本地记录，不升级旧javdb_v1、不按站点增表
 * @module platform/storage
 */
import { openMultisiteDatabase as open } from './multisiteDatabase';
export { closeMultisiteDatabase as closeSiteMovieStore } from './multisiteDatabase';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import { noteSiteMovieStateChange } from '../../features/siteData/siteDataWriteHook';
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
    const previous: SiteMovieRecord | undefined = await tx.store.get(siteMovieKey(ref));
    const next = mutate(previous);
    if (next.key !== siteMovieKey(ref)) throw new Error('影片身份不匹配');
    await tx.store.put(next); await tx.done;
    /* P7b 写钩子：本地写成功后入队 site-data（fire-and-forget，异常不影响返回值语义）。 */
    void noteSiteMovieStateChange({ ref, previous, next }).catch(() => {});
    return next;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}

/** 收藏查询的有界原始行片；不依赖来源资料head是否采集成功。 */
export async function scanSiteMovieRecords(after?: string): Promise<{ records: SiteMovieRecord[]; hasMore: boolean }> {
  const tx = (await open()).transaction('movieStates', 'readonly');
  try {
    const records: SiteMovieRecord[] = [];
    let cursor = await tx.store.openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
    while (cursor && records.length < 500) { records.push(cursor.value); cursor = await cursor.continue(); }
    await tx.done; return { records, hasMore: !!cursor };
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
