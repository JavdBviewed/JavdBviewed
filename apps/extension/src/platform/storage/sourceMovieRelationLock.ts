/** Serialize relationship-sensitive writes across the worker and extension pages. */
const SOURCE_MOVIE_RELATIONS = 'javdb:source-movie-relations';

export async function withSourceMovieRelationWrite<T>(work: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    throw new Error('浏览器暂不支持安全保存来源关联，请更新浏览器后重试');
  }
  return navigator.locks.request(SOURCE_MOVIE_RELATIONS, { mode: 'exclusive' }, work);
}
