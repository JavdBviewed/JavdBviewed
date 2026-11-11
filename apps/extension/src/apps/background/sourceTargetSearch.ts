/** 返回可明确选择的稳定作品种子；搜索不写关系、不自动挑第一个匹配。 */
import { querySourceMovies, hasSourceMovie } from '../../platform/storage/sourceMovieStore';
import { readSiteMovies } from '../../platform/storage/siteMovieStore';
import { siteMovieKey, type SiteMovieRef, type SourceMovieCandidate } from '../../shared/protocols/siteMovie';
import type { SourceMovieQuery } from '../../shared/protocols/sourceMovieQuery';
export const sourceTargetExists = hasSourceMovie;
export async function searchSourceTargets(query: string, anchor: SiteMovieRef): Promise<SourceMovieCandidate[]> {
  const result = new Map<string, SourceMovieCandidate>();
  let cursor: SourceMovieQuery['cursor'];
  do {
    const page = await querySourceMovies({ type: 'SOURCE_MOVIE:QUERY', query: query.trim().toLowerCase(), siteId: '', limit: 50, ...(cursor ? { cursor } : {}) });
    const items = [...new Map(page.items.map(item => [siteMovieKey(item.ref), item])).values()];
    const states = await readSiteMovies(items.map(item => item.ref));
    for (const [i, item] of items.entries()) {
      const state = states[i];
      if (siteMovieKey(item.ref) !== siteMovieKey(anchor) && (state?.legacyRecordId || state?.sourceTarget && siteMovieKey(state.sourceTarget) !== siteMovieKey(item.ref))) continue;
      result.set(siteMovieKey(item.ref), { ref: item.ref, title: item.title || item.code || item.ref.externalId, bindingRevision: state?.bindingRevision ?? 0 });
      if (result.size === 20) return [...result.values()];
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return [...result.values()];
}
