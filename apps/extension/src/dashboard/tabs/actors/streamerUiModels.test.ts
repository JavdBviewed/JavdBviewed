/**
 * @file streamerUiModels.test.ts
 * @description 主播界面模型：默认视图不变、主播资料只显示该显示的、待确认改名是列表而不是弹窗
 * @module dashboard/tabs/actors
 */
import { describe, expect, it } from 'vitest';
import {
  ACTOR_PLATFORM_FILTER_OPTIONS,
  DEFAULT_ACTOR_PLATFORM_FILTER,
  actorSourceLabelOf,
  buildActorPlatformEmptyHint,
  matchesActorPlatformFilter,
  normalizeActorPlatformFilter,
} from './platformFilterModel';
import { buildStreamerDetail, buildStreamerDetailHtml, formatStreamerConfirmTime } from './streamerDetailView';
import { buildRenameReviewHtml, buildRenameReviewRows } from './renameReviewView';
import { buildActorStatsHtml } from './statsViewModel';
import { resolveActorStatsCardFilter } from './statsFilterModel';
import { buildActorCardHtml } from './cardViewModel';
import { buildSubscribedActorSearchResult } from './queryModel';
import type { PendingRenameReview } from '../../../features/actors';
import type { ActorRecord } from '../../../types';

const SITE = 'stripchat';
const CONFIRMED = new Date('2026-11-20T00:00:00Z').getTime();

function javdbActor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'javdb-1',
    name: '有码女优',
    aliases: ['别名'],
    gender: 'female',
    category: 'censored',
    profileUrl: 'https://javdb.com/actors/javdb-1',
    createdAt: 1,
    updatedAt: 1,
    details: { worksCount: 120 },
    wikiData: { age: 25 },
    ...over,
  };
}

function streamerActor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'live-1',
    name: 'newbie',
    source: SITE,
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/newbie',
    avatarUrl: 'https://cdn.example.invalid/a.jpg',
    createdAt: 1,
    updatedAt: 1,
    identities: [{
      siteId: SITE,
      current: 'newbie',
      former: ['oldbie', 'firstbie'],
      currentUrl: 'https://zh.stripchat.com/newbie',
      confirmedAt: CONFIRMED,
    }],
    ...over,
  };
}

