import { validateDiscoveryKey, validateDiscoveryMembers, type SourceDiscoveryGroup, type SourceDiscoveryGroupRequest } from './sourceDiscoveryGroup';
import type { SourceSchedulingState } from './sourceSubscriptionScheduling';
/** 通用本地演员订阅协议；不作为Cloud传输协议。 */
import { parseSiteMovieRequest, siteMovieKey } from './siteMovie';
import { parseSourceMovieCapture, sourcePublicUrl, type SourceMovieInput } from './sourceMovie';
export const SOURCE_CHECK_INTERVALS = [0, 60, 360, 720, 1440] as const;
export type SourceCheckInterval = typeof SOURCE_CHECK_INTERVALS[number];
export class SourceSubscriptionError extends Error { }
export interface ActorRef { siteId: string; kind: 'actor'; externalId: string }
export interface SourceSubscriptionInput { ref: ActorRef; name: string; url: string; enabled: boolean; removed: boolean; expectedRevision: number }
export interface SourceScanCheckpoint { runId: string; nextUrl?: string; visited: string[]; pages: number; status: 'partial' | 'complete' }
export interface SourceSubscription {
  key: string; schemaVersion: 1; ref: ActorRef; name: string; url: string;
  revision: number; enabled: boolean; createdAt: number; updatedAt: number;
  removedAt?: number; lastCheckedAt?: number; scan?: SourceScanCheckpoint;
}
export interface SourceDiscoveredWork {
  key: string; schemaVersion: 1; movie: SourceMovieInput;
  sources: Array<{ subscriptionKey: string; ref: ActorRef; name: string; discoveredAt: number }>;
  discoveredAt: number; updatedAt: number; isRead: boolean; isHidden: boolean; stateRevision: number;
  /** 缺少某维选择不代表用户明确设置false。旧记录没有此字段时保守读取。 */
  stateChoices?: Partial<Record<'isRead' | 'isHidden', boolean>>;
}
export type SourceSubscriptionRequest =
  | SourceDiscoveryGroupRequest
  | { type: 'SOURCE_SUBSCRIPTION:RUNTIME' }
  | { type: 'SOURCE_SUBSCRIPTION:SCHEDULE'; ref: ActorRef; expectedRevision: number; intervalMinutes: number }
  | { type: 'SOURCE_SUBSCRIPTION:GET'; ref: ActorRef }
  | ({ type: 'SOURCE_SUBSCRIPTION:SET' } & SourceSubscriptionInput)
  | { type: 'SOURCE_SUBSCRIPTION:LIST'; after?: string }
  | { type: 'SOURCE_SUBSCRIPTION:WORKS'; after?: string; filter: 'all' | 'unread' | 'hidden' }
  | { type: 'SOURCE_SUBSCRIPTION:SCAN'; ref: ActorRef; expectedRevision: number; restart: boolean }
  | { type: 'SOURCE_SUBSCRIPTION:STOP'; ref: ActorRef; expectedRevision: number }
  | { type: 'SOURCE_SUBSCRIPTION:STATE'; key: string; field: 'isRead' | 'isHidden'; value: boolean; expectedRevision: number };
