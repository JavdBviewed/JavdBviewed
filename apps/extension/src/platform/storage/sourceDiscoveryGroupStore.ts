/** 在同一事务读取当前人工关联与发现；组动作先预检全部成员，再原子写入。 */
import type { IDBPTransaction } from 'idb';
import { openMultisiteDatabase, type MultisiteDatabase } from './multisiteDatabase';
import { SOURCE_DISCOVERY_GROUP_LIMIT, type SourceDiscoveryGroup, type SourceDiscoveryGroupRequest } from '../../shared/protocols/sourceDiscoveryGroup';
import { SourceSubscriptionError, type SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';

type GroupMembers = Omit<SourceDiscoveryGroup, 'isRead' | 'isHidden' | 'conflicts'>;
type GroupState = Pick<SourceDiscoveryGroup, 'isRead' | 'isHidden' | 'conflicts'>;
type GroupTransaction<Mode extends 'readonly' | 'readwrite'> = IDBPTransaction<MultisiteDatabase, ['movieStates', 'sourceWorks'], Mode>;
async function readGroup<Mode extends 'readonly' | 'readwrite'>(tx: GroupTransaction<Mode>, key: string): Promise<GroupMembers> {
  const state = await tx.objectStore('movieStates').get(key);
  const states = state?.legacyRecordId
    ? await tx.objectStore('movieStates').index('by-legacy').getAll(state.legacyRecordId, SOURCE_DISCOVERY_GROUP_LIMIT + 1)
    : [{ key, bindingRevision: state?.bindingRevision ?? 0 }];
  if (states.length > SOURCE_DISCOVERY_GROUP_LIMIT) throw new SourceSubscriptionError('关联来源超过64个，请先在来源资料中调整关联');
  states.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const rows = await Promise.all(states.map(member => tx.objectStore('sourceWorks').get(member.key)));
  const works = rows.filter((row): row is SourceDiscoveredWork => Boolean(row));
  if (!works.some(row => row.key === key)) throw new SourceSubscriptionError('发现记录已变化，请刷新后重试');
  return {
    key: works[0].key, basis: state?.legacyRecordId ? 'explicit-legacy' : 'same-source', works,
    members: states.map((member, i) => ({ key: member.key, bindingRevision: member.bindingRevision, stateRevision: rows[i]?.stateRevision ?? null })),
  };
}
export async function listSourceDiscoveryGroups(filter: 'all' | 'unread' | 'hidden', after: string | undefined, project: (works: SourceDiscoveredWork[]) => GroupState): Promise<{ groups: SourceDiscoveryGroup[]; next?: string }> {
  const tx = (await openMultisiteDatabase()).transaction(['movieStates', 'sourceWorks'], 'readonly');
  try {
    const groups: SourceDiscoveryGroup[] = []; const seen = new Set<string>();
    let cursor = await tx.objectStore('sourceWorks').openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
    let last: string | undefined; let scanned = 0;
    while (cursor && groups.length < 25 && scanned++ < 500) {
      last = cursor.key;
      if (!seen.has(last)) {
        const rows = await readGroup(tx, last);
        const group = { ...rows, ...project(rows.works) };
        for (const member of group.members) seen.add(member.key);
        // 以完整成员中最小发现主键代表本组，跨页出现的其余成员不会再次展示。
        if (group.key === last && (filter === 'hidden' ? group.isHidden : !group.isHidden && (filter === 'all' || !group.isRead))) groups.push(group);
      }
      cursor = await cursor.continue();
    }
    await tx.done;
    return { groups, ...(cursor && last ? { next: last } : {}) };
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
export async function updateSourceDiscoveryGroup(request: Extract<SourceDiscoveryGroupRequest, { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE' }>, mutate: (previous: SourceDiscoveredWork) => SourceDiscoveredWork): Promise<void> {
  const tx = (await openMultisiteDatabase()).transaction(['movieStates', 'sourceWorks'], 'readwrite');
  try {
    const group = await readGroup(tx, request.key);
    const expected = new Map(request.expectedMembers.map(member => [member.key, member]));
    if (expected.size !== request.expectedMembers.length || expected.size !== group.members.length || group.members.some(member => {
      const old = expected.get(member.key);
      return !old || old.bindingRevision !== member.bindingRevision || old.stateRevision !== member.stateRevision;
    })) throw new SourceSubscriptionError('作品来源或状态已变化，请刷新后重新选择');
    // 版本溢出等业务错误也先对所有目标检查，不能写到半途才发现。
    const next = group.works.map(mutate);
    if (next.some((work, i) => work.key !== group.works[i].key)) throw new Error('发现身份不匹配');
    for (const work of next) await tx.objectStore('sourceWorks').put(work);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已自动中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}
