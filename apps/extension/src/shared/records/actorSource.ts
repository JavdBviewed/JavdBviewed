/**
 * @file actorSource.ts
 * @description 演员记录的来源站点：筛选、统计、隔离判断都以站点名为值，不再有"平台主播"这类类别
 * @module shared/records
 *
 * 站点名就是站点注册表里的那一个标识（`javdb`、`javbus`、`missav`、以后新增的站点…）。
 * 加一个站点只需在注册表里登记，演员库的筛选项与统计会自己多一项，不需要在这里加分支。
 *
 * 放在 shared 是因为 IndexedDB 查询层也要按来源筛演员，而它不能反向依赖 features。
 */
import type { ActorRecord, ActorSource } from '../../types';

/** JavDB 站点标识；存量记录没有 source 字段，读取时一律按它处理（不迁移、不回填）。 */
export const JAVDB_ACTOR_SOURCE: ActorSource = 'javdb';
/** 扩展内手动创建的演员：资料流程归 JavDB 这一档，不单列成一个筛选项。 */
export const LOCAL_ACTOR_SOURCE: ActorSource = 'local';

/**
 * 读演员记录的来源站点。缺省（存量数据）= 'javdb'。
 * 所有"这条记录来自哪个站点"的判断都走这里，避免各处写 `actor.source === undefined`。
 */
export function resolveActorSource(actor: Pick<ActorRecord, 'source'> | null | undefined): ActorSource {
  const source = actor?.source;
  return typeof source === 'string' && source.trim() ? source.trim() : JAVDB_ACTOR_SOURCE;
}

/**
 * 这条记录算不算某个站点的记录。
 * - 传入缺省 = 不过滤（老调用方行为逐字不变）
 * - 传 `'javdb'` 时把 `'local'`（扩展内手动创建）也算进来，保证默认视图与今天一致
 */
export function matchesActorSourceSite(
  actor: Pick<ActorRecord, 'source'>,
  siteId: string | undefined,
): boolean {
  if (!siteId) return true;
  const source = resolveActorSource(actor);
  if (siteId === JAVDB_ACTOR_SOURCE) return source === JAVDB_ACTOR_SOURCE || source === LOCAL_ACTOR_SOURCE;
  return source === siteId;
}

/** 这条记录是否归 JavDB 这一档资料流程管（JavDB 演员与本地手工创建的演员）。 */
export function isJavdbSourcedActor(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  return matchesActorSourceSite({ source: actor?.source }, JAVDB_ACTOR_SOURCE);
}

/**
 * 汇总一批记录里实际出现过的来源站点：JavDB 恒在第一位（默认视图），其余按站点名排序。
 * 新站点只要往库里写记录就会自动多一项，不靠这里写死列表。
 */
export function collectActorSourceSites(actors: Iterable<Pick<ActorRecord, 'source'>>): string[] {
  const sites = new Set<string>([JAVDB_ACTOR_SOURCE]);
  for (const actor of actors) {
    const source = resolveActorSource(actor);
    // 'local' 归 JavDB 那一档，不额外造一个选项
    if (source === JAVDB_ACTOR_SOURCE || source === LOCAL_ACTOR_SOURCE) continue;
    sites.add(source);
  }
  const rest = Array.from(sites).filter(site => site !== JAVDB_ACTOR_SOURCE).sort();
  return [JAVDB_ACTOR_SOURCE, ...rest];
}

/** 按来源站点分组计数，供概览按站点分显示。 */
export function countActorsBySourceSite(actors: Iterable<Pick<ActorRecord, 'source'>>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const actor of actors) {
    const source = resolveActorSource(actor);
    const bucket = source === LOCAL_ACTOR_SOURCE ? JAVDB_ACTOR_SOURCE : source;
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return counts;
}
