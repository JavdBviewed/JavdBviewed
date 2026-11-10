/** @file collectionFavoriteImport.ts @description 当前收藏页的只读预览与明确添加，复用本地收藏命令 @module features/workMetadata */
import type { MovieSnapshot } from '../siteSupport';
import { sourceWriteExpectation, SITE_MOVIE_BATCH_SIZE, siteMovieKey, type SiteMovieRef, type SiteMovieRequest, type SiteMovieResult, type SiteMovieView } from '../../shared/protocols/siteMovie';
export interface CollectionFavoriteItem {
  ref: SiteMovieRef;
  title?: string;
  bindingRevision: number;
  expectedSourceRecordId?: string;
  expectedGroupToken?: string;
  groupCount?: number;
  state: 'pending' | 'existing' | 'added' | 'failed' | 'blocked';
  error?: string;
}
type Request = (request: SiteMovieRequest) => Promise<SiteMovieResult>;
function matches(view: SiteMovieView | undefined, ref: SiteMovieRef): view is SiteMovieView {
  return !!view?.ref && siteMovieKey(view.ref) === siteMovieKey(ref) && Number.isSafeInteger(view.bindingRevision) && view.bindingRevision >= 0;
}
/** 当前页没有完整收藏集语义：只读当前已加载成员，不做删除或隐式翻页。 */
export async function prepareCollectionFavorites(movies: readonly MovieSnapshot[], request: Request, shouldContinue: () => boolean = () => true): Promise<CollectionFavoriteItem[]> {
  const unique = new Map<string, MovieSnapshot>();
  for (const movie of movies) {
    if (movie.ref.kind !== 'movie') continue;
    const key = siteMovieKey(movie.ref as SiteMovieRef);
    if (!unique.has(key)) unique.set(key, structuredClone(movie));
  }
  const pending = [...unique.values()]; const result: CollectionFavoriteItem[] = [];
  try {
    for (let offset = 0; offset < pending.length; offset += SITE_MOVIE_BATCH_SIZE) {
      if (!shouldContinue()) throw new Error('Preview stopped');
      const batch = pending.slice(offset, offset + SITE_MOVIE_BATCH_SIZE);
      const { movies: views } = await request({ type: 'SITE_MOVIE:GET_MANY', refs: batch.map(movie => movie.ref as SiteMovieRef) });
      if (!shouldContinue()) throw new Error('Preview stopped');
      if (!views || views.length !== batch.length) throw new Error('Incomplete preview');
      const byKey = new Map(views.map(view => [siteMovieKey(view.ref), view]));
      for (const movie of batch) {
        const ref = movie.ref as SiteMovieRef; const view = byKey.get(siteMovieKey(ref));
        if (!matches(view, ref)) throw new Error('Mismatched preview');
        const title = movie.title?.value;
        result.push({ ref, ...(title && title.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(title) ? { title } : {}), bindingRevision: view.bindingRevision, ...sourceWriteExpectation(view), ...(view.group ? { groupCount: view.group.count } : {}),
          state: view.authority.kind === 'unavailable' ? 'blocked' : view.isFavorite === true ? 'existing' : 'pending',
          ...(view.authority.kind === 'unavailable' ? { error: '关联记录不可用，请先处理关联' } : {}),
        });
      }
    }
  } catch { throw new Error('未能完整读取本页收藏，请重新预览'); }
  return result;
}
/** 调用者只在用户确认后执行；仅未确认项可重试，已成功项不会自动重写。 */
export async function importCollectionFavorites(items: readonly CollectionFavoriteItem[], request: Request, options: {
  only?: 'pending' | 'failed';
  shouldContinue?: () => boolean;
  onProgress?: (items: CollectionFavoriteItem[]) => void;
} = {}): Promise<CollectionFavoriteItem[]> {
  const results = structuredClone(items) as CollectionFavoriteItem[];
  const active = () => options.shouldContinue?.() !== false;
  for (const item of results) {
    if (!active()) break;
    if (item.state !== 'pending' && item.state !== 'failed' || options.only && item.state !== options.only) continue;
    try {
      const { movie } = await request({ type: 'SITE_MOVIE:GET', ref: item.ref });
      if (!active()) break;
      if (!matches(movie, item.ref)) throw new Error('Mismatched read');
      if (movie.bindingRevision !== item.bindingRevision || sourceWriteExpectation(movie).expectedSourceRecordId !== item.expectedSourceRecordId || movie.authority.kind === 'unavailable') {
        item.state = 'blocked'; item.error = movie.authority.kind === 'unavailable' ? '关联记录不可用，请先处理关联' : '关联已变化，请重新预览';
      } else if (movie.isFavorite === true) {
        item.state = 'existing'; delete item.error;
      } else if (sourceWriteExpectation(movie).expectedGroupToken !== item.expectedGroupToken) {
        item.state = 'blocked'; item.error = '作品来源或状态已变化，请重新预览';
      } else {
        const { movie: saved } = await request({ type: 'SITE_MOVIE:SET_FAVORITE', ref: item.ref, isFavorite: true,
          expectedBindingRevision: item.bindingRevision, ...(item.expectedSourceRecordId ? { expectedSourceRecordId: item.expectedSourceRecordId } : {}), ...(item.expectedGroupToken ? { expectedGroupToken: item.expectedGroupToken } : {}), ...(item.title ? { title: item.title } : {}) });
        if (!matches(saved, item.ref) || saved.bindingRevision !== item.bindingRevision || sourceWriteExpectation(saved).expectedSourceRecordId !== item.expectedSourceRecordId || saved.isFavorite !== true || saved.authority.kind === 'unavailable') throw new Error('Unconfirmed write');
        item.state = 'added'; delete item.error;
      }
    } catch { item.state = 'failed'; item.error = '结果未确认，重试时会先读取已保存状态'; }
    options.onProgress?.(structuredClone(results));
  }
  return results;
}
