import { describe, expect, it } from 'vitest';
import { resolveActorStatsCardFilter } from './statsFilterModel';

describe('actors stats filter model', () => {
  it('resets filters to the default list for the all card', () => {
    expect(resolveActorStatsCardFilter('all')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      platform: 'javdb',
    });
  });

  // 两张卡各看各的：点演员卡看演员，点主播卡看主播，互不混
  it('maps the two platform cards to their own view', () => {
    expect(resolveActorStatsCardFilter('javdb')?.platform).toBe('javdb');
    expect(resolveActorStatsCardFilter('streamer')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      platform: 'streamer',
    });
  });

  it('maps gender, category and blacklist cards to filters', () => {
    expect(resolveActorStatsCardFilter('female')).toEqual({
      query: '',
      genderFilter: 'female',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      platform: 'javdb',
    });
    expect(resolveActorStatsCardFilter('uncensored')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: 'uncensored',
      blacklistFilter: 'exclude',
      platform: 'javdb',
    });
    expect(resolveActorStatsCardFilter('blacklisted')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'only',
      platform: 'javdb',
    });
  });

  it('sorts recently added actors by updatedAt descending', () => {
    expect(resolveActorStatsCardFilter('recentlyAdded')).toEqual({
      query: '',
      genderFilter: '',
      categoryFilter: '',
      blacklistFilter: 'exclude',
      platform: 'javdb',
      sortBy: 'updatedAt',
      order: 'desc',
    });
  });

  it('returns null for unknown card filters', () => {
    expect(resolveActorStatsCardFilter('unknown')).toBeNull();
  });
});
