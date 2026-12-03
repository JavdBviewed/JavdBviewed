/**
 * @file actorSource.ts
 * @description 演员记录的来源站点：筛选、统计、隔离判断都以站点名为值，不再有"平台主播"这类类别
 * @module shared/records
 *
 * 站点名就是站点注册表里的那一个标识（`javdb`、`javbus`、`missav`、以后新增的站点…）。
 * 加一个站点只需在注册表里登记，演员库的筛选项与统计会自己多一项，不需要在这里加分支。
 *
 * 放在 shared 是因为 IndexedDB 查询层也要按来源筛演员，而它不能反向依赖 features。
 *
 * 「哪个站排前面、并列怎么排、没有计数时给哪一行」这条口径也定在这里（`orderActorSiteCounts`）：
 * 首页那排站名计数、演员库统计卡、来源站点名单三处都调它，界面侧不再各写一份排序。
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

/** 排序后的一个站点条目：站点名 + 那一站的记录数。 */
export interface ActorSiteCountEntry {
  site: string;
  count: number;
}

/**
 * 站点名之间的先后：逐字符比，不看系统语言。
 * 用 `localeCompare` 的话同一份数据在中文界面和英文界面的机器上可能排出不同顺序，
 * 站点标识都是小写字母（注册表里那几个），逐字符比与按字母比在真实数据上一致。
 */
function compareActorSiteIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 站点计数的唯一排序口径：JavDB 恒在第一位，其余站点按站点名排。
 *
 * - `local`（扩展内手动创建）不是一站，并到 JavDB 那一行，与 `matchesActorSourceSite`、
 *   `countActorsBySourceSite` 同一把尺子；界面侧因此不会再多出一张点不动的"local"卡。
 * - 计数里没有 JavDB 时**不凭空补一行**：库里只有别的站点，就不显示 JavDB 的数字。
 *   名单类调用方（`collectActorSourceSites`）自己要保住默认那一档，靠喂一行 0 的 JavDB 解决。
 * - 一条计数都没有时回落到一行 JavDB，数字取 `fallbackCount`：老口径的总数没按站点拆开，
 *   直接按 JavDB 显示，不能凭空变 0。
 *
 * 纯函数：不改入参、不读时间、不碰存储与网络。
 *
 * @param bySite 站点名 → 记录数（键的大小写与空白按 `resolveActorSource` 归一）
 * @param fallbackCount 没有任何计数时给 JavDB 那一行填的数字，默认 0
 */
export function orderActorSiteCounts(
  bySite: Readonly<Record<string, number>> | undefined,
  fallbackCount = 0,
): ActorSiteCountEntry[] {
  const merged = new Map<string, number>();
  for (const [rawSite, rawCount] of Object.entries(bySite ?? {})) {
    const resolved = resolveActorSource({ source: rawSite });
    const site = resolved === LOCAL_ACTOR_SOURCE ? JAVDB_ACTOR_SOURCE : resolved;
    const count = Number.isFinite(rawCount) ? rawCount : 0;
    merged.set(site, (merged.get(site) ?? 0) + count);
  }
  if (merged.size === 0) return [{ site: JAVDB_ACTOR_SOURCE, count: fallbackCount }];

  const rest = Array.from(merged.keys())
    .filter(site => site !== JAVDB_ACTOR_SOURCE)
    .sort(compareActorSiteIds)
    .map(site => ({ site, count: merged.get(site) ?? 0 }));
  const javdbCount = merged.get(JAVDB_ACTOR_SOURCE);
  return javdbCount === undefined ? rest : [{ site: JAVDB_ACTOR_SOURCE, count: javdbCount }, ...rest];
}

/**
 * 汇总一批记录里实际出现过的来源站点：JavDB 恒在第一位（默认视图），其余按站点名排序。
 * 新站点只要往库里写记录就会自动多一项，不靠这里写死列表。
 */
export function collectActorSourceSites(actors: Iterable<Pick<ActorRecord, 'source'>>): string[] {
  // 先按站点数一遍（`countActorsBySourceSite` 已把 local 折进 javdb），再垫一行计数为 0 的 JavDB：
  // 默认那一档必须始终在名单里，而排序本身只走 `orderActorSiteCounts` 这一处。
  const counts: Record<string, number> = { [JAVDB_ACTOR_SOURCE]: 0, ...countActorsBySourceSite(actors) };
  return orderActorSiteCounts(counts).map(entry => entry.site);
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
