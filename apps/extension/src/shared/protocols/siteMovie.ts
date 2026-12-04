/**
 * @file siteMovie.ts
 * @description 多站点影片的本地状态消息；与Cloud传输协议分离
 * @module shared/protocols
 */
import type { ListRecord, VideoRecordSourceWire, VideoStatus } from '../../types';
export interface SiteMovieRef { siteId: string; kind: 'movie'; externalId: string }
export interface SiteMovieRecord {
  key: string;
  /** 1=站点行原形状；2=第3批 3a 旧库继承扩形（新字段全部可选，DB v8 不建索引不重排）。 */
  schemaVersion: 1 | 2;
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
  /** 站点详情采集的类别实体 externalId（JavBus genre slug）；老记录缺字段=不参与类别过滤，零误伤。 */
  categories?: string[];
  /**
   * 继承时间戳（schemaVersion=2 行的唯一判据）：存在=由旧库 javdb_v1.viewedRecords 继承而来，
   * 回滚按它批删（features/siteData/legacyInheritance.resetLegacyInheritance）；缺失=手工/绑定/派生行。
   * 刻意不加 IDB 索引：量级为单机存量、回滚走游标扫描即可，少一处 schema 风险。
   */
  inheritedAt?: number;
  // ==== 以下为 3a 继承面：语义对齐 types/index.ts VideoRecord 同名字段，形状原样搬运（不做归一化）。 ====
  /** 用户标签（旧库 tags 原样）。 */
  tags?: string[];
  /** 用户自定义标签（旧库 userTags 原样）。 */
  userTags?: string[];
  /** 用户备注（旧库 userNotes 原样）。 */
  userNotes?: string;
  /** 用户评分（旧库 userRating 原样）。 */
  userRating?: number;
  /** 媒体人工覆盖（旧库同形状；第2批 viewedStatusSiteMerge 透传的同源概念）。 */
  mediaStateOverrides?: { inLibrary?: boolean; realWatched?: boolean };
  /** 播放来源与进度（旧库同名字段；三值线协议枚举）。 */
  sourceType?: VideoRecordSourceWire;
  sourceId?: string;
  positionMs?: number;
  durationMs?: number;
  completed?: boolean;
  /** 演员名称列表（旧库 actors 原样，非 ID）。 */
  actors?: string[];
  /** 旧库创建时间（继承保持原值；新域行不写此字段）。 */
  createdAt?: number;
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
  /** 本地记录已采集的类别实体 externalId；缺省=未采集，调用方不得据此判定命中。 */
  categories?: string[];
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
/** 原站写尝试的审计结果；unknown 表示结果未确认，重试前必须先对账，禁止盲目重发。 */
export type NativeWriteResult = 'known-success' | 'known-fail' | 'unknown';
/** 写原站前由页面侧能力探测得到的前置条件证据；后台不重复推导。 */
export interface NativeWriteCapability {
  siteId: string;
  origin: string;
  /** 当前页是否具备该站点的写前置（登录态渲染的写锚点、token 等）。 */
  ready: boolean;
  /** 探测失败或前提缺失的说明，供UI展示，不进入请求。 */
  reason?: string;
  probedAt: number;
}
/** 用户显式发起的原站写；与本地SITE_MOVIE:SET_FAVORITE分离，后台只转发不代改。 */
export interface NativeWriteJournalEntry {
  id: string;
  siteId: string;
  origin: string;
  ref: SiteMovieRef;
  /** 发起时页面侧探测到的目标标识（如写锚点value），防串片。 */
  target: string;
  intent: 'favorite';
  at: number;
  result: NativeWriteResult;
  /** 失败或未确认的固定说明；不含响应体或token。 */
  reason?: string;
}
export function parseNativeWriteJournalEntry(value: unknown): NativeWriteJournalEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('原站写记录无效');
  const row = value as Record<string, unknown>;
  const text = (key: string, max: number) => { const item = row[key]; if (typeof item !== 'string' || item.length === 0 || item.length > max) throw new Error('原站写记录无效'); return item; };
  if (Object.keys(row).some(key => !['id', 'siteId', 'origin', 'ref', 'target', 'intent', 'at', 'result', 'reason'].includes(key))) throw new Error('原站写记录无效');
  const id = text('id', 64); const siteId = text('siteId', 64); const origin = text('origin', 512);
  if (!/^[a-f0-9-]{8,64}$/.test(id) || !/^[a-z][a-z0-9-]*$/.test(siteId)) throw new Error('原站写记录无效');
  let parsed: URL; try { parsed = new URL(origin); } catch { throw new Error('原站写记录无效'); }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) throw new Error('原站写记录无效');
  parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: row.ref });
  if (row.intent !== 'favorite' || !['known-success', 'known-fail', 'unknown'].includes(String(row.result))) throw new Error('原站写记录无效');
  if (!Number.isSafeInteger(row.at) || Number(row.at) < 0 || Number(row.at) > Number.MAX_SAFE_INTEGER) throw new Error('原站写记录无效');
  const reason = row.reason; if (reason !== undefined && (typeof reason !== 'string' || reason.length > 128 || reason.length === 0)) throw new Error('原站写记录无效');
  return { id, siteId, origin: origin, ref: row.ref as SiteMovieRef, target: text('target', 512), intent: 'favorite', at: Number(row.at), result: row.result as NativeWriteResult, ...(reason !== undefined ? { reason } : {}) };
}
export type SiteMovieSingleRequest = Base & (
  | { type: 'SITE_MOVIE:GET' }
  | { type: 'SITE_MOVIE:GET_LISTS' }
  | { type: 'SITE_MOVIE:SET_LIST'; listId: string; included: boolean; expectedBindingRevision: number; title?: string; categories?: string[] }
  | { type: 'SITE_MOVIE:SET_STATUS'; status: VideoStatus; expectedBindingRevision: number; title?: string; categories?: string[]; automatic?: boolean }
  | { type: 'SITE_MOVIE:SET_FAVORITE'; isFavorite: boolean; expectedBindingRevision: number; title?: string; categories?: string[] }
  | { type: 'SITE_MOVIE:SEARCH'; query: string }
  | { type: 'SITE_MOVIE:SEARCH_SOURCES'; query: string }
  | { type: 'SITE_MOVIE:BIND_SOURCE'; targetRef: SiteMovieRef; expectedTargetBindingRevision: number; expectedBindingRevision: number }
  | { type: 'SITE_MOVIE:BIND'; legacyRecordId: string; expectedBindingRevision: number }
  | { type: 'SITE_MOVIE:UNBIND'; expectedBindingRevision: number }
  | { type: 'SITE_MOVIE:DELETE' }
  | { type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE'; capability: NativeWriteCapability; journal: NativeWriteJournalEntry }
  | { type: 'SITE_MOVIE:READ_NATIVE_JOURNAL' }
);
export const SITE_MOVIE_BATCH_SIZE = 100;
export type SiteMovieRequest = SiteMovieSingleRequest | { type: 'SITE_MOVIE:GET_MANY'; refs: SiteMovieRef[] };
export type SiteMovieResult = { movie?: SiteMovieView; movies?: SiteMovieView[]; candidates?: SiteMovieCandidate[]; sourceCandidates?: SourceMovieCandidate[]; lists?: Array<{ id: string; name: string }>; nativeJournal?: NativeWriteJournalEntry[] };
export type SiteMovieResponse = ({ success: true; statusUpdated?: true } & SiteMovieResult) | { success: false; error: string };
/** 2026-11-19 真机缺陷方案 B：状态写成功在回包携带本页跟进信号——跨页签广播按设计排除来源页签，
 *  本页 favicon 只能由写回包驱动刷新（notifyOtherMovieTabs 排除语义保持不动）。其余写类型不带标志、形状不变。 */
export function statusUpdatedEcho(requestType: SiteMovieRequest['type']): { statusUpdated?: true } {
  return requestType === 'SITE_MOVIE:SET_STATUS' ? { statusUpdated: true } : {};
}
export const SITE_MOVIE_STATUSES: readonly VideoStatus[] = ['untracked', 'browsed', 'want', 'viewed'];
export function siteMovieKey(ref: SiteMovieRef): string { return JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]); }
/** 3b：云实体 id 反解（下行墓碑按 id 定位行）；形状不符返回 null，调用方丢弃并计警。 */
export function siteMovieRefFromKey(key: unknown): SiteMovieRef | null {
  if (typeof key !== 'string' || !key) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(key); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length !== 5) return null;
  const [tag, version, siteId, kind, externalId] = parsed;
  if (tag !== 'site' || version !== 1 || kind !== 'movie') return null;
  if (!text(siteId, 64) || !/^[a-z][a-z0-9-]*$/.test(siteId)) return null;
  if (!text(externalId, 512)) return null;
  return { siteId, kind: 'movie', externalId };
}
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
/** 类别数组口径：≤256 项、逐项非空控制字符安全文本、去重；空数组=显式清空。 */
function categoryList(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 256 && value.every(item => text(item, 128)) && new Set(value).size === value.length;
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
    // automatic 只登记给 SET_STATUS：详情页「进入即录入」用它声明本次写入不是用户手点，服务侧据此不改写已写过的同组来源。
    'SITE_MOVIE:GET': [], 'SITE_MOVIE:GET_LISTS': [], 'SITE_MOVIE:SET_LIST': ['listId', 'included', 'expectedBindingRevision', 'title', 'categories'], 'SITE_MOVIE:SET_STATUS': ['status', 'expectedBindingRevision', 'title', 'categories', 'automatic'],
    'SITE_MOVIE:SET_FAVORITE': ['isFavorite', 'expectedBindingRevision', 'title', 'categories'],
    'SITE_MOVIE:SEARCH': ['query'], 'SITE_MOVIE:SEARCH_SOURCES': ['query'],
    'SITE_MOVIE:BIND_SOURCE': ['targetRef', 'expectedTargetBindingRevision', 'expectedBindingRevision'], 'SITE_MOVIE:BIND': ['legacyRecordId', 'expectedBindingRevision'],
    'SITE_MOVIE:UNBIND': ['expectedBindingRevision'],
    'SITE_MOVIE:DELETE': [],
    'SITE_MOVIE:WRITE_NATIVE_FAVORITE': ['capability', 'journal'],
    'SITE_MOVIE:READ_NATIVE_JOURNAL': [],
  };
  if (typeof input.type !== 'string' || !Object.hasOwn(fields, input.type)) throw new Error('影片操作无效');
  if (input.type === 'SITE_MOVIE:WRITE_NATIVE_FAVORITE') {
    const ref = input.ref as SiteMovieRef;
    const capability = input.capability as NativeWriteCapability | undefined;
    if (!capability || typeof capability !== 'object' || Array.isArray(capability)
      || Object.keys(capability).some(k => !['siteId', 'origin', 'ready', 'reason', 'probedAt'].includes(k))
      || typeof capability.siteId !== 'string' || capability.siteId !== ref.siteId
      || typeof capability.origin !== 'string' || capability.origin.length === 0 || capability.origin.length > 512
      || !/^https?:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(capability.origin)
      || typeof capability.ready !== 'boolean'
      || !Number.isSafeInteger(Number(capability.probedAt)) || Number(capability.probedAt) < 0
      || (capability.reason !== undefined && (typeof capability.reason !== 'string' || capability.reason.length === 0 || capability.reason.length > 128))) throw new Error('原站写前置无效');
    const journal = parseNativeWriteJournalEntry(input.journal);
    if (journal.siteId !== ref.siteId || journal.ref.siteId !== ref.siteId
      || journal.ref.kind !== 'movie' || journal.ref.externalId !== ref.externalId
      || journal.target !== ref.externalId
      || journal.origin !== capability.origin || journal.intent !== 'favorite') throw new Error('原站写目标无效');
    return structuredClone(input) as SiteMovieRequest;
  }
  const allowed = [...fields[input.type]];
  if (allowed.includes('expectedBindingRevision')) allowed.push('expectedSourceRecordId', 'expectedGroupToken');
  if ('expectedGroupToken' in input && (typeof input.expectedGroupToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.expectedGroupToken))) throw new Error('作品来源版本无效');
  if ('expectedSourceRecordId' in input && !text(input.expectedSourceRecordId, 512)) throw new Error('原站对应记录无效');
  if (Object.keys(input).some(k => !['type', 'ref', ...allowed].includes(k))) throw new Error('影片参数无效');
  if (allowed.includes('expectedBindingRevision') && (!Number.isSafeInteger(input.expectedBindingRevision) || Number(input.expectedBindingRevision) < 0)) throw new Error('关联版本无效');
  if (input.type === 'SITE_MOVIE:SET_STATUS' && !SITE_MOVIE_STATUSES.includes(input.status as VideoStatus)) throw new Error('影片状态无效');
  // 自动录入标记必须是布尔值；缺省视为用户明确操作。其它类型带该键已在上面白名单被拒。
  if (Object.hasOwn(input, 'automatic') && typeof input.automatic !== 'boolean') throw new Error('自动录入标记无效');
  if (input.type === 'SITE_MOVIE:SET_LIST' && (!text(input.listId, 512) || typeof input.included !== 'boolean')) throw new Error('清单参数无效');
  if (input.type === 'SITE_MOVIE:SET_FAVORITE' && typeof input.isFavorite !== 'boolean') throw new Error('收藏状态无效');
  if (Object.hasOwn(input, 'title') && !text(input.title, 4096)) throw new Error('影片标题无效');
  if (Object.hasOwn(input, 'categories') && !categoryList(input.categories)) throw new Error('影片類別參數無效');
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
