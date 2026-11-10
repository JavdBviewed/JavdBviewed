import type { SitePage } from '../siteSupport';
import { sourceMovieFromSnapshot } from '../workMetadata';
/** 只返回当前正常演员页面；分页仍由后台按精确身份再次验证。 */
export function captureSourceActorPage(page: SitePage) {
  if (page.snapshot.kind !== 'actor' || page.snapshot.subject?.kind !== 'actor') throw new Error('当前页面不是可读取的演员页');
  const snapshot = page.snapshot;
  const movies = snapshot.movies.map(movie => sourceMovieFromSnapshot(movie, snapshot)).filter(movie => movie !== undefined);
  if (!movies.length) throw new Error('演员页面没有可读取的影片');
  return { url: snapshot.context.url, ref: snapshot.subject, movies, ...(page.bindings.nextPage ? { nextUrl: page.bindings.nextPage.href } : {}) };
}
