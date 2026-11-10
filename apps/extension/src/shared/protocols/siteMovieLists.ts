/** @file siteMovieLists.ts @description 本地清单的混合成员查询，游标绑定准确清单 @module shared/protocols */
import { validateSiteMovieListIds, type SiteMovieRef, type SiteMovieView } from './siteMovie';
import { parseSiteFavoriteQuery } from './siteMovieFavorites';
import type { VideoStatus } from '../../types';
export type SiteListCursor = { listId: string; stage: 'legacy'; offset: number } | { listId: string; stage: 'source'; after?: string };
export interface SiteListQuery { type: 'SITE_LIST:QUERY'; listId: string; limit: number; cursor?: SiteListCursor }
export type SiteListRequest = SiteListQuery | { type: 'SITE_LIST:OPTIONS' } | { type: 'SITE_LIST:REMOVE_LEGACY'; listId: string; videoId: string };
export type SiteListMember = { key: string; title: string; status: VideoStatus | null } & (
  { kind: 'legacy'; id: string } | { kind: 'source'; ref: SiteMovieRef; bindingRevision: number; group?: SiteMovieView['group'] }
);
export interface SiteListPage { list: { id: string; name: string }; items: SiteListMember[]; nextCursor: SiteListCursor | null }
export type SiteListResponse = { success: true; lists?: Array<{ id: string; name: string }>; page?: SiteListPage } | { success: false; error: string };
function object(value: unknown, keys: string[]): Record<string, unknown> {
 if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error('清单查询参数无效');
 return value as Record<string, unknown>;
}
export function parseSiteListRequest(value: unknown): SiteListRequest {
 const row = object(value, ['type', 'listId', 'limit', 'cursor', 'videoId']);
 if (row.type === 'SITE_LIST:OPTIONS') { object(row, ['type']); return { type: row.type }; }
 validateSiteMovieListIds([row.listId]);
 if (row.type === 'SITE_LIST:REMOVE_LEGACY') { object(row, ['type', 'listId', 'videoId']); validateSiteMovieListIds([row.videoId]); return structuredClone(row) as unknown as SiteListRequest; }
 if (row.type !== 'SITE_LIST:QUERY' || !Number.isSafeInteger(row.limit) || Number(row.limit) < 1 || Number(row.limit) > 50) throw new Error('清单查询参数无效');
 object(row, ['type', 'listId', 'limit', 'cursor']);
 if (row.cursor !== undefined) {
  const cursor = object(row.cursor, ['listId', 'stage', 'offset', 'after']);
  if (cursor.listId !== row.listId) throw new Error('清单游标无效');
  if (cursor.stage === 'legacy') {
   object(cursor, ['listId', 'stage', 'offset']);
   if (!Number.isSafeInteger(cursor.offset) || Number(cursor.offset) < 0) throw new Error('清单游标无效');
  } else if (cursor.stage === 'source') {
   object(cursor, ['listId', 'stage', 'after']);
   parseSiteFavoriteQuery({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 1, ...(cursor.after !== undefined ? { after: cursor.after } : {}) });
  } else throw new Error('清单游标无效');
 }
 return structuredClone(row) as unknown as SiteListQuery;
}