export type SourceSubscriptionResponse = { success: true; runtime?: SourceSchedulingState; subscription?: SourceSubscription; subscriptions?: SourceSubscription[]; works?: SourceDiscoveredWork[]; groups?: SourceDiscoveryGroup[]; next?: string; notice?: string } | { success: false; error: string };
export function actorKey(ref: ActorRef): string { return JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]); }
export function sourceSubscriptionObject(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('订阅数据无效');
  const row = value as Record<string, unknown>;
  if (required.some(k => !Object.hasOwn(row, k)) || Object.keys(row).some(k => ![...required, ...optional].includes(k))) throw new Error('订阅字段无效');
  return row;
}
export function subscriptionInteger(value: unknown, minimum = 0): void { if (!Number.isSafeInteger(value) || Number(value) < minimum) throw new Error('订阅版本或时间无效'); }
export function subscriptionText(value: unknown, max: number): void {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value) || Array.from(value).some(c => { const n = c.codePointAt(0)!; return n >= 0xd800 && n <= 0xdfff; })) throw new Error('订阅文字无效');
}
export function validateActorRef(value: unknown): asserts value is ActorRef {
  const ref = sourceSubscriptionObject(value, ['siteId', 'kind', 'externalId']);
  if (ref.kind !== 'actor') throw new Error('订阅演员身份无效');
  parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: { ...ref, kind: 'movie' } });
  subscriptionText(ref.externalId, 512);
}
export function parseSourceSubscriptionRequest(value: unknown): SourceSubscriptionRequest {
  const row = value as Record<string, unknown>;
  const fields: Record<string, string[]> = {
    'SOURCE_SUBSCRIPTION:RUNTIME': [], 'SOURCE_SUBSCRIPTION:SCHEDULE': ['ref', 'expectedRevision', 'intervalMinutes'],
    'SOURCE_SUBSCRIPTION:GROUPS': ['filter'], 'SOURCE_SUBSCRIPTION:GROUP_STATE': ['key', 'field', 'value', 'expectedMembers'],
    'SOURCE_SUBSCRIPTION:GET': ['ref'], 'SOURCE_SUBSCRIPTION:SET': ['ref', 'name', 'url', 'enabled', 'removed', 'expectedRevision'],
    'SOURCE_SUBSCRIPTION:LIST': [], 'SOURCE_SUBSCRIPTION:WORKS': ['filter'], 'SOURCE_SUBSCRIPTION:SCAN': ['ref', 'expectedRevision', 'restart'],
    'SOURCE_SUBSCRIPTION:STOP': ['ref', 'expectedRevision'], 'SOURCE_SUBSCRIPTION:STATE': ['key', 'field', 'value', 'expectedRevision'],
  };
  if (!row || typeof row.type !== 'string' || !Object.hasOwn(fields, row.type)) throw new Error('订阅操作无效');
  sourceSubscriptionObject(row, ['type', ...fields[row.type]], row.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE' ? ['expectedGroupToken'] : ['SOURCE_SUBSCRIPTION:LIST', 'SOURCE_SUBSCRIPTION:WORKS', 'SOURCE_SUBSCRIPTION:GROUPS'].includes(row.type) ? ['after'] : []);
  if (Object.hasOwn(row, 'expectedGroupToken') && (typeof row.expectedGroupToken !== 'string' || !/^[a-f0-9]{64}$/.test(row.expectedGroupToken))) throw new Error('发现身份版本无效');
  if ('ref' in row) validateActorRef(row.ref);
  if ('expectedRevision' in row) subscriptionInteger(row.expectedRevision);
  if (row.type === 'SOURCE_SUBSCRIPTION:SET') {
    subscriptionText(row.name, 512); if (!sourcePublicUrl(row.url) || typeof row.enabled !== 'boolean' || typeof row.removed !== 'boolean') throw new Error('订阅资料无效');
  }
  if ('intervalMinutes' in row && !SOURCE_CHECK_INTERVALS.includes(row.intervalMinutes as SourceCheckInterval)) throw new SourceSubscriptionError('检查周期无效');
  if ('after' in row) subscriptionText(row.after, 2048);
  if ('restart' in row && typeof row.restart !== 'boolean') throw new Error('检查参数无效');
  if ('filter' in row && (typeof row.filter !== 'string' || !['all', 'unread', 'hidden'].includes(row.filter))) throw new Error('发现筛选无效');
  if (row.type === 'SOURCE_SUBSCRIPTION:STATE' || row.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE') {
    subscriptionText(row.key, 2048); if (typeof row.field !== 'string' || !['isRead', 'isHidden'].includes(row.field) || typeof row.value !== 'boolean') throw new Error('发现状态无效');
  }
  if (row.type === 'SOURCE_SUBSCRIPTION:GROUP_STATE') { validateDiscoveryKey(row.key); validateDiscoveryMembers(row.expectedMembers); }
  return structuredClone(row) as unknown as SourceSubscriptionRequest;
}
export function validateSubscription(value: unknown): asserts value is SourceSubscription {
  const row = sourceSubscriptionObject(value, ['key', 'schemaVersion', 'ref', 'name', 'url', 'revision', 'enabled', 'createdAt', 'updatedAt'], ['removedAt', 'lastCheckedAt', 'scan']);
  validateActorRef(row.ref); subscriptionText(row.name, 512);
  if (row.key !== actorKey(row.ref) || row.schemaVersion !== 1 || !sourcePublicUrl(row.url) || typeof row.enabled !== 'boolean') throw new Error('订阅记录无效');
  subscriptionInteger(row.revision, 1); subscriptionInteger(row.createdAt); subscriptionInteger(row.updatedAt);
  for (const key of ['removedAt', 'lastCheckedAt']) if (key in row) subscriptionInteger(row[key]);
  if ('removedAt' in row && row.enabled) throw new Error('已取消订阅不能启用');
  if (row.scan !== undefined) {
    const scan = sourceSubscriptionObject(row.scan, ['runId', 'visited', 'pages', 'status'], ['nextUrl']); subscriptionText(scan.runId, 128);
    if (!Array.isArray(scan.visited) || scan.visited.length > 1000 || !scan.visited.every(sourcePublicUrl) || new Set(scan.visited).size !== scan.visited.length || scan.pages !== scan.visited.length || !['partial', 'complete'].includes(String(scan.status))) throw new Error('检查进度无效');
    if (scan.status === 'partial' ? !sourcePublicUrl(scan.nextUrl) || scan.visited.includes(scan.nextUrl) : 'nextUrl' in scan) throw new Error('检查分页无效');
    const origin = new URL(row.url).origin;
    if ([...scan.visited, ...(scan.nextUrl ? [scan.nextUrl] : [])].some(url => new URL(String(url)).origin !== origin)) throw new Error('检查分页来源无效');
  }
}
export function validateDiscoveredWork(value: unknown): asserts value is SourceDiscoveredWork {
  const row = sourceSubscriptionObject(value, ['key', 'schemaVersion', 'movie', 'sources', 'discoveredAt', 'updatedAt', 'isRead', 'isHidden', 'stateRevision'], ['stateChoices']);
  const movie = parseSourceMovieCapture({ type: 'SOURCE_MOVIE:CAPTURE', movies: [row.movie] }).movies[0];
  if (row.schemaVersion !== 1 || row.key !== siteMovieKey(movie.ref) || typeof row.isRead !== 'boolean' || typeof row.isHidden !== 'boolean' || !Array.isArray(row.sources) || !row.sources.length || row.sources.length > 1000) throw new Error('发现记录无效');
  for (const key of ['discoveredAt', 'updatedAt', 'stateRevision']) subscriptionInteger(row[key]);
  if ('stateChoices' in row) {
    const choices = sourceSubscriptionObject(row.stateChoices, [], ['isRead', 'isHidden']);
    if (!Object.keys(choices).length || Number(row.stateRevision) < 1) throw new Error('发现选择无效');
    for (const field of ['isRead', 'isHidden'] as const) {
      if (field in choices && typeof choices[field] !== 'boolean' || row[field] !== (choices[field] === true)) throw new Error('发现选择与状态不一致');
    }
  }
  const keys = new Set<string>();
  for (const raw of row.sources) {
const edge = sourceSubscriptionObject(raw, ['subscriptionKey', 'ref', 'name', 'discoveredAt']); validateActorRef(edge.ref); subscriptionText(edge.name, 512); subscriptionInteger(edge.discoveredAt);
    if (edge.subscriptionKey !== actorKey(edge.ref) || edge.ref.siteId !== movie.ref.siteId || keys.has(edge.subscriptionKey as string)) throw new Error('发现来源无效'); keys.add(edge.subscriptionKey as string);
  }
}
