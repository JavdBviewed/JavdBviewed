/** 从当前来源证据独立识别同作品；只读分组不创建人工关联或共享状态。 */
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import { resolveSourceIdentity, sameProvenWork } from './sourceIdentity';
import { compareSourceKeys } from './sourceProjection';
import { SOURCE_IDENTITY_SUBJECT_LIMIT, SOURCE_IDENTITY_BUCKET_LIMIT, type SourceIdentityReader } from '../../shared/protocols/sourceMovieProjection';
export type SourceIdentityProfile = (head: SourceMovieHead) => string | undefined;
interface Subject { heads: SourceMovieHead[]; state?: SiteMovieRecord }
function hasDecision(subject: Subject): boolean {
  const state = subject.state;
  if (!state) return false;
  return !!state.legacyRecordId || (state.sourceTarget ? siteMovieKey(state.sourceTarget) !== state.key : state.bindingRevision > 0);
}
export async function readProvenSourceMembers(anchor: SourceMovieHead, reader: SourceIdentityReader, profile: SourceIdentityProfile) {
  const key = siteMovieKey(anchor.ref);
  const first = await reader.readSubject(anchor.ref);
  const members = new Map([[key, anchor.ref]]);
  const heads = [...first.heads];
  const result = () => ({ members: [...members.values()].sort((a, b) => compareSourceKeys(siteMovieKey(a), siteMovieKey(b))), heads });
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
    const candidate = resolveSourceIdentity(ref, subject.heads, profile);
    if (sameProvenWork(identity, candidate)) {
      members.set(candidateKey, ref);
      heads.push(...subject.heads);
      if (heads.length > 256) throw new Error('关联资料超过本次比较范围');
    }
  }
  return result();
}
