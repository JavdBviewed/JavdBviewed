/** 本地订阅及发现事务；网络请求和业务决策由调用方处理。 */
import { openMultisiteDatabase } from './multisiteDatabase';
import { actorKey, type ActorRef, type SourceSubscription, type SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import type { SourceMovieInput } from '../../shared/protocols/sourceMovie';

export async function readSourceSubscription(ref: ActorRef): Promise<SourceSubscription | undefined> {
  return (await openMultisiteDatabase()).get('sourceSubscriptions', actorKey(ref));
}
export async function updateSourceSubscription(ref: ActorRef, mutate: (previous: SourceSubscription | undefined) => SourceSubscription): Promise<SourceSubscription> {
  const tx = (await openMultisiteDatabase()).transaction('sourceSubscriptions', 'readwrite');
  try {
    const next = mutate(await tx.store.get(actorKey(ref)));
    if (next.key !== actorKey(ref)) throw new Error('订阅身份不匹配');
    await tx.store.put(next);
    await tx.done;
    return next;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}
export async function commitSourceDiscoveryPage(ref: ActorRef, movies: SourceMovieInput[], mutate: (subscription: SourceSubscription, previous: (SourceDiscoveredWork | undefined)[]) => { subscription: SourceSubscription; works: SourceDiscoveredWork[] }): Promise<SourceSubscription> {
  const tx = (await openMultisiteDatabase()).transaction(['sourceSubscriptions', 'sourceWorks'], 'readwrite');
  try {
    const sub = await tx.objectStore('sourceSubscriptions').get(actorKey(ref));
    if (!sub) throw new Error('订阅已取消或不存在');
    const previous = await Promise.all(movies.map(movie => tx.objectStore('sourceWorks').get(siteMovieKey(movie.ref))));
    const result = mutate(sub, previous);
    if (result.subscription.key !== actorKey(ref) || result.works.length !== movies.length || result.works.some((work, i) => work.key !== siteMovieKey(movies[i].ref))) throw new Error('发现身份不匹配');
    await tx.objectStore('sourceSubscriptions').put(result.subscription);
    for (const work of result.works) await tx.objectStore('sourceWorks').put(work);
    await tx.done;
    return result.subscription;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}
export async function updateSourceDiscovery(key: string, mutate: (previous: SourceDiscoveredWork) => SourceDiscoveredWork): Promise<void> {
  const tx = (await openMultisiteDatabase()).transaction('sourceWorks', 'readwrite');
  try {
    const old = await tx.store.get(key);
    if (!old) throw new Error('发现记录不存在');
    const next = mutate(old);
    if (next.key !== key) throw new Error('发现身份不匹配');
    await tx.store.put(next);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}
export async function listSourceSubscriptions(after?: string): Promise<{ subscriptions: SourceSubscription[]; next?: string }> {
  const tx = (await openMultisiteDatabase()).transaction('sourceSubscriptions', 'readonly');
  const subscriptions: SourceSubscription[] = [];
  let cursor = await tx.store.openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
  let last: string | undefined;
  let scanned = 0;
  while (cursor && subscriptions.length < 25 && scanned++ < 500) {
    last = cursor.key;
    if (cursor.value.removedAt === undefined) subscriptions.push(cursor.value);
    cursor = await cursor.continue();
  }
  await tx.done;
  return { subscriptions, ...(cursor && last ? { next: last } : {}) };
}
export async function listSourceDiscoveries(filter: 'all' | 'unread' | 'hidden', after?: string): Promise<{ works: SourceDiscoveredWork[]; next?: string }> {
  const tx = (await openMultisiteDatabase()).transaction('sourceWorks', 'readonly');
  const works: SourceDiscoveredWork[] = [];
  let cursor = await tx.store.openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
  let last: string | undefined;
  let scanned = 0;
  while (cursor && works.length < 25 && scanned++ < 500) {
    last = cursor.key;
    const work = cursor.value;
    if (filter === 'hidden' ? work.isHidden : !work.isHidden && (filter === 'all' || !work.isRead)) works.push(work);
    cursor = await cursor.continue();
  }
  await tx.done;
  return { works, ...(cursor && last ? { next: last } : {}) };
}