describe('演员库平台筛选', () => {
  it('默认视图是 JavDB 演员，老数据不受影响', () => {
    expect(DEFAULT_ACTOR_PLATFORM_FILTER).toBe('javdb');
    expect(ACTOR_PLATFORM_FILTER_OPTIONS.map(option => option.value)).toEqual(['javdb', 'streamer']);
    expect(normalizeActorPlatformFilter('')).toBe('javdb');
    expect(normalizeActorPlatformFilter('nonsense')).toBe('javdb');
    expect(normalizeActorPlatformFilter('streamer')).toBe('streamer');
  });

  it('主播不进演员视图，演员不进主播视图', () => {
    expect(matchesActorPlatformFilter(streamerActor(), 'javdb')).toBe(false);
    expect(matchesActorPlatformFilter(streamerActor(), 'streamer')).toBe(true);
    expect(matchesActorPlatformFilter(javdbActor(), 'javdb')).toBe(true);
    expect(matchesActorPlatformFilter(javdbActor({ source: 'local' }), 'javdb')).toBe(true);
  });

  it('「只看已订阅」这条路径也按平台筛', () => {
    const subscriptions = [{ actorId: 'live-1', enabled: true }, { actorId: 'javdb-1', enabled: true }] as never;
    const result = buildSubscribedActorSearchResult({
      actors: [javdbActor(), streamerActor()],
      subscriptions,
      query: '',
      page: 1,
      pageSize: 20,
      sortBy: 'name',
      order: 'asc',
      blacklistFilter: 'all',
      platform: 'javdb',
    });
    expect(result.actors.map(actor => actor.id)).toEqual(['javdb-1']);
    expect(result.total).toBe(1);
  });

  it('来源显示名与空列表说法都是大白话', () => {
    expect(actorSourceLabelOf(streamerActor())).toBe('StripChat');
    expect(buildActorPlatformEmptyHint('streamer', false)).toBe('还没有添加直播平台主播');
    expect(buildActorPlatformEmptyHint('javdb', true)).toBe('未找到匹配的演员');
  });

  // 一个数字里混两种含义，用户就会按其中一种去读，然后认为系统错了
  it('概览两个数各算各的，主播不进演员数', () => {
    const html = buildActorStatsHtml({
      total: 2705,
      javdbTotal: 2700,
      streamerTotal: 5,
      byGender: {},
      byCategory: {},
      blacklisted: 0,
      recentlyAdded: 0,
    });

    // 演员卡显示 2700（不是合计 2705），主播卡显示 5
    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">2700<\/div>/);
    expect(html).toMatch(/data-filter="streamer"[\s\S]*?<div class="stat-value">5<\/div>/);
    expect(html).not.toMatch(/stat-value">2705</);
    // 两张卡各自切各自视图，演员卡在前
    expect(resolveActorStatsCardFilter('javdb')?.platform).toBe('javdb');
    expect(resolveActorStatsCardFilter('streamer')?.platform).toBe('streamer');
    expect(html.indexOf('data-filter="javdb"')).toBeLessThan(html.indexOf('data-filter="streamer"'));
  });
});

describe('主播资料视图', () => {
  it('只给头像、当前 ID、历史 ID、平台、主页、关注状态', () => {
    const detail = buildStreamerDetail(streamerActor());
    expect(detail.currentId).toBe('newbie');
    expect(detail.platformLabel).toBe('StripChat');
    expect(detail.formerNames.map(item => item.name)).toEqual(['oldbie', 'firstbie']);
    expect(detail.homeUrl).toBe('https://zh.stripchat.com/newbie');
    expect(detail.followText).toBe('已关注');
    expect(detail.lastConfirmedAt).toBe(CONFIRMED);
  });

  it('资料块里不出现作品、增强信息、导演', () => {
    const html = buildStreamerDetailHtml(streamerActor({ details: { worksCount: 999 }, worksUrl: 'https://javdb.com/actors/live-1' }));
    expect(html).not.toMatch(/作品/);
    expect(html).not.toMatch(/增强/);
    expect(html).not.toMatch(/导演/);
    expect(html).toContain('历史 ID');
    expect(html).toContain('oldbie');
  });

  it('历史 ID 带确认时间；没换过 ID 时给一句人话', () => {
    expect(formatStreamerConfirmTime(CONFIRMED)).toBe(new Date(CONFIRMED).toLocaleDateString());
    expect(formatStreamerConfirmTime(0)).toBe('未确认');
    const noHistory = buildStreamerDetailHtml(streamerActor({ identities: [] }));
    expect(noHistory).toContain('还没有换过 ID');
  });

  it('关注状态：显式取消关注才说未关注', () => {
    expect(buildStreamerDetail(streamerActor({ favorited: false })).followText).toBe('未关注');
    expect(buildStreamerDetail(streamerActor({ favorited: true })).followText).toBe('已关注');
  });
});

describe('主播卡片', () => {
  it('列表视图的主播卡片没有作品数、订阅和刷新入口', () => {
    const html = buildActorCardHtml(streamerActor({ details: { worksCount: 500 } }), { viewMode: 'list' });
    expect(html).not.toMatch(/actor-works-btn/);
    expect(html).not.toMatch(/actor-subscribe-toggle-btn/);
    expect(html).not.toMatch(/actor-refresh-btn/);
    expect(html).not.toMatch(/作品数|500 作品/);
    expect(html).toContain('StripChat');
    expect(html).toContain('换过 2 个 ID');
  });

  it('JavDB 演员卡片保持原样（有作品入口）', () => {
    const html = buildActorCardHtml(javdbActor(), { viewMode: 'list' });
    expect(html).toMatch(/actor-works-btn/);
    expect(html).toContain('120 作品');
  });
});

describe('待确认改名列表', () => {
  const review: PendingRenameReview = {
    actorId: 'live-1',
    siteId: SITE,
    staleName: 'oldbie',
    reason: 'multipleCandidates',
    candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie' }, { name: 'otherbie' }],
    foundAt: CONFIRMED,
  };

  it('渲染成列表 + 一次点确认的按钮，不用弹窗', () => {
    const html = buildRenameReviewHtml(buildRenameReviewRows([review]));
    expect(html).toContain('有待确认的改名');
    expect(html).toContain('就是 newbie');
    expect(html).toContain('就是 otherbie');
    expect(html).toContain('oldbie');
    expect(html).not.toMatch(/<dialog|showModal|alert\(/);
  });

  it('没有可确认候选时整块不上屏', () => {
    expect(buildRenameReviewRows([{ ...review, candidates: [] }])).toEqual([]);
    expect(buildRenameReviewHtml([])).toBe('');
  });

  it('文案不出现内部说法', () => {
    const html = buildRenameReviewHtml(buildRenameReviewRows([review, { ...review, reason: 'notMarkedAsFormer' }]));
    for (const banned of ['墓碑', '软删除', '硬删除', '幂等', 'LWW', '闭环', '收口', '落库', '出件', 'dry-run']) {
      expect(html).not.toContain(banned);
    }
  });
});
