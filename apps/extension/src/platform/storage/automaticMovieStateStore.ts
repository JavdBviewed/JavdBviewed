/** 自动组读写始终在同一新库事务读取成员、依据与用户选择。 */
import type { IDBPTransaction } from 'idb';
import { openMultisiteDatabase, type MultisiteDatabase } from './multisiteDatabase';
import { SOURCE_IDENTITY_BUCKET_LIMIT, type SourceWorkGroupResolver } from '../../shared/protocols/sourceMovieProjection';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
import { noteAutomaticGroupTransitions } from '../../features/siteData/siteDataWriteHook';
/* 3b 实体通道钩子：静态 import，同 siteMovieStore 纪律。 */
import { scheduleEnqueue, enqueueSiteMovieChanges } from '../../features/cloudSync/enqueueLocalChange';
type Transaction<Mode extends 'readonly' | 'readwrite'> = IDBPTransaction<MultisiteDatabase, ['sourceHeads', 'movieStates'], Mode>;
function reader<Mode extends 'readonly' | 'readwrite'>(tx: Transaction<Mode>, resolve: SourceWorkGroupResolver) {
  const subjects = new Map<string, Promise<{ heads: SourceMovieHead[]; state?: SiteMovieRecord }>>();
  const readSubject = (ref: SiteMovieRef) => {
    const key = siteMovieKey(ref); let existing = subjects.get(key);
    if (!existing) { existing = Promise.all([tx.objectStore('sourceHeads').index('by-ref').getAll([ref.siteId, ref.kind, ref.externalId], 65), tx.objectStore('movieStates').get(key)]).then(([heads, state]) => ({ heads, state })); subjects.set(key, existing); }
    return existing;
  };
  return async (ref: SiteMovieRef): Promise<AutomaticMovieSnapshot | null> => {
    const first = await readSubject(ref);
    if (first.state?.legacyRecordId) return null;
    const group = await resolve(ref, {
      readSubject,
      findCode: (scheme, code) => tx.objectStore('sourceHeads').index('by-identity-code').getAll([scheme, code], SOURCE_IDENTITY_BUCKET_LIMIT + 1),
      findSourceTarget: target => tx.objectStore('movieStates').index('by-source-target').getAll([target.siteId, target.kind, target.externalId], 65),
    });
    if (group.roots.length < 2 && group.subjects.length < 2 && !first.state?.sourceTarget) return null;
    const states = (refs: SiteMovieRef[]) => Promise.all(refs.map(async ref => ({ ref, state: (await readSubject(ref)).state ?? null })));
    return { members: await states(group.roots), subjects: await states(group.subjects), heads: group.heads };

  };
}
export async function readAutomaticMovieSnapshots(refs: SiteMovieRef[], resolve: SourceWorkGroupResolver): Promise<Map<string, AutomaticMovieSnapshot | null>> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'movieStates'], 'readonly');
  try {
    const get = reader(tx, resolve); const results = new Map<string, AutomaticMovieSnapshot | null>();
    for (const ref of refs) {
      const key = siteMovieKey(ref); if (results.has(key)) continue;
      const group = await get(ref); results.set(key, group);
      if (group) for (const member of group.subjects ?? group.members) results.set(siteMovieKey(member.ref), group);
    }
    await tx.done; return results;
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
export async function writeAutomaticMovieSnapshot(ref: SiteMovieRef, resolve: SourceWorkGroupResolver, checkAndMutate: (current: AutomaticMovieSnapshot | null) => SiteMovieRecord[]): Promise<AutomaticMovieSnapshot> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceHeads', 'movieStates'], 'readwrite');
  try {
    const current = await reader(tx, resolve)(ref);
    const next = checkAndMutate(current);
    if (!current || next.length !== current.members.length || next.some((row, i) => row.key !== siteMovieKey(current.members[i].ref))) throw new Error('作品来源或状态已变化，请刷新后重新选择');
    for (const row of next) await tx.objectStore('movieStates').put(row);
    await tx.done;
    /* P7b 写钩子：快照落库后逐成员比对状态跃迁入队（fire-and-forget，不影响返回值语义）。 */
    void noteAutomaticGroupTransitions(ref, next, current).catch(() => {});
    /* 3b 实体通道钩子：整组快照逐行入队（继承/BIND 行由工厂过滤，不入队）。 */
    scheduleEnqueue(() => enqueueSiteMovieChanges(next));
    return { ...current, members: current.members.map((member, i) => ({ ref: member.ref, state: next[i] })), ...(current.subjects ? { subjects: current.subjects.map(subject => ({ ...subject, state: next.find(row => row.key === siteMovieKey(subject.ref)) ?? subject.state })) } : {}) };
  } catch (error) { try { tx.abort(); } catch { /* 已结束事务。 */ } await tx.done.catch(() => {}); throw error; }
}
