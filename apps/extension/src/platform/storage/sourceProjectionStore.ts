/** 在同一快照中读取已确认成员及其当前资料；索引查候选，不扫描观察历史。 */
import { SOURCE_IDENTITY_BUCKET_LIMIT, type SourceWorkGroup, type SourceWorkGroupResolver } from '../../shared/protocols/sourceMovieProjection';
import { openMultisiteDatabase } from './multisiteDatabase';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
export async function readSourceProjectionMembers(key: string, resolveAutomatic: SourceWorkGroupResolver) {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'movieStates'], 'readonly');
  try {
    const head = await tx.objectStore('sourceHeads').get(key);
    if (!head) { await tx.done;return null; }
    const state = await tx.objectStore('movieStates').get(siteMovieKey(head.ref));
    if (!state?.legacyRecordId) {
      const group = await resolveAutomatic(head.ref, {
        async readSubject(ref) {
          const [heads, current] = await Promise.all([
            tx.objectStore('sourceHeads').index('by-ref').getAll([ref.siteId, ref.kind, ref.externalId], 65),
            tx.objectStore('movieStates').get(siteMovieKey(ref)),
          ]);
          return { heads, state: current };
        },
        findSourceTarget: ref => tx.objectStore('movieStates').index('by-source-target').getAll([ref.siteId, ref.kind, ref.externalId], 65),
        findCode: (scheme, code) => tx.objectStore('sourceHeads').index('by-identity-code').getAll([scheme, code], SOURCE_IDENTITY_BUCKET_LIMIT + 1),
      });
      await tx.done;
      return { head, members: group.subjects, heads: group.heads, conflicts: group.conflicts, basis: group.roots.length > 1 ? 'proven-identity' as const : group.subjects.length > 1 || state?.sourceTarget ? 'explicit-source' as const : 'same-source' as const };
    }
    const records = state?.legacyRecordId ? await tx.objectStore('movieStates').index('by-legacy').getAll(state.legacyRecordId, 65) : [];
    const members = new Map([[siteMovieKey(head.ref),head.ref]]);
    for (const record of records) members.set(siteMovieKey(record.ref),record.ref);
    if (members.size > 64) throw new Error('关联影片来源过多，请按单个来源查看');
    const heads: SourceMovieHead[] = [];
    for (const ref of members.values()) {
      const rows = await tx.objectStore('sourceHeads').index('by-ref').getAll([ref.siteId,ref.kind,ref.externalId],257-heads.length);
      heads.push(...rows);
      if (heads.length > 256) throw new Error('关联资料过多，请按单个来源查看');
    }
    await tx.done;
    return { head, members: [...members.values()], heads, conflicts: [] as SourceWorkGroup['conflicts'], basis: state?.legacyRecordId ? 'explicit-legacy' as const : 'same-source' as const };
  } catch (error) { await tx.done.catch(() => {});throw error; }
}
