/** 人工目标是固定作品种子，不沿来源当前绑定追链；附件不提供独立身份。 */
import { siteMovieKey, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceWorkGroupReader, SourceWorkGroup } from '../../shared/protocols/sourceMovieProjection';
import { readProvenSourceMembers, type SourceIdentityProfile } from './provenSourceMembers';
import { compareSourceKeys } from './sourceProjection';
export async function readSourceWorkGroup(anchor: SiteMovieRef, reader: SourceWorkGroupReader, profile: SourceIdentityProfile): Promise<SourceWorkGroup> {
  const first = await reader.readSubject(anchor);
  const target = first.state?.sourceTarget ?? anchor;
  const subject = await reader.readSubject(target);
  // 自动组（无固定目标）与固定目标组都从 target 的强证据出发；矛盾主体由 proven 解析显式带出。
  const proven = subject.heads.length ? await readProvenSourceMembers(subject.heads[0], reader, profile) : { members: [target] as SiteMovieRef[], heads: subject.heads, conflicts: [] as SourceWorkGroup['conflicts'] };
  const roots = proven.members;
  const conflicts = proven.conflicts;
  const subjects = new Map<string, SiteMovieRef>();
  const heads = new Map<string, SourceWorkGroup['heads'][number]>();
  for (const root of roots) {
    const key = siteMovieKey(root); const current = await reader.readSubject(root);
    // 重绑原始来源不挪走其作品seed；反向读时不能把该页面拉回旧作品。
    if (!current.state?.legacyRecordId && (!current.state?.sourceTarget || siteMovieKey(current.state.sourceTarget) === key) && (current.state || current.heads.length || key === siteMovieKey(anchor))) subjects.set(key, root);
    const attachments = await reader.findSourceTarget(root);
    if (attachments.length > 64) throw new Error('关联来源超出本次核对范围');
    for (const row of attachments) {
      if (!row.legacyRecordId && row.sourceTarget && siteMovieKey(row.sourceTarget) === key) subjects.set(row.key, row.ref);
    }
  }
  if (roots.length > 64 || subjects.size > 64) throw new Error('关联来源超出本次核对范围');
  for (const ref of subjects.values()) {
    const current = await reader.readSubject(ref);
    if (current.heads.length > 64) throw new Error('来源资料超出本次核对范围');
    for (const head of current.heads) heads.set(head.key, head);
    if (heads.size > 256) throw new Error('关联资料超出本次核对范围');
  }
  const sorted = (refs: SiteMovieRef[]) => refs.sort((a,b) => compareSourceKeys(siteMovieKey(a),siteMovieKey(b)));
  return { roots: sorted(roots), subjects: sorted([...subjects.values()]), heads: [...heads.values()].sort((a,b) => compareSourceKeys(a.key,b.key)), conflicts: conflicts.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0) };
}
