/**
 * @file actorIdentity.ts
 * @description 演员平台身份与来源站口的读写口径：身份查找、历史名合并、按站点的数据种类判断
 * @module features/actors
 */
import type { ActorIdentity, ActorRecord, ActorSource } from '../../types';
// 只取站点种类这张表（纯数据 + 纯函数）：不引 siteSupport 的装配入口，避免把适配器拖进演员这条链
import { siteHasDataKind } from '../siteSupport/domain/dataKinds';
import {
  JAVDB_ACTOR_SOURCE,
  LOCAL_ACTOR_SOURCE,
  isJavdbSourcedActor,
  resolveActorSource,
} from '../../shared/records/actorSource';
import { siteDisplayName } from '../../shared/records/siteDisplayName';

// 来源站点的读取口径放在 shared（IndexedDB 查询层也要用），这里原样转出去，
// 让 features/actors 的调用方不必跨层引用。
export { JAVDB_ACTOR_SOURCE, LOCAL_ACTOR_SOURCE, isJavdbSourcedActor, resolveActorSource };

/** 只有演员这条链才有的来源（它不是一个站点，所以不进站点显示名那张出口表）。 */
const ACTOR_ONLY_SOURCE_LABELS: Readonly<Record<string, string>> = {
  local: '本地添加',
};

/**
 * 来源的显示名（大白话，供提示语和界面用）。
 * 站点名一律走 shared 那个唯一出口：以前这里另抄了一份，只登了 JavDB 与 StripChat，
 * 于是 MissAV 的演员在界面上露出原始英文键——两处各抄一份就是这么漏的。
 */
export function actorSourceLabel(source: ActorSource | undefined): string {
  const resolved = resolveActorSource({ source });
  return ACTOR_ONLY_SOURCE_LABELS[resolved] ?? siteDisplayName(resolved);
}

/** 这条记录的来源站点是否携带某类数据（本地创建的按 JavDB 站点算）。 */
function actorSiteHasKind(actor: Pick<ActorRecord, 'source'> | null | undefined, kind: 'video' | 'newWork' | 'enhancedData'): boolean {
  const source = resolveActorSource(actor);
  return siteHasDataKind(source === LOCAL_ACTOR_SOURCE ? JAVDB_ACTOR_SOURCE : source, kind);
}

/** 取该演员在某个平台上的身份；没有则 undefined。 */
export function findActorIdentity(actor: Pick<ActorRecord, 'identities'>, siteId: string): ActorIdentity | undefined {
  return (actor.identities ?? []).find(identity => identity?.siteId === siteId);
}

/** 身份列表按平台建索引，重复平台以列表里第一条为准。 */
export function indexIdentitiesBySite(identities: readonly ActorIdentity[] | undefined): Map<string, ActorIdentity> {
  const bySite = new Map<string, ActorIdentity>();
  for (const identity of identities ?? []) {
    if (!identity?.siteId) continue;
    if (!bySite.has(identity.siteId)) bySite.set(identity.siteId, identity);
  }
  return bySite;
}

/**
 * 能不能给这条记录建"新作品"订阅。
 *
 * 依据是来源站点有没有新作品这类数据，不再问"它是不是主播"：订阅上行后云端会拿演员编号
 * 去拼 JavDB 演员页反复抓，来源站点没有新作品就别进这个集合。
 */
export function canSubscribeNewWorks(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  return actorSiteHasKind(actor, 'newWork');
}

/**
 * 要不要为这条记录请求增强信息、写作品链接与作品数。
 * 同样是按来源站点的数据种类判断：没声明这类数据的站点一个字段都不写。
 */
export function canRequestActorEnhancement(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  return actorSiteHasKind(actor, 'enhancedData');
}

/** 这条记录的来源站点有没有影片（决定作品区、读态对齐这些要不要出现）。 */
export function actorSiteHasVideos(actor: Pick<ActorRecord, 'source'> | null | undefined): boolean {
  return actorSiteHasKind(actor, 'video');
}

/**
 * 合并两个历史用户名列表：取并集、去重、保持先来后到的顺序（历史名按确认时间正序）。
 * 空名与重复名丢掉。这是"不丢历史名"的唯一实现处——同步、备份合并、改名跟随都走它。
 */
export function unionFormerNames(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const name of [...(first ?? []), ...(second ?? [])]) {
    const value = typeof name === 'string' ? name.trim() : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    merged.push(value);
  }
  return merged;
}

/**
 * 合并同一平台的两个身份（本机与另一台设备各有一份）：
 * - 当前名取"确认时间更新"的那一份；时间相同保留本机，不随机翻面
 * - 历史名取并集去重，并把另一份的当前名一并当作历史名收进来（它确实被这个人用过）
 * - 平台编号任一份有就留下
 */
export function mergeIdentityPair(local: ActorIdentity, cloud: ActorIdentity): ActorIdentity {
  const localNewer = local.confirmedAt >= cloud.confirmedAt;
  const kept = localNewer ? local : cloud;
  const other = localNewer ? cloud : local;
  const former = unionFormerNames(kept.former, other.former);
  const merged = other.current && other.current !== kept.current
    ? unionFormerNames(former, [other.current])
    : former;
  const stableId = kept.platformStableId ?? other.platformStableId;
  return {
    siteId: kept.siteId,
    current: kept.current,
    former: merged,
    currentUrl: kept.currentUrl || other.currentUrl,
    confirmedAt: Math.max(kept.confirmedAt || 0, other.confirmedAt || 0),
    ...(stableId ? { platformStableId: stableId } : {}),
  };
}

/**
 * 合并两份身份列表：按平台配对合并，只在一侧出现的平台原样保留。
 * 输入为空时返回 undefined（不给老记录凭空加字段）。
 */
export function mergeActorIdentities(
  localIdentities: readonly ActorIdentity[] | undefined,
  cloudIdentities: readonly ActorIdentity[] | undefined,
): ActorIdentity[] | undefined {
  if (!localIdentities?.length && !cloudIdentities?.length) return undefined;
  const localBySite = indexIdentitiesBySite(localIdentities);
  const cloudBySite = indexIdentitiesBySite(cloudIdentities);
  const merged: ActorIdentity[] = [];
  for (const identity of [...(localIdentities ?? []), ...(cloudIdentities ?? [])]) {
    const siteId = identity?.siteId;
    if (!siteId) continue;
    if (merged.some(item => item.siteId === siteId)) continue;
    const local = localBySite.get(siteId);
    const cloud = cloudBySite.get(siteId);
    if (local && cloud) {
      merged.push(mergeIdentityPair(local, cloud));
      continue;
    }
    const single = local ?? cloud;
    if (single) merged.push({ ...single, former: unionFormerNames(single.former, []) });
  }
  return merged;
}
