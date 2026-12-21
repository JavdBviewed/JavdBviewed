/**
 * @file statsFilterModel.ts
 * @description 演员库概览统计卡 → 列表筛选条件：数字是哪一批人，点下去就筛出同一批人
 * @module dashboard/tabs/actors
 */
import type { ActorBlacklistFilter, ActorSortOrder } from './queryModel';
import { LOCAL_ACTOR_SOURCE } from '../../../shared/records/actorSource';

export interface ActorStatsCardFilterState {
  query: string;
  genderFilter: string;
  categoryFilter: string;
  blacklistFilter: ActorBlacklistFilter;
  /** 站点名就只看该站；空字符串表示不限站点 */
  site: string;
  /** 「本周新增」卡只看最近 7 天创建的记录 */
  recentlyAddedOnly: boolean;
  sortBy?: 'updatedAt';
  order?: ActorSortOrder;
}

const PROPERTY_FILTERS = new Set(['female', 'male', 'censored', 'uncensored', 'blacklisted', 'recentlyAdded']);

/**
 * 把统计卡的 data-filter 值换成筛选条件。
 * 除原有的属性卡之外，任何值都按站点名处理（站点卡的数据来自站点登记表），
 * 这样加一个站点不用回来加分支。
 */
export function resolveActorStatsCardFilter(filterType: string | null): ActorStatsCardFilterState | null {
  if (!filterType) return null;
  const base = createBaseState();

  switch (filterType) {
    case 'all':
      return base;
    case 'female':
    case 'male':
      return { ...base, genderFilter: filterType };
    case 'censored':
    case 'uncensored':
      return { ...base, categoryFilter: filterType };
    case 'blacklisted':
      return { ...base, blacklistFilter: 'only' };
    case 'recentlyAdded':
      return { ...base, recentlyAddedOnly: true, sortBy: 'updatedAt', order: 'desc' };
    default:
      break;
  }

  // 站点卡：值就是站点名；本地创建不是站点，不当卡片处理
  if (PROPERTY_FILTERS.has(filterType) || filterType === LOCAL_ACTOR_SOURCE) return null;
  return { ...base, site: filterType };
}

function createBaseState(): ActorStatsCardFilterState {
  return {
    query: '',
    genderFilter: '',
    categoryFilter: '',
    // 概览数字统计的是全库；点卡片时不能被默认的“排除拉黑”或默认类别再砍一刀。
    blacklistFilter: 'all',
    site: '',
    recentlyAddedOnly: false,
  };
}
