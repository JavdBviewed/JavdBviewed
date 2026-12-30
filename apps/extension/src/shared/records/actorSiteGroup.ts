/**
 * @file actorSiteGroup.ts
 * @description 演员库的两大类别（JP-AV / AV-LIVE）：站点 → 类别的唯一登记表
 * @module shared/records
 *
 * 用户口径：演员库不按站点一个个筛，只分两个类别——JP-AV 与 AV-LIVE。
 *
 * 放在 shared 的原因与 `matchesActorSourceSite` 相同：IndexedDB 查询层也要按类别筛演员，
 * 而 shared 不能反向依赖 features。`features/actors/actorSiteGroup.ts` 原样转出这张表和判断，
 * 界面侧只认那一个入口，页面里不另抄站点名单。
 *
 * 加站点时只改下面这张表一行；`features/actors/actorSiteGroup.test.ts` 会盯住表与站点数据种类
 * （`features/siteSupport/domain/dataKinds`）是否还对得上，改漏了用例当场红。
 */
import type { ActorSource } from '../../types';
import { LOCAL_ACTOR_SOURCE, matchesActorSourceSite, resolveActorSource } from './actorSource';

/** 演员库的两个类别：有影片的站点与只有主播账号的站点各占一个。 */
export type ActorSiteGroup = 'jp-av' | 'av-live';

/**
 * 站点 → 类别的登记表（唯一来源）。
 *
 * JavDB / JavBus / MissAV / AVMOO / JAVLibrary 带影片，归 JP-AV；StripChat 只有主播账号，归 AV-LIVE。
 */
export const ACTOR_SITE_GROUP_REGISTRY: Readonly<Record<string, ActorSiteGroup>> = {
  javdb: 'jp-av',
  javbus: 'jp-av',
  missav: 'jp-av',
  avmoo: 'jp-av',
  javlibrary: 'jp-av',
  stripchat: 'av-live',
};

/** 两个类别在界面上的显示名（唯一来源：按钮、摘要、统计卡都用它）。 */
export const ACTOR_SITE_GROUP_LABELS: Readonly<Record<ActorSiteGroup, string>> = {
  'jp-av': 'JP-AV',
  'av-live': 'AV-LIVE',
};

/** 界面上按这个顺序摆两个类别（默认那个在前）。 */
export const ACTOR_SITE_GROUPS: readonly ActorSiteGroup[] = ['jp-av', 'av-live'];

/** 打开演员库先看到的类别：JP-AV，和改动前默认看 JavDB 演员一致。 */
export const DEFAULT_ACTOR_SITE_GROUP: ActorSiteGroup = 'jp-av';

/** 这个值是不是类别名（用来和应用里传进来的站点名区分）。 */
export function isActorSiteGroupId(value: string | null | undefined): value is ActorSiteGroup {
  return value === 'jp-av' || value === 'av-live';
}

/**
 * 一条记录的来源归哪一类。
 *
 * 登记表里没有的站点（含以后新加的直播平台）：按"这个站点有没有登记影片类数据"来判，
 * 依据是站点数据种类表对未登记站点回答空集（见 `features/siteSupport/domain/dataKinds`）——
 * 没有影片类数据就归 AV-LIVE，**不默认把它塞进 JP-AV**。真有影片的新站点接入时，
 * 它会在数据种类表里登记 `video`，那时同步在这张登记表里加一行，两边由用例钉住。
 *
 * `local`（扩展内手动创建的记录）与 JavDB 同一档，和 `matchesActorSourceSite` 的口径一致。
 */
export function actorSiteGroupOf(source: ActorSource | null | undefined): ActorSiteGroup {
  const resolved = resolveActorSource({ source: source ?? undefined });
  const registered = ACTOR_SITE_GROUP_REGISTRY[resolved === LOCAL_ACTOR_SOURCE ? 'javdb' : resolved];
  return registered ?? 'av-live';
}

/** 这条记录是不是某一类别的记录。 */
export function matchesActorSiteGroup(
  actor: { source?: ActorSource } | null | undefined,
  group: ActorSiteGroup,
): boolean {
  // 没有记录就谈不上命中哪一类
  if (!actor) return false;
  return actorSiteGroupOf(actor.source) === group;
}

/**
 * 按演员库的筛选值判断一条记录算不算命中：值可以是类别名，也可以是站点名。
 *
 * 类别按钮传 `jp-av` / `av-live`；统计概览的站点卡传具体站点名，只看该站记录。
 * 类别判断本身只有 `actorSiteGroupOf` 一处。
 */
export function matchesActorSourceFilter(
  actor: { source?: ActorSource } | null | undefined,
  filter: string | undefined,
): boolean {
  if (!filter) return true;
  if (!actor) return false;
  if (isActorSiteGroupId(filter)) return matchesActorSiteGroup(actor, filter);
  return matchesActorSourceSite(actor, filter);
}
