/**
 * @file actorSiteFilterModel.ts
 * @description 演员库的类别筛选：只有 JP-AV 与 AV-LIVE 两档，站点归哪一档由登记表说了算
 * @module dashboard/tabs/actors
 *
 * 用户口径：不用一个个站点去筛，直接分两个类别。站点 → 类别的登记表在
 * `features/actors/actorSiteGroup.ts`（唯一来源），这里只负责把两档摆成界面控件与判断命中。
 */
import type { ActorRecord } from '../../../types';
import { actorSourceLabel } from '../../../features/actors';
import {
  ACTOR_SITE_GROUPS,
  DEFAULT_ACTOR_SITE_GROUP,
  actorSiteGroupLabel,
  actorSiteGroupOf,
  isActorSiteGroupId,
  matchesActorSourceFilter,
  type ActorSiteGroup,
} from '../../../features/actors';

/** 筛选值就是类别：'jp-av' 或 'av-live'。 */
export type ActorSiteFilter = ActorSiteGroup;

/** 默认视图：JP-AV，打开演员库看到的东西与改动前一致（以前默认看 JavDB 演员）。 */
export const DEFAULT_ACTOR_SITE_FILTER: ActorSiteFilter = DEFAULT_ACTOR_SITE_GROUP;

export interface ActorSiteFilterOption {
  value: ActorSiteFilter;
  /** 按钮上的字：JP-AV / AV-LIVE */
  label: string;
  /** 悬停说明，说清这一档看的是什么 */
  title: string;
}

/** 筛选项恒为两项，加站点不会多出一项（站点只决定它自己落进哪一档）。 */
export function buildActorSiteFilterOptions(): ActorSiteFilterOption[] {
  return ACTOR_SITE_GROUPS.map(group => ({
    value: group,
    label: actorSiteGroupLabel(group),
    title: `只看 ${actorSiteGroupLabel(group)} 的演员`,
  }));
}

/**
 * 两段式切换的按钮组。观感与操作区的按钮一致（同一个 `.batch-btn` 底座），
 * 选中那一档由 `:class` 与 `aria-pressed` 同时标出来。
 */
export function buildActorSiteGroupSwitchHtml(selected: ActorSiteFilter | null = DEFAULT_ACTOR_SITE_FILTER): string {
  return buildActorSiteFilterOptions().map(option => {
    const active = option.value === selected;
    return `<button type="button" class="batch-btn actor-site-group-btn${active ? ' actor-site-group-btn-active' : ''}" data-site-group="${option.value}" aria-pressed="${active ? 'true' : 'false'}" title="${option.title}">${option.label}</button>`;
  }).join('');
}

/**
 * 把外面传进来的值收敛成合法类别。
 * 空值或认不出的值回落到默认类别，用于普通筛选入口。
 */
export function normalizeActorSiteFilter(value: string | null | undefined): ActorSiteFilter {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return DEFAULT_ACTOR_SITE_FILTER;
  if (isActorSiteGroupId(raw)) return raw;
  return actorSiteGroupOf(raw);
}

/**
 * 当前筛选值在类别按钮上对应哪一档。
 * 空值表示正在看全部站点，两个类别按钮都不高亮。
 */
export function resolveActorSiteGroupFilter(value: string | null | undefined): ActorSiteFilter | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  if (isActorSiteGroupId(raw)) return raw;
  return actorSiteGroupOf(raw);
}

/** 这条记录算不算当前类别的记录。 */
export function matchesActorSiteFilter(
  actor: Pick<ActorRecord, 'source'>,
  filter: ActorSiteFilter,
): boolean {
  return matchesActorSourceFilter(actor, filter);
}

/** 类别的显示名。 */
export function actorSiteFilterLabel(filter: ActorSiteFilter): string {
  return actorSiteGroupLabel(filter);
}

/** 某条记录的来源站点显示名（卡片与提示语用，仍按站点说，不按类别说）。 */
export function actorSourceLabelOf(actor: Pick<ActorRecord, 'source'>): string {
  return actorSourceLabel(actor.source);
}

/**
 * 当前类别下列表为空的说明文案。
 * 默认类别（JP-AV）沿用原有说法；AV-LIVE 说"还没有添加 AV-LIVE 的演员"，不写成出错。
 */
export function buildActorSiteEmptyHint(filter: ActorSiteFilter, hasQuery: boolean): string {
  const isDefault = filter === DEFAULT_ACTOR_SITE_FILTER;
  if (hasQuery) return isDefault ? '未找到匹配的演员' : `没有匹配 ${actorSiteFilterLabel(filter)} 的演员`;
  return isDefault ? '暂无演员数据' : `还没有添加 ${actorSiteFilterLabel(filter)} 的演员`;
}
