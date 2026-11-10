/** @file siteMovieFavorites.ts @description Dashboard新站记录收藏查询 @module shared/protocols */
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRef, type SiteMovieView } from './siteMovie';
import type { VideoStatus } from '../../types';
export interface SiteFavoriteQuery { type: 'SITE_MOVIE:QUERY_FAVORITES'; limit: number; after?: string }
export interface SiteFavoriteItem { key: string; ref: SiteMovieRef; title?: string; status: VideoStatus | null; bindingRevision: number; authority: 'local' | 'legacy'; expectedSourceRecordId?: string; group?: SiteMovieView['group'] }
export interface SiteFavoritePage { items: SiteFavoriteItem[]; nextCursor: string | null }
export type SiteFavoriteResponse = { success: true; page: SiteFavoritePage } | { success: false; error: string };
export function parseSiteFavoriteQuery(value: unknown): SiteFavoriteQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('收藏查询参数无效');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['type', 'limit', 'after'].includes(key)) || row.type !== 'SITE_MOVIE:QUERY_FAVORITES' || !Number.isSafeInteger(row.limit) || Number(row.limit) < 1 || Number(row.limit) > 50) throw new Error('收藏查询参数无效');
  if (row.after !== undefined) {
    if (typeof row.after !== 'string' || row.after.length > 4096) throw new Error('收藏游标无效');
    try {
      const [domain, version, siteId, kind, externalId] = JSON.parse(row.after);
      const ref = { siteId, kind, externalId }; parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref });
      if (domain !== 'site' || version !== 1 || siteMovieKey(ref) !== row.after) throw new Error();
    } catch { throw new Error('收藏游标无效'); }
  }
  return { type: row.type, limit: Number(row.limit), ...(typeof row.after === 'string' ? { after: row.after } : {}) };
}
