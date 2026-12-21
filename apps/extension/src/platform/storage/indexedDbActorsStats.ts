/**
 * @file indexedDbActorsStats.ts
 * @description IndexedDB 演员统计查询
 * @module platform/storage
 */
import { initDB } from './indexedDbConnection';

import { countActorsBySourceSite } from '../../shared/records/actorSource';
import { isActorTimestampRecent } from '../../shared/records/actorRecency';

export interface ActorsStats {
  total: number;
  /** 按来源站点分的记录数：键是站点名（'javdb'、'stripchat'…），各站点相加等于 `total` */
  bySite: Record<string, number>;
  byGender: Record<string, number>;
  byCategory: Record<string, number>;
  blacklisted: number;
  recentlyAdded: number;
  recentlyUpdated: number;
}

export async function actorsStats(): Promise<ActorsStats> {
  const db = await initDB();
  const tx = db.transaction('actors');
  const store = tx.store;
  const now = Date.now();
  // 概览和列表读同一批未删除记录，直接按字段归类；不再混用可能包含已删除记录的总数/索引计数。
  const allActors = await store.getAll();
  const actors = allActors.filter(actor => !actor?.deletedAt);
  const byGender: Record<string, number> = { female: 0, male: 0, unknown: 0 };
  const byCategory: Record<string, number> = { censored: 0, uncensored: 0, western: 0, unknown: 0 };
  let recentlyAdded = 0;
  let recentlyUpdated = 0;

  for (const actor of actors) {
    const gender = actor?.gender === 'female' || actor?.gender === 'male' ? actor.gender : 'unknown';
    byGender[gender] += 1;
    const category = actor?.category;
    const categoryKey = category === 'censored' || category === 'uncensored' || category === 'western'
      ? category
      : 'unknown';
    byCategory[categoryKey] += 1;
    if (isActorTimestampRecent(actor?.createdAt, now)) recentlyAdded += 1;
    if (isActorTimestampRecent(actor?.updatedAt, now)) recentlyUpdated += 1;
  }

  return {
    total: actors.length,
    bySite: countActorsBySourceSite(actors as Array<{ source?: string }>),
    byGender,
    byCategory,
    blacklisted: actors.filter((actor: any) => actor?.blacklisted === true).length,
    recentlyAdded,
    recentlyUpdated,
  };
}
