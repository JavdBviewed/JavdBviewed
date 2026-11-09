/** @file sourceMovieStore.ts @description 来源历史与当前完整字段同事务保存 @module platform/storage */
import { openMultisiteDatabase } from './multisiteDatabase';
import { sourceMovieKey, type SourceMovieHead, type SourceMovieInput } from '../../shared/protocols/sourceMovie';
export async function captureSourceMovies(inputs: SourceMovieInput[], advance: (previous: SourceMovieHead | undefined, input: SourceMovieInput) => SourceMovieHead | undefined): Promise<(SourceMovieHead | null)[]> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'sourceObservations'], 'readwrite');
  const heads = tx.objectStore('sourceHeads'); const observations = tx.objectStore('sourceObservations');
  const results: (SourceMovieHead | null)[] = [];
  try {
    for (const input of inputs) {
      const key = sourceMovieKey(input); const previous = await heads.get(key);
      const next = advance(previous, input);
      if (next && next !== previous) {
        if (next.key !== key || next.revision !== (previous?.revision ?? 0) + 1) throw new Error('来源资料版本无效');
        await observations.add({ key: [key, next.revision], headKey: key, revision: next.revision, observedAt: next.observedAt, input });
        await heads.put(next);
      }
      results.push(next ?? null);
    }
    await tx.done; return results;
  } catch (error) {
    try { tx.abort(); } catch { /* 已失败/完成的事务不能再次abort。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
