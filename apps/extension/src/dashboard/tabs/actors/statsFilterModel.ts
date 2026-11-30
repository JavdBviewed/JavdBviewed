import type { ActorBlacklistFilter, ActorSortOrder } from './queryModel';
import type { ActorPlatform } from '../../../shared/records/actorPlatform';

export interface ActorStatsCardFilterState {
  query: string;
  genderFilter: string;
  categoryFilter: string;
  blacklistFilter: ActorBlacklistFilter;
  /** 平台视图：点统计卡时一起切，默认卡是 JavDB 演员 */
  platform: ActorPlatform;
  sortBy?: 'updatedAt';
  order?: ActorSortOrder;
}

export function resolveActorStatsCardFilter(filterType: string | null): ActorStatsCardFilterState | null {
  switch (filterType) {
    case 'javdb':
    case 'all':
      return createBaseState();
    case 'streamer':
      // 主播卡：只切平台视图，性别/分类那套对主播没意义
      return { ...createBaseState(), platform: 'streamer' };
    case 'female':
    case 'male':
      return {
        ...createBaseState(),
        genderFilter: filterType,
      };
    case 'censored':
    case 'uncensored':
      return {
        ...createBaseState(),
        categoryFilter: filterType,
      };
    case 'blacklisted':
      return {
        ...createBaseState(),
        blacklistFilter: 'only',
      };
    case 'recentlyAdded':
      return {
        ...createBaseState(),
        sortBy: 'updatedAt',
        order: 'desc',
      };
    default:
      return null;
  }
}

function createBaseState(): ActorStatsCardFilterState {
  return {
    query: '',
    genderFilter: '',
    categoryFilter: '',
    blacklistFilter: 'exclude',
    platform: 'javdb',
  };
}
