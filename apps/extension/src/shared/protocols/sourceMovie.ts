import { parseSourceIdentity, type SourceIdentityEvidence } from './sourceIdentity';
/** @file sourceMovie.ts @description 本机来源资料消息与独立记录，非Cloud传输协议 @module shared/protocols */
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRef } from './siteMovie';
import { normalizeVideoCodeCandidate } from '../utils/videoCodeExtractor';
import { validCalendarDate } from '../utils/sourceMetadata';
export const SOURCE_ENTITY_FIELDS = { actors: 'actor', directors: 'director', makers: 'maker', publishers: 'publisher', series: 'series', genres: 'genre' } as const;
export type SourceEntityKind = typeof SOURCE_ENTITY_FIELDS[keyof typeof SOURCE_ENTITY_FIELDS];
export interface SourceEntity { ref: { siteId: string; kind: SourceEntityKind; externalId: string }; name: string; url: string }
export type SourceFieldName = 'code' | 'title' | 'coverUrl' | 'releaseDate' | 'durationMinutes' | keyof typeof SOURCE_ENTITY_FIELDS;
export interface SourceField { value: string | number | SourceEntity[]; coverage: 'complete' | 'partial' }
export interface SourceMovieInput {
  ref: SiteMovieRef;
  sourceUrl: string;
  /** 页面语言提示，不当作已证明的字段语言或作品身份。 */
  localeHint: string;
  fields: Partial<Record<SourceFieldName, SourceField>>;
  /** Latest complete-detail identity observation; partial cards do not supply it. */
  identity?: SourceIdentityEvidence;
}
export interface SourceMovieHead extends SourceMovieInput {
  key: string;
  schemaVersion: 1;
  revision: number;
  observedAt: number;
  signature: string;
}
export interface SourceMovieObservation {
  key: [string, number];
  headKey: string;
  revision: number;
  observedAt: number;
  input: SourceMovieInput;
}
export interface SourceMovieCapture { type: 'SOURCE_MOVIE:CAPTURE'; movies: SourceMovieInput[] }
export type SourceMovieResponse = { success: true; heads: (SourceMovieHead | null)[] } | { success: false; error: string };
export const SOURCE_MOVIE_BATCH_SIZE = 50;
export const SOURCE_FIELD_NAMES: readonly SourceFieldName[] = ['code', 'title', 'coverUrl', 'releaseDate', 'durationMinutes', 'actors', 'directors', 'makers', 'publishers', 'series', 'genres'];
export function sourceMovieKey(input: Pick<SourceMovieInput, 'ref' | 'localeHint'>): string { return JSON.stringify([siteMovieKey(input.ref), input.localeHint]); }
function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('来源资料参数无效');
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('来源资料字段无效');
}
function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value) && Array.from(value).every(char => { const code = char.codePointAt(0); return code !== undefined && (code < 0xd800 || code > 0xdfff); });
}
/** 本片只保存无查询凭据的普通公开资源URL；新增资源形态须以真页证据扩充。 */
function publicUrl(value: unknown, allowQuery: boolean): value is string {
  if (!text(value, 2048)) return false;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && (allowQuery || !url.search) && !url.hash; }
  catch { return false; }
}
export function sourcePublicUrl(value: unknown): value is string { return publicUrl(value, false); }
/** 实体查询参数由后台站点适配器逐项核对；不能绕过 route/ref 校验直接持久化。 */
export function sourceEntityUrl(value: unknown): value is string { return publicUrl(value, true); }
export function parseSourceMovieCapture(value: unknown): SourceMovieCapture {
  const request = obj(value); exact(request, ['type', 'movies']);
  if (request.type !== 'SOURCE_MOVIE:CAPTURE' || !Array.isArray(request.movies) || !request.movies.length || request.movies.length > SOURCE_MOVIE_BATCH_SIZE) throw new Error('来源资料参数无效');
  const keys = new Set<string>();
  for (const raw of request.movies) {
    const input = obj(raw); exact(input, ['ref', 'sourceUrl', 'localeHint', 'fields', 'identity']);
    parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: input.ref });
    if (!sourcePublicUrl(input.sourceUrl) || !text(input.localeHint, 48) || !/^(?:und|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i.test(input.localeHint)) throw new Error('来源资料身份无效');
    const key = sourceMovieKey(input as unknown as SourceMovieInput);
    if (keys.has(key)) throw new Error('来源资料身份重复');
    keys.add(key);
    const fields = obj(input.fields); exact(fields, SOURCE_FIELD_NAMES);
    if (Object.hasOwn(input, 'identity')) {
      const identity = parseSourceIdentity(input.identity);
      const code = fields.code === undefined ? undefined : obj(fields.code);
      if (code ? code.coverage !== 'complete' || code.value !== identity.code : identity.code !== null) throw new Error('来源身份与本次完整番号不一致');
    }
    for (const [key, rawField] of Object.entries(fields)) {
      const field = obj(rawField); exact(field, ['value', 'coverage']);
      if (!['partial', 'complete'].includes(String(field.coverage))) throw new Error('来源资料字段无效');
      if (key === 'durationMinutes') {
        if (typeof field.value !== 'number' || !Number.isFinite(field.value) || field.value <= 0 || field.value > 10080) throw new Error('来源资料时长无效');
      } else if (Object.hasOwn(SOURCE_ENTITY_FIELDS, key)) {
        const kind = SOURCE_ENTITY_FIELDS[key as keyof typeof SOURCE_ENTITY_FIELDS];
        if (!Array.isArray(field.value) || !field.value.length || field.value.length > 256) throw new Error('来源资料实体无效');
        const refs = new Set<string>();
        for (const rawEntity of field.value) {
          const entity = obj(rawEntity); exact(entity, ['ref', 'name', 'url']);
          const ref = obj(entity.ref); exact(ref, ['siteId', 'kind', 'externalId']);
          if (ref.siteId !== obj(input.ref).siteId || ref.kind !== kind || !text(ref.externalId, 512) || !text(entity.name, 1024) || !sourceEntityUrl(entity.url) || new URL(entity.url).origin !== new URL(String(input.sourceUrl)).origin) throw new Error('来源资料实体无效');
          const id = JSON.stringify([ref.siteId, ref.kind, ref.externalId]);
          if (refs.has(id)) throw new Error('来源资料实体重复'); refs.add(id);
        }
      } else {
        if (!text(field.value, key === 'title' ? 4096 : key === 'code' ? 128 : 2048)) throw new Error('来源资料字段无效');
        if (key === 'coverUrl' && !sourcePublicUrl(field.value)) throw new Error('来源资料资源无效');
        if (key === 'releaseDate' && !validCalendarDate(field.value)) throw new Error('来源资料日期无效');
        if (key === 'code' && normalizeVideoCodeCandidate(field.value, { allowStandaloneFc2Number: false }) !== field.value) throw new Error('来源资料番号无效');
      }
    }
  }
  const result = structuredClone(request) as unknown as SourceMovieCapture;
  for (const input of result.movies) if (input.identity !== undefined) input.identity = parseSourceIdentity(input.identity);
  return result;
}
