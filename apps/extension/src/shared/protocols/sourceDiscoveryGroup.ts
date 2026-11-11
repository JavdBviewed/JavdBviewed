/** 本地发现分组；完整成员版本只用于本机事务确认，不作为Cloud协议。 */
import type { SourceDiscoveredWork } from './sourceSubscription';
import { parseSiteMovieRequest, siteMovieKey } from './siteMovie';
export const SOURCE_DISCOVERY_GROUP_LIMIT = 64;
export interface SourceDiscoveryMember { key: string; bindingRevision: number; stateRevision: number | null }
export interface SourceDiscoveryGroup {
  key: string; basis: 'same-source' | 'explicit-legacy' | 'proven-identity' | 'explicit-source';
  token?: string;
  members: SourceDiscoveryMember[]; works: SourceDiscoveredWork[];
  isRead: boolean; isHidden: boolean; conflicts: { isRead: boolean; isHidden: boolean };
}
export type SourceDiscoveryGroupRequest =
  | { type: 'SOURCE_SUBSCRIPTION:GROUPS'; filter: 'all' | 'unread' | 'hidden'; after?: string }
  | { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE'; key: string; field: 'isRead' | 'isHidden'; value: boolean; expectedMembers: SourceDiscoveryMember[]; expectedGroupToken?: string };
/** 身份键必须完整且规范，不能接受仅番号或JSON别名。 */
export function validateDiscoveryKey(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('发现身份无效');
  const key = JSON.parse(value);
  if (!Array.isArray(key) || key.length !== 5 || key[0] !== 'site' || key[1] !== 1) throw new Error('发现身份无效');
  const ref = { siteId: key[2], kind: key[3], externalId: key[4] };
  parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref });
  if (siteMovieKey(ref) !== value) throw new Error('发现身份无效');
}
export function validateDiscoveryMembers(value: unknown): asserts value is SourceDiscoveryMember[] {
  if (!Array.isArray(value) || !value.length || value.length > SOURCE_DISCOVERY_GROUP_LIMIT) throw new Error('发现成员无效');
  const keys = new Set<string>();
  for (const member of value) {
    if (!member || typeof member !== 'object' || Array.isArray(member) || Object.keys(member).length !== 3
      || Object.keys(member).some(key => !['key', 'bindingRevision', 'stateRevision'].includes(key))) throw new Error('发现成员字段无效');
    validateDiscoveryKey(member.key);
    if (keys.has(member.key) || !Number.isSafeInteger(member.bindingRevision) || member.bindingRevision < 0
      || member.stateRevision !== null && (!Number.isSafeInteger(member.stateRevision) || member.stateRevision < 0)) throw new Error('发现成员版本无效');
    keys.add(member.key);
  }
}
