/**
 * @file actorSearch.test.ts
 * @description 演员搜索匹配口径：曾用 ID 也命中、大小写不敏感的包含匹配、老记录行为零变化
 * @module shared/records
 */
import { describe, expect, it } from 'vitest';
import {
  actorMatchesQuery,
  buildActorFormerIdHint,
  matchActorQuery,
  normalizeActorQuery,
} from './actorSearch';
import type { ActorRecord } from '../../types';

function actor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'a1',
    name: '有码女优',
    aliases: ['别名甲'],
    gender: 'female',
    category: 'censored',
    profileUrl: 'https://javdb.com/actors/a1',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

const streamer = actor({
  id: 'live-1',
  name: 'newbie',
  source: 'stripchat',
  aliases: [],
  identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie', 'firstbie'], currentUrl: 'u', confirmedAt: 5 }],
});

describe('查询串归一', () => {
  it('去首尾空格并转小写，空串表示不过滤', () => {
    expect(normalizeActorQuery('  ABC ')).toBe('abc');
    expect(normalizeActorQuery(undefined)).toBe('');
    expect(matchActorQuery(streamer, '   ').matched).toBe(true);
  });
});

describe('匹配集合', () => {
  it('展示名、别名、当前用户名、曾用 ID 都算命中', () => {
    expect(actorMatchesQuery(actor(), '有码')).toBe(true);
    expect(actorMatchesQuery(actor(), '别名甲')).toBe(true);
    expect(actorMatchesQuery(streamer, 'newbie')).toBe(true);
    expect(actorMatchesQuery(streamer, 'oldbie')).toBe(true);
    expect(actorMatchesQuery(streamer, 'firstbie')).toBe(true);
  });

  it('是包含匹配而不是精确匹配（与 JavDB 演员的既有行为一致）', () => {
    expect(actorMatchesQuery(streamer, 'oldb')).toBe(true);
    expect(actorMatchesQuery(streamer, 'rst')).toBe(true);
    expect(actorMatchesQuery(streamer, 'oldbx')).toBe(false);
  });

  it('大小写不敏感', () => {
    expect(actorMatchesQuery(streamer, 'OLD')).toBe(true);
    expect(actorMatchesQuery(streamer, 'NEWBIE')).toBe(true);
  });

  it('搜不到就是搜不到', () => {
    expect(actorMatchesQuery(streamer, 'zzz')).toBe(false);
    expect(actorMatchesQuery(undefined, 'a')).toBe(false);
  });

  it('曾用 ID 不会和艺名混在一起：别名里没有旧 ID', () => {
    expect(streamer.aliases).toEqual([]);
    const hit = matchActorQuery(streamer, 'oldbie');
    expect(hit.hitAlias).toBe(false);
    expect(hit.hitFormerNames).toEqual(['oldbie']);
  });
});

describe('命中来源说明', () => {
  it('命中当前用户名时不给"曾用 ID"提示', () => {
    const hit = matchActorQuery(streamer, 'newbie');
    expect(hit.hitCurrent).toBe(true);
    expect(hit.hitFormerNames).toEqual([]);
    expect(buildActorFormerIdHint(hit)).toBe('');
  });

  it('命中多个曾用 ID 时都列出来', () => {
    const hit = matchActorQuery(streamer, 'bie');
    expect(hit.hitFormerNames).toEqual(['oldbie', 'firstbie']);
    expect(buildActorFormerIdHint(hit)).toBe('曾用 ID：oldbie、firstbie');
  });

  it('记下命中发生在哪个平台', () => {
    const twoSites = actor({
      id: 'live-2',
      source: 'stripchat',
      identities: [
        { siteId: 'stripchat', current: 'aa', former: ['bb'], currentUrl: 'u1', confirmedAt: 1 },
        { siteId: 'bongacams', current: 'cc', former: ['aa2'], currentUrl: 'u2', confirmedAt: 2 },
      ],
    });
    expect(matchActorQuery(twoSites, 'bb').hitSiteIds).toEqual(['stripchat']);
    expect(matchActorQuery(twoSites, 'aa2').hitSiteIds).toEqual(['bongacams']);
  });

  it('老记录（没有 identities）的命中说明为空，行为与改前一致', () => {
    const legacy = actor();
    expect(legacy.identities).toBeUndefined();
    const hit = matchActorQuery(legacy, '有码');
    expect(hit.hitFormerNames).toEqual([]);
    expect(hit.hitSiteIds).toEqual([]);
    expect(buildActorFormerIdHint(hit)).toBe('');
  });
});
