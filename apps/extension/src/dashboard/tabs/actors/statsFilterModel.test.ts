import { describe, expect, it } from 'vitest';
import { resolveActorStatsCardFilter } from './statsFilterModel';

describe('actors stats filter model', () => {
  it('resets filters to the default list for the all card', () => {
    expect(resolveActorStatsCardFilter('all')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: false,
    });
  });

  // 站点卡的值就是站点名，点哪张就精确筛哪一站，不受默认类别/黑名单条件影响
  it('maps a site card to exactly that site across the whole library', () => {
    expect(resolveActorStatsCardFilter('javdb')?.site).toBe('javdb');
    expect(resolveActorStatsCardFilter('stripchat')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: 'stripchat',
      recentlyAddedOnly: false,
    });
  });

  it('maps gender, category and blacklist cards to the same whole-library slice as their counts', () => {
    expect(resolveActorStatsCardFilter('female')).toEqual({
      query: '',
      genderFilter: 'female',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: false,
    });
    expect(resolveActorStatsCardFilter('uncensored')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: 'uncensored',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: false,
    });
    expect(resolveActorStatsCardFilter('blacklisted')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'only',
      site: '',
      recentlyAddedOnly: false,
    });
  });

  it('filters recently added actors to the last seven days instead of only sorting', () => {
    expect(resolveActorStatsCardFilter('recentlyAdded')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'all',
      site: '',
      recentlyAddedOnly: true,
      sortBy: 'updatedAt',
      order: 'desc',
    });
  });

  it('returns null for empty or non-site card values', () => {
    expect(resolveActorStatsCardFilter(null)).toBeNull();
    expect(resolveActorStatsCardFilter('')).toBeNull();
    expect(resolveActorStatsCardFilter('unknown_future_card')).not.toBeNull();
    // 本地创建不是一个站点，不当站点卡处理
    expect(resolveActorStatsCardFilter('local')).toBeNull();
  });
});
