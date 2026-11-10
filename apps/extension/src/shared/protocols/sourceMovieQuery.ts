import type { SourceIdentityResolution } from './sourceIdentity';
/** @file sourceMovieQuery.ts @description Dashboard来源资料查询消息与摘要 @module shared/protocols */
import type { SourceMovieProjection } from './sourceMovieProjection';
import { parseSourceMovieCapture, sourceMovieKey, type SourceMovieHead } from './sourceMovie';
export interface SourceMovieCursor { after: string; query: string; siteId: string }
export interface SourceMovieQuery { type: 'SOURCE_MOVIE:QUERY'; query: string; siteId: string; limit: number; cursor?: SourceMovieCursor }
export type SourceMovieRead = SourceMovieQuery | { type: 'SOURCE_MOVIE:GET' | 'SOURCE_MOVIE:PROJECT'; key: string };
export interface SourceMovieSummary {
  key: string; ref: SourceMovieHead['ref']; localeHint: string; revision: number; observedAt: number; code?: string; title?: string;
}
export interface SourceMoviePage { items: SourceMovieSummary[]; nextCursor: SourceMovieCursor | null }
export type SourceMovieReadResponse = { success: false; error: string }
  | { success: true; page: SourceMoviePage } | { success: true; head: SourceMovieHead | null; identity?: SourceIdentityResolution } | { success: true; projection: SourceMovieProjection | null };
function record(value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('来源查询参数无效');
  return value as Record<string, unknown>;
}
function validateKey(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('来源标识无效');
  try {
    const [rawRef, localeHint] = JSON.parse(value);
    const [domain, version, siteId, kind, externalId] = JSON.parse(rawRef);
    if (domain !== 'site' || version !== 1) throw new Error();
    const input = { ref: {siteId,kind,externalId}, localeHint, sourceUrl:'https://example.invalid/item', fields:{} };
    parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[input]});
    if (sourceMovieKey(input) !== value) throw new Error();
  } catch { throw new Error('来源标识无效'); }
}
export function parseSourceMovieRead(raw: unknown): SourceMovieRead {
  const input = record(raw, ['type','key','query','siteId','limit','cursor']);
  if (input.type === 'SOURCE_MOVIE:GET' || input.type === 'SOURCE_MOVIE:PROJECT') {
    record(raw,['type','key']); validateKey(input.key); return {type:input.type,key:input.key};
  }
  record(raw,['type','query','siteId','limit','cursor']);
  if (input.type !== 'SOURCE_MOVIE:QUERY' || typeof input.query !== 'string' || input.query.length > 256 || /[\u0000-\u001f\u007f]/.test(input.query)
      || typeof input.siteId !== 'string' || input.siteId.length > 64 || (input.siteId !== '' && !/^[a-z][a-z0-9-]*$/.test(input.siteId))
      || !Number.isSafeInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 50) throw new Error('来源查询参数无效');
  const request: SourceMovieQuery = {type:input.type,query:input.query.trim().toLowerCase(),siteId:input.siteId,limit:Number(input.limit)};
  if (input.cursor !== undefined) {
    const cursor = record(input.cursor,['after','query','siteId']); validateKey(cursor.after);
    if (cursor.query !== request.query || cursor.siteId !== request.siteId) throw new Error('来源查询已变化，请重新搜索');
    request.cursor = {after:cursor.after,query:request.query,siteId:request.siteId};
  }
  return request;
}
export function summarizeSourceMovie(head: SourceMovieHead): SourceMovieSummary {
  const summary: SourceMovieSummary = {key:head.key,ref:{...head.ref},localeHint:head.localeHint,revision:head.revision,observedAt:head.observedAt};
  if (typeof head.fields.code?.value === 'string') summary.code = head.fields.code.value;
  if (typeof head.fields.title?.value === 'string') summary.title = head.fields.title.value;
  return summary;
}
