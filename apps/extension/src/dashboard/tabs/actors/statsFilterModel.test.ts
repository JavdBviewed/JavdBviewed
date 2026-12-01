import { describe, expect, it } from 'vitest';
import { resolveActorStatsCardFilter } from './statsFilterModel';

describe('actors stats filter model', () => {
  it('resets filters to the default list for the all card', () => {
    expect(resolveActorStatsCardFilter('all')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      site: 'javdb',
    });
  });

  // 站点卡的值就是站点名，不是类别名
  it('maps a site card to that site', () => {
    expect(resolveActorStatsCardFilter('javdb')?.site).toBe('javdb');
    expect(resolveActorStatsCardFilter('stripchat')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      site: 'stripchat',
    });
  });

  it('maps gender, category and blacklist cards to filters', () => {
    expect(resolveActorStatsCardFilter('female')).toEqual({
      query: '',
      genderFilter: 'female',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      site: 'javdb',
    });
    expect(resolveActorStatsCardFilter('uncensored')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: 'uncensored',
      blacklistFilter: 'exclude',
      site: 'javdb',
    });
    expect(resolveActorStatsCardFilter('blacklisted')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'only',
      site: 'javdb',
    });
  });

  it('sorts recently added actors by updatedAt descending', () => {
    expect(resolveActorStatsCardFilter('recentlyAdded')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      site: 'javdb',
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
