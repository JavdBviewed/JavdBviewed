/** 将已验证页面快照转换为不含DOM的来源资料。 */
import type { MovieSnapshot, SitePage } from '../siteSupport';
import { sourcePublicUrl, type SourceMovieInput } from '../../shared/protocols/sourceMovie';
export function sourceMovieFromSnapshot(movie: MovieSnapshot, page: Exclude<SitePage['snapshot'], { kind: 'unsupported' }>): SourceMovieInput | undefined {
  if (movie.ref.kind !== 'movie') return undefined;
  return { ref: { ...movie.ref, kind: 'movie' }, sourceUrl: movie.url, localeHint: page.context.locale,
    ...(page.kind === 'detail' ? { identity: { scheme: movie.code?.normalized.startsWith('FC2-') ? 'fc2-ppv' : 'av-catalog', code: movie.code?.normalized ?? null, facts: movie.identityFacts ?? [] } } : {}),
    fields: {
    ...(movie.code ? { code: { value: movie.code.normalized, coverage: page.kind === 'detail' ? 'complete' : 'partial' } as const } : {}),
    ...(movie.title ? { title: movie.title } : {}),
    ...(movie.releaseDate ? { releaseDate: movie.releaseDate } : {}),
    ...(movie.durationMinutes ? { durationMinutes: movie.durationMinutes } : {}),
    ...(movie.actors ? { actors: movie.actors } : {}),
    ...(movie.directors ? { directors: movie.directors } : {}),
    ...(movie.makers ? { makers: movie.makers } : {}),
    ...(movie.publishers ? { publishers: movie.publishers } : {}),
    ...(movie.series ? { series: movie.series } : {}),
    ...(movie.genres ? { genres: movie.genres } : {}),
    ...(movie.coverUrl && sourcePublicUrl(movie.coverUrl.value) ? { coverUrl: movie.coverUrl } : {}),
  } };
}
