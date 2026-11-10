/** 自动组读写始终在同一新库事务读取成员、依据与用户选择。 */
import type { IDBPTransaction } from 'idb';
import { openMultisiteDatabase, type MultisiteDatabase } from './multisiteDatabase';
import { SOURCE_IDENTITY_BUCKET_LIMIT, type SourceAutomaticMemberReader } from '../../shared/protocols/sourceMovieProjection';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
type Transaction<Mode extends 'readonly' | 'readwrite'> = IDBPTransaction<MultisiteDatabase, ['sourceHeads', 'movieStates'], Mode>;
function reader<Mode extends 'readonly' | 'readwrite'>(tx: Transaction<Mode>, resolve: SourceAutomaticMemberReader) {
  const subjects = new Map<string, Promise<{ heads: SourceMovieHead[]; state?: SiteMovieRecord }>>();
  const readSubject = (ref: SiteMovieRef) => {
    const key = siteMovieKey(ref); let existing = subjects.get(key);
    if (!existing) { existing = Promise.all([tx.objectStore('sourceHeads').index('by-ref').getAll([ref.siteId, ref.kind, ref.externalId], 65), tx.objectStore('movieStates').get(key)]).then(([heads, state]) => ({ heads, state })); subjects.set(key, existing); }
    return existing;
  };
  return async (ref: SiteMovieRef): Promise<AutomaticMovieSnapshot | null> => {
    const first = await readSubject(ref);
    if (!first.heads.length || first.state?.legacyRecordId || first.state?.bindingRevision) return null;
    const group = await resolve(first.heads[0], { readSubject, findCode: (scheme, code) => tx.objectStore('sourceHeads').index('by-identity-code').getAll([scheme, code], SOURCE_IDENTITY_BUCKET_LIMIT + 1) });
    if (group.members.length < 2) return null;
    const members = await Promise.all(group.members.map(async member => ({ ref: member, state: (await readSubject(member)).state ?? null })));
    return { members, heads: [...group.heads].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0) };
  };
}
export async function readAutomaticMovieSnapshots(refs: SiteMovieRef[], resolve: SourceAutomaticMemberReader): Promise<Map<string, AutomaticMovieSnapshot | null>> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'movieStates'], 'readonly');
  try {
    const get = reader(tx, resolve); const results = new Map<string, AutomaticMovieSnapshot | null>();
    for (const ref of refs) {
      const key = siteMovieKey(ref); if (results.has(key)) continue;
      const group = await get(ref); results.set(key, group);
      if (group) for (const member of group.members) results.set(siteMovieKey(member.ref), group);
    }
    await tx.done; return results;
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
export async function writeAutomaticMovieSnapshot(ref: SiteMovieRef, resolve: SourceAutomaticMemberReader, checkAndMutate: (current: AutomaticMovieSnapshot | null) => SiteMovieRecord[]): Promise<AutomaticMovieSnapshot> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'movieStates'], 'readwrite');
  try {
    const current = await reader(tx, resolve)(ref);
    const next = checkAndMutate(current);
    if (!current || next.length !== current.members.length || next.some((row, i) => row.key !== siteMovieKey(current.members[i].ref))) throw new Error('作品来源或状态已变化，请刷新后重新选择');
    for (const row of next) await tx.objectStore('movieStates').put(row);
    await tx.done; return { ...current, members: current.members.map((member, i) => ({ ref: member.ref, state: next[i] })) };
  } catch (error) { try { tx.abort(); } catch { /* 已结束事务。 */ } await tx.done.catch(() => {}); throw error; }
}
