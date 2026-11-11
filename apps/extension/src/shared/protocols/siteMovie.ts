/**
 * @file siteMovie.ts
 * @description 多站点影片的本地状态消息；与Cloud传输协议分离
 * @module shared/protocols
 */
import type { ListRecord, VideoStatus } from '../../types';
export interface SiteMovieRef { siteId: string; kind: 'movie'; externalId: string }
export interface SiteMovieRecord {
  key: string;
  schemaVersion: 1;
  ref: SiteMovieRef;
  status: VideoStatus;
  statusChoice?: VideoStatus;
  stateRevision?: number;
  listChoices?: Record<string, boolean>;
  updatedAt: number;
  bindingRevision: number;
  isFavorite?: boolean;
  favoritedAt?: number;
  listIds?: string[];
  legacyRecordId?: string;
  sourceTarget?: SiteMovieRef;
  title?: string;
}
export type SiteMovieMedia = ({ state: 'ready'; inLibrary: boolean; realWatched: boolean } | { state: 'unavailable' }) & {
  pinned?: { inLibrary?: boolean; realWatched?: boolean };
};
/** 仅明确关联详情读取的用户资料；批量列表不传备注。 */
export interface SiteMovieSharedInfo {
  isFavorite: boolean;
  tags: string[];
  userTags: string[];
  notes?: string;
  userNotes?: string;
  userRating?: number;
}
export interface SiteMovieView {
  ref: SiteMovieRef;
  status: VideoStatus | null;
  isFavorite?: boolean | null;
  listIds?: string[] | null;
  updatedAt: number;
  bindingRevision: number;
  identityConflict?: true;
  group?: { token: string; count: number; basis?: 'proven-identity' | 'explicit-source'; conflicts: { status: boolean; favorite: boolean; lists: string[] } };
  media?: SiteMovieMedia;
  shared?: SiteMovieSharedInfo;
  authority: { kind: 'local' } | { kind: 'legacy' | 'unavailable'; legacyRecordId: string; title?: string; via?: 'same-source' | 'proven-identity' };
}
export interface SourceMovieCandidate { ref: SiteMovieRef; title: string; bindingRevision: number }
export interface SiteMovieCandidate { id: string; title: string; status: VideoStatus; videoCode?: string }
type Base = { ref: SiteMovieRef; expectedSourceRecordId?: string; expectedGroupToken?: string };
/** 所有写入口携带已展示的派生目标；人工关联仍由bindingRevision保护。 */
export function sourceWriteExpectation(view: SiteMovieView): { expectedSourceRecordId?: string; expectedGroupToken?: string } {
  return {
    ...(view.group ? { expectedGroupToken: view.group.token } : {}),
    ...(view.authority.kind !== 'local' && view.authority.via ? { expectedSourceRecordId: view.authority.legacyRecordId } : {}),
  };
}
export type SiteMovieSingleRequest = Base & (
  | { type: 'SITE_MOVIE:GET' }
  | { type: 'SITE_MOVIE:GET_LISTS' }
  | { type: 'SITE_MOVIE:SET_LIST'; listId: string; included: boolean; expectedBindingRevision: number; title?: string }
  | { type: 'SITE_MOVIE:SET_STATUS'; status: VideoStatus; expectedBindingRevision: number; title?: string }
  | { type: 'SITE_MOVIE:SET_FAVORITE'; isFavorite: boolean; expectedBindingRevision: number; title?: string }
  | { type: 'SITE_MOVIE:SEARCH'; query: string }
  | { type: 'SITE_MOVIE:SEARCH_SOURCES'; query: string }
  | { type: 'SITE_MOVIE:BIND_SOURCE'; targetRef: SiteMovieRef; expectedTargetBindingRevision: number; expectedBindingRevision: number }
  | { type: 'SITE_MOVIE:BIND'; legacyRecordId: string; expectedBindingRevision: number }
  | { type: 'SITE_MOVIE:UNBIND'; expectedBindingRevision: number }
);
export const SITE_MOVIE_BATCH_SIZE = 100;
export type SiteMovieRequest = SiteMovieSingleRequest | { type: 'SITE_MOVIE:GET_MANY'; refs: SiteMovieRef[] };
export type SiteMovieResult = { movie?: SiteMovieView; movies?: SiteMovieView[]; candidates?: SiteMovieCandidate[]; sourceCandidates?: SourceMovieCandidate[]; lists?: Array<{ id: string; name: string }> };
export type SiteMovieResponse = ({ success: true } & SiteMovieResult) | { success: false; error: string };
export const SITE_MOVIE_STATUSES: readonly VideoStatus[] = ['untracked', 'browsed', 'want', 'viewed'];
export function siteMovieKey(ref: SiteMovieRef): string { return JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('影片参数无效');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}
/** 消息入口只接受本片字段；站点和页面授权由background依据sender再检查。 */
function validateRef(value: unknown): void {
  const ref = object(value);
  if (Object.keys(ref).some(k => !['siteId', 'kind', 'externalId'].includes(k)) ||
      !text(ref.siteId, 64) || !/^[a-z][a-z0-9-]*$/.test(ref.siteId) || ref.kind !== 'movie' || !text(ref.externalId, 512)) throw new Error('影片身份无效');
}
export function parseSiteMovieRequest(value: unknown): SiteMovieRequest {
  const input = object(value);
  if (input.type === 'SITE_MOVIE:GET_MANY') {
    if (Object.keys(input).some(k => !['type', 'refs'].includes(k)) || !Array.isArray(input.refs) || !input.refs.length || input.refs.length > SITE_MOVIE_BATCH_SIZE) throw new Error('影片参数无效');
    for (const ref of input.refs) validateRef(ref);
    return structuredClone(input) as SiteMovieRequest;
  }
  validateRef(input.ref);
  const fields: Record<string, string[]> = {
    'SITE_MOVIE:GET': [], 'SITE_MOVIE:GET_LISTS': [], 'SITE_MOVIE:SET_LIST': ['listId', 'included', 'expectedBindingRevision', 'title'], 'SITE_MOVIE:SET_STATUS': ['status', 'expectedBindingRevision', 'title'],
    'SITE_MOVIE:SET_FAVORITE': ['isFavorite', 'expectedBindingRevision', 'title'],
    'SITE_MOVIE:SEARCH': ['query'], 'SITE_MOVIE:SEARCH_SOURCES': ['query'],
    'SITE_MOVIE:BIND_SOURCE': ['targetRef', 'expectedTargetBindingRevision', 'expectedBindingRevision'], 'SITE_MOVIE:BIND': ['legacyRecordId', 'expectedBindingRevision'],
    'SITE_MOVIE:UNBIND': ['expectedBindingRevision'],
  };
  if (typeof input.type !== 'string' || !Object.hasOwn(fields, input.type)) throw new Error('影片操作无效');
  const allowed = [...fields[input.type]];
  if (allowed.includes('expectedBindingRevision')) allowed.push('expectedSourceRecordId', 'expectedGroupToken');
  if ('expectedGroupToken' in input && (typeof input.expectedGroupToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedGroupToken))) throw new Error('作品来源版本无效');
  if ('expectedSourceRecordId' in input && !text(input.expectedSourceRecordId, 512)) throw new Error('原站对应记录无效');
  if (Object.keys(input).some(k => !['type', 'ref', ...allowed].includes(k))) throw new Error('影片参数无效');
  if (allowed.includes('expectedBindingRevision') && (!Number.isSafeInteger(input.expectedBindingRevision) || Number(input.expectedBindingRevision) < 0)) throw new Error('关联版本无效');
  if (input.type === 'SITE_MOVIE:SET_STATUS' && !SITE_MOVIE_STATUSES.includes(input.status as VideoStatus)) throw new Error('影片状态无效');
  if (input.type === 'SITE_MOVIE:SET_LIST' && (!text(input.listId, 512) || typeof input.included !== 'boolean')) throw new Error('清单参数无效');
  if (input.type === 'SITE_MOVIE:SET_FAVORITE' && typeof input.isFavorite !== 'boolean') throw new Error('收藏状态无效');
  if (Object.hasOwn(input, 'title') && !text(input.title, 4096)) throw new Error('影片标题无效');
  if ((input.type === 'SITE_MOVIE:SEARCH' || input.type === 'SITE_MOVIE:SEARCH_SOURCES') && !text(input.query, 256)) throw new Error('请输入影片番号或标题');
  if (input.type === 'SITE_MOVIE:BIND' && !text(input.legacyRecordId, 512)) throw new Error('关联记录无效');
  if (input.type === 'SITE_MOVIE:BIND_SOURCE') {
    validateRef(input.targetRef);
    if (!Number.isSafeInteger(input.expectedTargetBindingRevision) || Number(input.expectedTargetBindingRevision) < 0) throw new Error('关联版本无效');
  }
  return structuredClone(input) as SiteMovieRequest;
}

/** 仅扩展创建的普通清单可接受新站成员；不把原站/分类清单当本地目录。 */
export function isLocalMovieList(list: ListRecord): boolean { return list.source === 'local' && list.type === 'local' && !list.deletedAt; }
export function validateSiteMovieListIds(value: unknown): asserts value is string[] {
  if (!Array.isArray(value) || value.length > 1000 || value.some(id => !text(id, 512)) || new Set(value).size !== value.length) throw new Error('清单参数无效');
}
