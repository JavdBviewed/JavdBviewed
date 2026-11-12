/** 从当前来源证据独立识别同作品；只读分组不创建人工关联或共享状态。矛盾主体不进组且显式暴露，缺证据不标记。 */
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { SourceIdentityConflict } from '../../shared/protocols/sourceIdentity';
import { resolveSourceIdentity } from './sourceIdentity';
import { compareSourceKeys } from './sourceProjection';
import { SOURCE_IDENTITY_SUBJECT_LIMIT, SOURCE_IDENTITY_BUCKET_LIMIT, type SourceIdentityReader } from '../../shared/protocols/sourceMovieProjection';
export type SourceIdentityProfile = (head: SourceMovieHead) => string | undefined;
export interface ProvenSourceMembers { members: SiteMovieRef[]; heads: SourceMovieHead[]; conflicts: SourceIdentityConflict[] }
interface Subject { heads: SourceMovieHead[]; state?: SiteMovieRecord }
function hasDecision(subject: Subject): boolean {
  const state = subject.state;
  if (!state) return false;
  return !!state.legacyRecordId || (state.sourceTarget ? siteMovieKey(state.sourceTarget) !== state.key : state.bindingRevision > 0);
}
export async function readProvenSourceMembers(anchor: SourceMovieHead, reader: SourceIdentityReader, profile: SourceIdentityProfile): Promise<ProvenSourceMembers> {
  const key = siteMovieKey(anchor.ref);
  const first = await reader.readSubject(anchor.ref);
  const members = new Map([[key, anchor.ref]]);
  const heads = [...first.heads];
  const conflicts: SourceIdentityConflict[] = [];
  const result = (): ProvenSourceMembers => ({ members: [...members.values()].sort((a, b) => compareSourceKeys(siteMovieKey(a), siteMovieKey(b))), heads, conflicts: conflicts.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0) });
  if (hasDecision(first)) return result();
  const identity = resolveSourceIdentity(anchor.ref, first.heads, profile);
  if (identity.status !== 'proven') return result();
  const bucket = await reader.findCode(identity.scheme, identity.code);
  if (bucket.length > SOURCE_IDENTITY_BUCKET_LIMIT) throw new Error('同号来源超过本次识别范围');
  const candidates = new Map([[key, anchor.ref]]);
  for (const row of bucket) candidates.set(siteMovieKey(row.ref), row.ref);
  if (candidates.size > SOURCE_IDENTITY_SUBJECT_LIMIT) throw new Error('同号来源超过本次识别范围');
  for (const [candidateKey, ref] of [...candidates].sort(([a], [b]) => compareSourceKeys(a, b))) {
    if (candidateKey === key) continue;
    const subject = await reader.readSubject(ref);
    if (hasDecision(subject)) continue;
    // 全部当前语言观察可能含不同code，不能只用命中索引的行自证。
    const status = resolveSourceIdentity(ref, subject.heads, profile);
    // 矛盾号/版本矛盾：不进组，显式暴露；不能静默选一个。
    if (status.status === 'conflict') { conflicts.push({ key: candidateKey, reason: status.reason }); continue; }
    // 缺证据不是矛盾：静默跳过，不标记。
    if (status.status !== 'proven' || status.scheme !== identity.scheme || status.code !== identity.code) continue;
    if (status.edition !== identity.edition) { conflicts.push({ key: candidateKey, reason: 'edition' }); continue; }
    members.set(candidateKey, ref);
    heads.push(...subject.heads);
    if (heads.length > 256) throw new Error('关联资料超过本次比较范围');
  }
  return result();
}
