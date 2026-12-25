/**
 * @file siteMovieStore.ts
 * @description 独立的多站点本地记录，不升级旧javdb_v1、不按站点增表
 * @module platform/storage
 */
import { openMultisiteDatabase as open } from './multisiteDatabase';
export { closeMultisiteDatabase as closeSiteMovieStore } from './multisiteDatabase';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import { installSiteDataReplayFlush, noteSiteMovieStateChange } from '../../features/siteData/siteDataWriteHook';
/* 3b 实体通道钩子：静态 import（MV3 SW 禁运行时 import()，见 chrome-extension-patterns 规约）；
 * enqueueLocalChange 不反向依赖本模块，无循环。 */
import { scheduleEnqueue, enqueueSiteMovieChange, enqueueSiteMovieDeletion } from '../../features/cloudSync/enqueueLocalChange';
/* 冷窗口丢弃的补做装配：钩子要读本机当前真值，但 siteDataRuntime 不能反向 import 钩子（成环），
 * 故由本库在自己初始化时把读函数交给钩子登记的槽位。 */
installSiteDataReplayFlush(readSiteMovie);

export async function readSiteMovie(ref: SiteMovieRef): Promise<SiteMovieRecord | undefined> {
  return (await open()).get('movieStates', siteMovieKey(ref));
}
export async function readSiteMovies(refs: SiteMovieRef[]): Promise<(SiteMovieRecord | undefined)[]> {
  const tx = (await open()).transaction('movieStates', 'readonly');
  const records = await Promise.all(refs.map(ref => tx.store.get(siteMovieKey(ref))));
  await tx.done;
  return records;
}
/** mutate必须同步：读取、版本检查和写入在同一IDB事务里完成。 */
export interface SiteMovieWriteOptions {
  /** 下行回声抑制：远端应用写回时跳过实体入队（旧库 viewedBulkPut 同姿势） */
  skipCloudEnqueue?: boolean;
  /** 同一回声场景：跳过站点数据写钩子。服务端刚发下来的状态不是本机用户改动，
   *  否则会被当成待上云变更（冷窗口下还会登记一条根本不需要补做的名单）。 */
  skipSiteDataHook?: boolean;
}
export async function updateSiteMovie(ref: SiteMovieRef, mutate: (previous: SiteMovieRecord | undefined) => SiteMovieRecord, options: SiteMovieWriteOptions = {}): Promise<SiteMovieRecord> {
  const tx = (await open()).transaction('movieStates', 'readwrite');
  try {
    const previous: SiteMovieRecord | undefined = await tx.store.get(siteMovieKey(ref));
    const next = mutate(previous);
    if (next.key !== siteMovieKey(ref)) throw new Error('影片身份不匹配');
    await tx.store.put(next); await tx.done;
    /* P7b 写钩子：本地写成功后入队 site-data（fire-and-forget，异常不影响返回值语义）。
     * 下行回声（skipSiteDataHook）必须跳过：真机 2026-11-27 一轮同步里出现第二条 no-context 计数，
     * 根因就是拉回来的行又走了一遍本钩子。 */
    if (options.skipSiteDataHook !== true) void noteSiteMovieStateChange({ ref, previous, next }).catch(() => {});
    /* 3b 实体通道钩子：同位挂 site_movie pending（legacy 行由工厂过滤为 null，不入队）。 */
    if (options.skipCloudEnqueue !== true) scheduleEnqueue(() => enqueueSiteMovieChange(next));
    return next;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
/** 物理删行（新库无行内墓碑）：删除成功后上行墓碑实体；下行回声用 skipCloudEnqueue 抑制。 */
export async function deleteSiteMovieRow(ref: SiteMovieRef, options: SiteMovieWriteOptions = {}): Promise<boolean> {
  const tx = (await open()).transaction('movieStates', 'readwrite');
  try {
    const existed: SiteMovieRecord | undefined = await tx.store.get(siteMovieKey(ref));
    if (existed === undefined) { await tx.done; return false; }
    await tx.store.delete(siteMovieKey(ref)); await tx.done;
    // 独立 site-data 镜像同步撤销观看状态；下行回写（skipSiteDataHook）不重复通知。
    if (options.skipSiteDataHook !== true) void noteSiteMovieStateChange({ ref, previous: existed, next: undefined }).catch(() => {});
    if (options.skipCloudEnqueue !== true) scheduleEnqueue(() => enqueueSiteMovieDeletion(ref));
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}

/** 收藏查询的有界原始行片；不依赖来源资料head是否采集成功。 */
export async function scanSiteMovieRecords(after?: string): Promise<{ records: SiteMovieRecord[]; hasMore: boolean }> {
  const tx = (await open()).transaction('movieStates', 'readonly');
  try {
    const records: SiteMovieRecord[] = [];
    let cursor = await tx.store.openCursor(after ? IDBKeyRange.lowerBound(after, true) : undefined);
    while (cursor && records.length < 500) { records.push(cursor.value); cursor = await cursor.continue(); }
    await tx.done; return { records, hasMore: !!cursor };
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
