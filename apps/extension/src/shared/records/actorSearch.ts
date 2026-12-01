/**
 * @file actorSearch.ts
 * @description 演员文本搜索的唯一匹配口径：现有 ID 与曾用 ID 都要搜得到，搜索行为各入口一致
 * @module shared/records
 *
 * 放在 shared 是因为同一套匹配被后台查询、演员管理、内存回落、订阅筛选与选择器共用；
 * 任何一处自己写 `name + aliases` 就会出现「列表能搜到、下拉搜不到」这种两样结果。
 */
import type { ActorRecord } from '../../types';

/** 一次匹配的结果：是否命中，以及靠哪些名字命中。 */
export interface ActorQueryHit {
  /** 是否命中（查询为空时恒为真，表示不过滤） */
  matched: boolean;
  /** 命中展示名 */
  hitName: boolean;
  /** 命中搜索别名 */
  hitAlias: boolean;
  /** 命中某个平台身份的当前用户名 */
  hitCurrent: boolean;
  /** 命中的曾用 ID（历史用户名），按身份顺序去重后给出 */
  hitFormerNames: string[];
  /** 命中所在的站点标识（用于界面说明「在哪个平台用过这个名字」）；多处命中时按出现顺序 */
  hitSiteIds: string[];
}

const NO_HIT: ActorQueryHit = { matched: false, hitName: false, hitAlias: false, hitCurrent: false, hitFormerNames: [], hitSiteIds: [] };

/** 查询串归一：去首尾空格 + 转小写；空串表示不过滤。 */
export function normalizeActorQuery(query: string | undefined): string {
  return typeof query === 'string' ? query.trim().toLowerCase() : '';
}

function contains(haystack: string | undefined, needle: string): boolean {
  return typeof haystack === 'string' && haystack.toLowerCase().includes(needle);
}

/**
 * 演员记录是否匹配查询串，并说明是靠哪个名字命中的。
 *
 * 匹配集合：展示名、搜索别名、各平台身份的当前用户名与曾用 ID。
 * 口径与改动前一致：大小写不敏感的「包含」匹配，不做精确匹配、不做分词。
 * 没有 `identities` 的记录（含全部存量 JavDB 演员）行为与改前逐字相同。
 */
export function matchActorQuery(actor: ActorRecord | null | undefined, query: string): ActorQueryHit {
  const needle = normalizeActorQuery(query);
  if (!actor) return NO_HIT;
  if (!needle) return { ...NO_HIT, matched: true };

  const hitName = contains(actor.name, needle);
  const hitAlias = Array.isArray(actor.aliases) && actor.aliases.some(alias => contains(String(alias ?? ''), needle));
  let hitCurrent = false;
  const hitFormerNames: string[] = [];
  const hitSiteIds: string[] = [];

  for (const identity of actor.identities ?? []) {
    if (!identity) continue;
    if (contains(identity.current, needle)) {
      hitCurrent = true;
      if (identity.siteId && !hitSiteIds.includes(identity.siteId)) hitSiteIds.push(identity.siteId);
    }
    for (const former of identity.former ?? []) {
      if (!contains(String(former ?? ''), needle)) continue;
      if (!hitFormerNames.includes(former)) hitFormerNames.push(former);
      if (identity.siteId && !hitSiteIds.includes(identity.siteId)) hitSiteIds.push(identity.siteId);
    }
  }

  return {
    matched: hitName || hitAlias || hitCurrent || hitFormerNames.length > 0,
    hitName,
    hitAlias,
    hitCurrent,
    hitFormerNames,
    hitSiteIds,
  };
}

/** 这条记录是否匹配查询串（只要布尔结果时用）。 */
export function actorMatchesQuery(actor: ActorRecord | null | undefined, query: string): boolean {
  return matchActorQuery(actor, query).matched;
}

/**
 * 命中曾用 ID 时的界面提示文本：`曾用 ID：oldbie`。
 * 只列真正命中的那些旧名；没靠旧名命中时返回空串（界面不显示这一行）。
 */
export function buildActorFormerIdHint(hit: ActorQueryHit): string {
  if (hit.hitFormerNames.length === 0) return '';
  return `曾用 ID：${hit.hitFormerNames.join('、')}`;
}
