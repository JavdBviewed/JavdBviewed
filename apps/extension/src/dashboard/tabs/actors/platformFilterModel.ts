/**
 * @file platformFilterModel.ts
 * @description 演员库的平台筛选：默认只看原有演员，直播平台主播要切过去才看得到
 * @module dashboard/tabs/actors
 */
import type { ActorRecord } from '../../../types';
import { actorSourceLabel, isStreamerActor } from '../../../features/actors';

/** 演员库的两个视图：JavDB 那套演员 / 直播平台主播。 */
export type ActorPlatformFilter = 'javdb' | 'streamer';

/** 默认视图：不混进主播，演员库打开时看到的东西和以前一样。 */
export const DEFAULT_ACTOR_PLATFORM_FILTER: ActorPlatformFilter = 'javdb';

/** 筛选控件的选项（大白话，值与 `actorsQuery` 的 platform 参数一致）。 */
export const ACTOR_PLATFORM_FILTER_OPTIONS: ReadonlyArray<{ value: ActorPlatformFilter; label: string }> = [
  { value: 'javdb', label: 'JavDB 演员' },
  { value: 'streamer', label: '直播平台主播' },
];

/** 把下拉框的原始值收敛成合法筛选项；空值或未知值回落默认视图。 */
export function normalizeActorPlatformFilter(value: string | null | undefined): ActorPlatformFilter {
  return value === 'streamer' ? 'streamer' : DEFAULT_ACTOR_PLATFORM_FILTER;
}

/** 这条记录属于哪个视图。 */
export function actorPlatformOf(actor: Pick<ActorRecord, 'source'>): ActorPlatformFilter {
  return isStreamerActor(actor) ? 'streamer' : 'javdb';
}

/** 记录是否属于当前筛选项。 */
export function matchesActorPlatformFilter(
  actor: Pick<ActorRecord, 'source'>,
  filter: ActorPlatformFilter,
): boolean {
  return actorPlatformOf(actor) === filter;
}

/** 筛选项的显示名。 */
export function actorPlatformLabel(filter: ActorPlatformFilter): string {
  return ACTOR_PLATFORM_FILTER_OPTIONS.find(option => option.value === filter)?.label ?? filter;
}

/** 某条记录的来源显示名（列表角标、详情标题用）。 */
export function actorSourceLabelOf(actor: Pick<ActorRecord, 'source'>): string {
  return actorSourceLabel(actor.source);
}

/** 当前视图下，列表为空时的说明文案。 */
export function buildActorPlatformEmptyHint(filter: ActorPlatformFilter, hasQuery: boolean): string {
  if (filter === 'streamer') {
    return hasQuery ? '没有匹配的主播' : '还没有添加直播平台主播';
  }
  return hasQuery ? '未找到匹配的演员' : '暂无演员数据';
}
