/**
 * @file actorSiteFilterModel.ts
 * @description 演员库按来源站点筛选：选项来自站点登记表，值就是站点名，不引入"平台主播"这种类别
 * @module dashboard/tabs/actors
 */
import type { ActorRecord } from '../../../types';
import { actorSourceLabel } from '../../../features/actors';
// 站点名单与数据种类是同一张表：这里只要名单，不引适配器
import { REGISTERED_SITE_IDS } from '../../../features/siteSupport/domain/dataKinds';
import { JAVDB_ACTOR_SOURCE, LOCAL_ACTOR_SOURCE, matchesActorSourceSite } from '../../../shared/records/actorSource';

/** 筛选项的值 = 站点名（'javdb'、'stripchat'…）。 */
export type ActorSiteFilter = string;

/** 默认视图：JavDB 演员，打开演员库看到的东西与改动前一致。 */
export const DEFAULT_ACTOR_SITE_FILTER: ActorSiteFilter = JAVDB_ACTOR_SOURCE;

/**
 * 生成筛选项：站点登记表里的站点在前，库里出现过但没登记的来源补在后面。
 * 加一个新站点只要在登记表里写一行，这里不用改。
 */
export function buildActorSiteFilterOptions(
  presentSources: Iterable<string> = [],
): Array<{ value: ActorSiteFilter; label: string }> {
  const sites: string[] = [];
  for (const siteId of REGISTERED_SITE_IDS) if (!sites.includes(siteId)) sites.push(siteId);
  for (const source of presentSources) {
    const value = typeof source === 'string' ? source.trim() : '';
    // 本地手动创建不算一个站点，不进筛选项
    if (!value || value === LOCAL_ACTOR_SOURCE || sites.includes(value)) continue;
    sites.push(value);
  }
  return sites.map(siteId => ({ value: siteId, label: actorSourceLabel(siteId) }));
}

/** 把下拉框的原始值收敛成合法筛选项；空值回落默认视图。 */
export function normalizeActorSiteFilter(value: string | null | undefined): ActorSiteFilter {
  const siteId = typeof value === 'string' ? value.trim() : '';
  return siteId || DEFAULT_ACTOR_SITE_FILTER;
}

/**
 * 生成下拉里要出现的 option 文本（`<option value="站点名">显示名</option>`）。
 * 单独抽出来是因为控件层要写 DOM，而口径本身必须是纯函数才能被测到。
 */
export function buildActorSiteFilterOptionHtml(
  presentSources: Iterable<string> = [],
  selected: string = DEFAULT_ACTOR_SITE_FILTER,
): string {
  return buildActorSiteFilterOptions(presentSources)
    .map(option => `<option value="${option.value}"${option.value === selected ? ' selected' : ''}>${option.label}</option>`)
    .join('');
}

/** 记录是否属于当前筛选项。 */
export function matchesActorSiteFilter(
  actor: Pick<ActorRecord, 'source'>,
  filter: ActorSiteFilter,
): boolean {
  return matchesActorSourceSite(actor, filter);
}

/** 筛选项的显示名（就是站点名的大白话写法）。 */
export function actorSiteFilterLabel(filter: ActorSiteFilter): string {
  return actorSourceLabel(filter);
}

/** 某条记录的来源站点显示名。 */
export function actorSourceLabelOf(actor: Pick<ActorRecord, 'source'>): string {
  return actorSourceLabel(actor.source);
}

/**
 * 当前视图下列表为空的说明文案。
 * 默认视图沿用原有说法；其它站点说"还没有加过这个站点的记录"，不写成出错。
 */
export function buildActorSiteEmptyHint(filter: ActorSiteFilter, hasQuery: boolean): string {
  const isDefault = filter === DEFAULT_ACTOR_SITE_FILTER;
  if (hasQuery) return isDefault ? '未找到匹配的演员' : `没有匹配${actorSiteFilterLabel(filter)}的演员`;
  return isDefault ? '暂无演员数据' : `还没有添加${actorSiteFilterLabel(filter)}的演员`;
}
