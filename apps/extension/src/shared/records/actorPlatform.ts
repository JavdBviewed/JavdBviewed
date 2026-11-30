/**
 * @file actorPlatform.ts
 * @description 演员记录来源与平台的纯判定：存储层、业务层、界面共用一份口径
 * @module shared/records
 *
 * 放在 shared 是因为 IndexedDB 查询层也要按平台筛演员，而它不能反向依赖 features。
 */
import type { ActorRecord, ActorSource } from '../../types';

/** JavDB 演员来源值；存量记录没有 source 字段，读取时一律按这个值处理。 */
export const JAVDB_ACTOR_SOURCE: ActorSource = 'javdb';
/** 扩展内手动创建的演员。 */
export const LOCAL_ACTOR_SOURCE: ActorSource = 'local';

/**
 * 读演员记录的来源。缺省（存量数据）= 'javdb'，不做回填。
 * 所有"这条记录归谁管"的判断都走这里，避免各处写 `actor.source === undefined`。
 */
export function resolveActorSource(actor: Pick<ActorRecord, 'source'> | null | undefined): ActorSource {
  const source = actor?.source;
  return typeof source === 'string' && source.trim() ? source.trim() : JAVDB_ACTOR_SOURCE;
}

/** 这条记录是否归 JavDB 那套影片流程管（JavDB 演员与本地手工创建的演员都算）。 */
export function isJavdbFamilyActor(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  const source = resolveActorSource(actor);
  return source === JAVDB_ACTOR_SOURCE || source === LOCAL_ACTOR_SOURCE;
}

/** 这条记录是否是直播平台主播（来源是某个站点标识，既不是 javdb 也不是 local）。 */
export function isStreamerActor(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  return !isJavdbFamilyActor(actor);
}

/** 演员库的两个视图：JavDB 那套演员 / 直播平台主播。 */
export type ActorPlatform = 'javdb' | 'streamer';

/** 这条记录属于哪个视图。 */
export function actorPlatformOf(actor: Pick<ActorRecord, 'source'>): ActorPlatform {
  return isStreamerActor(actor) ? 'streamer' : 'javdb';
}

/**
 * 记录是否属于给定视图。筛选项缺省（老调用方不传）= 不过滤，行为与之前逐字一致。
 */
export function matchesActorPlatform(
  actor: Pick<ActorRecord, 'source'>,
  platform: ActorPlatform | undefined,
): boolean {
  if (!platform) return true;
  return actorPlatformOf(actor) === platform;
}
