/**
 * @file sourceCloudDownlinkStore.ts
 * @description 云端 site-data 下行回写订阅/发现作品时的直存入口。
 * 这些写入来自服务端确认记录，不是本机用户改动：直接写 javdb_multisite_v1，
 * 不调用 siteDataWriteHook 的上行钩子（否则拉取写入会再次入队，形成回环）。
 */
import { openMultisiteDatabase } from './multisiteDatabase';
import { actorKey, type ActorRef, type SourceDiscoveredWork, type SourceSubscription } from '../../shared/protocols/sourceSubscription';

export async function readSourceSubscriptionDirect(ref: ActorRef): Promise<SourceSubscription | undefined> {
  const tx = (await openMultisiteDatabase()).transaction('sourceSubscriptions', 'readonly');
  try {
    const subscription = await tx.store.get(actorKey(ref));
    await tx.done;
    return subscription;
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}

/**
 * 直接写订阅；build 返回 undefined 表示保留本地不动。
 * 本函数不触发 site-data 上行钩子，供云端下行回写使用。
 */
export async function writeSourceSubscriptionDirect(
  key: string,
  build: (previous: SourceSubscription | undefined) => SourceSubscription | undefined,
): Promise<void> {
  const tx = (await openMultisiteDatabase()).transaction('sourceSubscriptions', 'readwrite');
  try {
    const previous = await tx.store.get(key);
    const next = build(previous);
    if (next !== undefined) {
      if (next.key !== key) throw new Error('订阅身份不匹配');
      await tx.store.put(next);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

/**
 * 直接写/删发现作品；build 返回 undefined 表示保留本地不动，返回 null 表示删除。
 * 本函数不触发 site-data 上行钩子，供云端下行回写使用。
 */
export async function writeSourceDiscoveryDirect(
  key: string,
  build: (previous: SourceDiscoveredWork | undefined) => SourceDiscoveredWork | null | undefined,
): Promise<void> {
  const tx = (await openMultisiteDatabase()).transaction('sourceWorks', 'readwrite');
  try {
    const previous = await tx.store.get(key);
    const next = build(previous);
    if (next === null) {
      if (previous !== undefined) await tx.store.delete(key);
    } else if (next !== undefined) {
      if (next.key !== key) throw new Error('发现身份不匹配');
      await tx.store.put(next);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {});
    throw error;
  }
}
