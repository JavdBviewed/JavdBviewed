/** 同一事务读取身份、人工关联与发现；动作预检全部成员后原子写入。 */
import type { IDBPTransaction } from 'idb';
import { openMultisiteDatabase, type MultisiteDatabase } from './multisiteDatabase';
import { SOURCE_DISCOVERY_GROUP_LIMIT, type SourceDiscoveryGroup, type SourceDiscoveryGroupRequest } from '../../shared/protocols/sourceDiscoveryGroup';
import { SourceSubscriptionError, type SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import { SOURCE_IDENTITY_BUCKET_LIMIT, type SourceWorkGroupResolver } from '../../shared/protocols/sourceMovieProjection';
import type { SourceMovieHead } from '../../shared/protocols/sourceMovie';
import { noteSourceDiscoveryStateChanges } from '../../features/siteData/siteDataWriteHook';

type GroupMembers = Omit<SourceDiscoveryGroup, 'isRead' | 'isHidden' | 'conflicts' | 'token'>;
type GroupState = Pick<SourceDiscoveryGroup, 'isRead' | 'isHidden' | 'conflicts'>;
type GroupTransaction<Mode extends 'readonly' | 'readwrite'> = IDBPTransaction<MultisiteDatabase, ['movieStates', 'sourceWorks', 'sourceHeads'], Mode>;
interface IdentitySnapshot { heads: SourceMovieHead[]; members: Array<{ key: string; bindingRevision: number }> }
interface GroupSnapshot { group: GroupMembers; identity: IdentitySnapshot | null }
export interface DiscoveryAutomaticResolver {
  resolve: SourceWorkGroupResolver;
  canonical(value: unknown): string;
  token(value: unknown): Promise<string>;
}
const stores: ['movieStates', 'sourceWorks', 'sourceHeads'] = ['movieStates', 'sourceWorks', 'sourceHeads'];
const changed = () => new SourceSubscriptionError('作品来源或状态已变化，请刷新后重新选择');
async function readGroup<Mode extends 'readonly' | 'readwrite'>(tx: GroupTransaction<Mode>, key: string, automatic?: DiscoveryAutomaticResolver): Promise<GroupSnapshot> {
  const anchor = await tx.objectStore('sourceWorks').get(key);
  if (!anchor) throw changed();
  const state = await tx.objectStore('movieStates').get(key);
  let states: Array<{ key: string; bindingRevision: number }> = state?.legacyRecordId
    ? await tx.objectStore('movieStates').index('by-legacy').getAll(state.legacyRecordId, SOURCE_DISCOVERY_GROUP_LIMIT + 1)
    : [{ key, bindingRevision: state?.bindingRevision ?? 0 }];
  let identity: IdentitySnapshot | null = null;
  let provenRoots = 0;
  const readSubject: Parameters<SourceWorkGroupResolver>[1]['readSubject'] = async ref => {
    const [heads, current] = await Promise.all([
      tx.objectStore('sourceHeads').index('by-ref').getAll([ref.siteId, ref.kind, ref.externalId], 65),
      tx.objectStore('movieStates').get(siteMovieKey(ref)),
    ]);
    return { heads, state: current };
  };
  if (automatic && !state?.legacyRecordId) {
    const resolved = await automatic.resolve(anchor.movie.ref, {
      readSubject,
      findCode: (scheme, code) => tx.objectStore('sourceHeads').index('by-identity-code').getAll([scheme, code], SOURCE_IDENTITY_BUCKET_LIMIT + 1),
      findSourceTarget: ref => tx.objectStore('movieStates').index('by-source-target').getAll([ref.siteId, ref.kind, ref.externalId], 65),
    });
    if (resolved.subjects.length > 1) {
      states = await Promise.all(resolved.subjects.map(async ref => ({ key: siteMovieKey(ref), bindingRevision: (await readSubject(ref)).state?.bindingRevision ?? 0 })));
      identity = { heads: resolved.heads, members: states };
      provenRoots = resolved.roots.length;
    }
  }
  if (states.length > SOURCE_DISCOVERY_GROUP_LIMIT) throw new SourceSubscriptionError('关联来源超过64个，请先在番号库页或原站详情页面板上解除部分关联');
  states.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const rows = await Promise.all(states.map(member => tx.objectStore('sourceWorks').get(member.key)));
  const works = rows.filter((row): row is SourceDiscoveredWork => Boolean(row));
  if (!works.some(row => row.key === key)) throw changed();
  return { identity, group: {
    // 组以最小发现主键行做锚点展示；目标行自身不带sourceTarget，basis须锚点无关：
    // 已解析出多成员且证明根唯一时，多成员只可能来自固定目标附件。
    key: works[0].key, basis: provenRoots > 1 ? 'proven-identity' : identity ? 'explicit-source' : state?.legacyRecordId ? 'explicit-legacy' : 'same-source', works,
    members: states.map((member, i) => ({ key: member.key, bindingRevision: member.bindingRevision, stateRevision: rows[i]?.stateRevision ?? null })),
  } };
}
export async function listSourceDiscoveryGroups(filter: 'all' | 'unread' | 'hidden', after: string | undefined, project: (works: SourceDiscoveredWork[]) => GroupState, automatic?: DiscoveryAutomaticResolver): Promise<{ groups: SourceDiscoveryGroup[]; next?: string }> {
  const tx = (await openMultisiteDatabase()).transaction(stores, 'readonly');
  try {
    const snapshots: GroupSnapshot[] = []; const seen = new Set<string>();
    let cursor = await tx.objectStore('sourceWorks').openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
    let last: string | undefined; let scanned = 0;
    while (cursor && snapshots.length < 25 && scanned++ < 500) {
      last = cursor.key;
      if (!seen.has(last)) {
        const snapshot = await readGroup(tx, last, automatic);
        const group = { ...snapshot.group, ...project(snapshot.group.works) };
        for (const member of group.members) seen.add(member.key);
        // 以完整组的最小发现主键展示；不因组跨页重复显示。
        if (group.key === last && (filter === 'hidden' ? group.isHidden : !group.isHidden && (filter === 'all' || !group.isRead))) snapshots.push(snapshot);
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    // WebCrypto只在事务完成后运行，不能让IDB在等待hash时自动提交。
    const groups = await Promise.all(snapshots.map(async ({ group, identity }) => ({ ...group, ...project(group.works), ...(identity && automatic ? { token: await automatic.token(identity) } : {}) })));
    return { groups, ...(cursor && last ? { next: last } : {}) };
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
export async function updateSourceDiscoveryGroup(request: Extract<SourceDiscoveryGroupRequest, { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE' }>, mutate: (previous: SourceDiscoveredWork) => SourceDiscoveredWork, automatic?: DiscoveryAutomaticResolver): Promise<void> {
  const db = await openMultisiteDatabase();
  let expectedIdentity: string | undefined;
  if (automatic) {
    const read = db.transaction(stores, 'readonly');
    let snapshot: GroupSnapshot;
    try { snapshot = await readGroup(read, request.key, automatic); await read.done; }
    catch (error) { await read.done.catch(() => {}); throw error; }
    if (snapshot.identity ? await automatic.token(snapshot.identity) !== request.expectedGroupToken : request.expectedGroupToken !== undefined) throw changed();
    expectedIdentity = automatic.canonical(snapshot.identity);
  } else if (request.expectedGroupToken !== undefined) throw changed();
  const tx = db.transaction(stores, 'readwrite');
  try {
    const { group, identity } = await readGroup(tx, request.key, automatic);
    if (automatic && automatic.canonical(identity) !== expectedIdentity) throw changed();
    const expected = new Map(request.expectedMembers.map(member => [member.key, member]));
    if (expected.size !== request.expectedMembers.length || expected.size !== group.members.length || group.members.some(member => {
      const old = expected.get(member.key);
      return !old || old.bindingRevision !== member.bindingRevision || old.stateRevision !== member.stateRevision;
    })) throw changed();
    const next = group.works.map(mutate);
    if (next.some((work, i) => work.key !== group.works[i].key)) throw new Error('发现身份不匹配');
    for (const work of next) await tx.objectStore('sourceWorks').put(work);
    await tx.done;
    void noteSourceDiscoveryStateChanges({ changes: next.map((work, i) => ({ previous: group.works[i], next: work })) }).catch(() => {});
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已自动中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
