import { withSourceMovieRelationWrite } from './sourceMovieRelationLock';
/** @file sourceMovieStore.ts @description 来源历史与当前完整字段同事务保存 @module platform/storage */
import { summarizeSourceMovie, type SourceMovieQuery, type SourceMoviePage } from '../../shared/protocols/sourceMovieQuery';
import { openMultisiteDatabase } from './multisiteDatabase';
import { sourceMovieKey, type SourceMovieHead, type SourceMovieInput } from '../../shared/protocols/sourceMovie';
import { noteSourceHeadCaptured } from '../../features/siteData/siteDataWriteHook';
export async function captureSourceMovies(inputs: SourceMovieInput[], advance: (previous: SourceMovieHead | undefined, input: SourceMovieInput) => SourceMovieHead | undefined): Promise<(SourceMovieHead | null)[]> {
  return withSourceMovieRelationWrite(() => captureLocked(inputs, advance));
}
async function captureLocked(inputs: SourceMovieInput[], advance: (previous: SourceMovieHead | undefined, input: SourceMovieInput) => SourceMovieHead | undefined): Promise<(SourceMovieHead | null)[]> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'sourceObservations'], 'readwrite');
  const heads = tx.objectStore('sourceHeads'); const observations = tx.objectStore('sourceObservations');
  const results: (SourceMovieHead | null)[] = [];
  const changed: SourceMovieHead[] = [];
  try {
    for (const input of inputs) {
      const key = sourceMovieKey(input); const previous = await heads.get(key);
      const next = advance(previous, input);
      if (next && next !== previous) {
        if (next.key !== key || next.revision !== (previous?.revision ?? 0) + 1) throw new Error('来源资料版本无效');
        await observations.add({ key: [key, next.revision], headKey: key, revision: next.revision, observedAt: next.observedAt, input });
        await heads.put(next);
        changed.push(next);
      }
      results.push(next ?? null);
    }
    await tx.done;
    /* P7b 写钩子：新来源 head 逐字段 observe 入队（fire-and-forget，不影响返回值语义）。 */
    for (const head of changed) void noteSourceHeadCaptured(head).catch(() => {});
    return results;
  } catch (error) {
    try { tx.abort(); } catch { /* 已失败/完成的事务不能再次abort。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}

/** 主键顺序分页不因更新资料重排；扫描片有上限，空片仍可有下一页。 */
export async function querySourceMovies(query: SourceMovieQuery): Promise<SourceMoviePage> {
  const tx = (await openMultisiteDatabase()).transaction('sourceHeads', 'readonly');
  const items: SourceMoviePage['items'] = [];
  let cursor = await tx.store.openCursor(query.cursor ? IDBKeyRange.lowerBound(query.cursor.after, true) : undefined);
  let scanned = 0; let after: string | undefined;
  while (cursor && items.length < query.limit && scanned < 500) {
    const head = cursor.value; after = cursor.key; scanned += 1;
    const summary = summarizeSourceMovie(head);
    if ((!query.siteId || head.ref.siteId === query.siteId) && (!query.query || [summary.code,summary.title].some(value => value?.toLowerCase().includes(query.query)))) items.push(summary);
    cursor = await cursor.continue();
  }
  await tx.done;
  return {items,nextCursor:cursor && after ? {after,query:query.query,siteId:query.siteId} : null};
}
export async function readSourceMovie(key: string): Promise<SourceMovieHead | null> {
  return (await (await openMultisiteDatabase()).get('sourceHeads',key)) ?? null;
}

/** Read a subject's current language projections in the same transaction as the selected head. */
export async function readSourceMovieIdentityContext(key: string): Promise<{ head: SourceMovieHead | null; heads: SourceMovieHead[] }> {
  const tx = (await openMultisiteDatabase()).transaction('sourceHeads', 'readonly');
  try {
    const head = await tx.store.get(key);
    const heads = head ? await tx.store.index('by-ref').getAll([head.ref.siteId, head.ref.kind, head.ref.externalId], 65) : [];
    await tx.done;
    return { head: head ?? null, heads };
  } catch (error) { await tx.done.catch(() => {});throw error; }
}

/** 只核准确引用是否存在，不按标题/番号推断目标身份。 */
export async function hasSourceMovie(ref: import('../../shared/protocols/siteMovie').SiteMovieRef): Promise<boolean> {
  return (await (await openMultisiteDatabase()).getKeyFromIndex('sourceHeads', 'by-ref', [ref.siteId, ref.kind, ref.externalId])) !== undefined;
}
