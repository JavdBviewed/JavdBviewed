/**
 * @file actorSiteUiModels.test.ts
 * @description 站点口径的界面模型：默认视图不变、资料只显示该显示的、待确认改名是列表而不是弹窗
 * @module dashboard/tabs/actors
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ACTOR_SITE_FILTER,
  actorSiteFilterLabel,
  actorSourceLabelOf,
  buildActorSiteEmptyHint,
  buildActorSiteFilterOptionHtml,
  buildActorSiteFilterOptions,
  matchesActorSiteFilter,
  normalizeActorSiteFilter,
} from './actorSiteFilterModel';
import { buildActorSiteIdentity, buildActorSiteIdentityHtml, formatIdentityConfirmTime } from './actorSiteIdentityView';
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

function siteActor(over: Partial<ActorRecord> = {}): ActorRecord {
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

describe('演员库按站点筛', () => {
  it('默认视图是 JavDB，选项与值都用站点名', () => {
    expect(DEFAULT_ACTOR_SITE_FILTER).toBe('javdb');
    expect(normalizeActorSiteFilter('')).toBe('javdb');
    expect(normalizeActorSiteFilter('   ')).toBe('javdb');
    expect(normalizeActorSiteFilter('stripchat')).toBe('stripchat');
    expect(actorSiteFilterLabel('javdb')).toBe('JavDB');
  });

  // 用户要的是"后续添加站点都是以站点名称"：加站点不改界面代码
  it('筛选项来自站点登记表，库里出现新站点就自动多一项', () => {
    const before = buildActorSiteFilterOptions([]).map(option => option.value);
    expect(before).toContain('javdb');
    expect(before).toContain('javbus');
    expect(before).toContain('missav');
    expect(before).not.toContain('streamer');
    // StripChat 已登记进站点表（12-01 关注页接入）：登记本身就让选项出现，不依赖库里有记录
    expect(before).toContain('stripchat');

    // "库里冒出来没登记的站点"用 chaturbate 演示：登记表里没有，出现记录才补一项
    const after = buildActorSiteFilterOptions(['chaturbate']).map(option => option.value);
    expect(after).toEqual([...before, 'chaturbate']);
  });

  it('选项的显示名是站点名，库里出现未登记的站点也能显示', () => {
    const options = buildActorSiteFilterOptions(['chaturbate']);
    expect(options.find(option => option.value === 'chaturbate')?.label).toBe('chaturbate');
    const html = buildActorSiteFilterOptionHtml([SITE], SITE);
    expect(html).toContain('<option value="stripchat" selected>StripChat</option>');
    expect(html).toContain('<option value="javdb">JavDB</option>');
    expect(html).not.toContain('streamer');
  });

  it('一条记录只属于它自己那个站点的视图', () => {
    expect(matchesActorSiteFilter(siteActor(), 'javdb')).toBe(false);
    expect(matchesActorSiteFilter(siteActor(), SITE)).toBe(true);
    expect(matchesActorSiteFilter(javdbActor(), 'javdb')).toBe(true);
    expect(matchesActorSiteFilter(javdbActor({ source: 'local' }), 'javdb')).toBe(true);
    // 类别名当站点用查不到任何东西（不再是合法筛选项）
    expect(matchesActorSiteFilter(siteActor(), 'streamer')).toBe(false);
  });

  it('「只看已订阅」这条路径也按站点筛', () => {
    const subscriptions = [{ actorId: 'live-1', enabled: true }, { actorId: 'javdb-1', enabled: true }] as never;
    const result = buildSubscribedActorSearchResult({
      actors: [javdbActor(), siteActor()],
      subscriptions,
      query: '',
      page: 1,
      pageSize: 20,
      sortBy: 'name',
      order: 'asc',
      blacklistFilter: 'all',
      site: 'javdb',
    });
    expect(result.actors.map(actor => actor.id)).toEqual(['javdb-1']);
    expect(result.total).toBe(1);
  });

  it('空列表说法按站点说，不写类别', () => {
    expect(actorSourceLabelOf(siteActor())).toBe('StripChat');
    expect(buildActorSiteEmptyHint(SITE, false)).toBe('还没有添加StripChat的演员');
    expect(buildActorSiteEmptyHint(SITE, true)).toBe('没有匹配StripChat的演员');
    expect(buildActorSiteEmptyHint('javdb', true)).toBe('未找到匹配的演员');
    expect(buildActorSiteEmptyHint('javdb', false)).toBe('暂无演员数据');
  });

  it('概览按站点各一个数，没有混在一起的总数', () => {
    const html = buildActorStatsHtml({
      total: 2705,
      bySite: { javdb: 2700, stripchat: 5 },
      byGender: {},
      byCategory: {},
      blacklisted: 0,
      recentlyAdded: 0,
    });

    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">2700<\/div>/);
    expect(html).toMatch(/data-filter="stripchat"[\s\S]*?<div class="stat-value">5<\/div>/);
    expect(html).not.toMatch(/stat-value">2705</);
    expect(resolveActorStatsCardFilter('javdb')?.site).toBe('javdb');
    expect(resolveActorStatsCardFilter(SITE)?.site).toBe(SITE);
    expect(html.indexOf('data-filter="javdb"')).toBeLessThan(html.indexOf('data-filter="stripchat"'));
  });
});

describe('站点演员资料视图', () => {
  it('只给头像、当前 ID、历史 ID、站点、主页、关注状态', () => {
    const detail = buildActorSiteIdentity(siteActor());
    expect(detail.currentId).toBe('newbie');
    expect(detail.siteLabel).toBe('StripChat');
    expect(detail.formerNames.map(item => item.name)).toEqual(['oldbie', 'firstbie']);
    expect(detail.homeUrl).toBe('https://zh.stripchat.com/newbie');
    expect(detail.followText).toBe('已关注');
    expect(detail.lastConfirmedAt).toBe(CONFIRMED);
  });

  it('资料块里不出现作品、增强信息、导演，也不出现类别名', () => {
    const html = buildActorSiteIdentityHtml(siteActor({ details: { worksCount: 999 }, worksUrl: 'https://javdb.com/actors/live-1' }));
    expect(html).not.toMatch(/作品/);
    expect(html).not.toMatch(/增强/);
    expect(html).not.toMatch(/导演/);
    expect(html).not.toContain('直播平台主播');
    expect(html).toContain('历史 ID');
    expect(html).toContain('oldbie');
  });

  it('历史 ID 带确认时间；没换过 ID 时给一句人话', () => {
    expect(formatIdentityConfirmTime(CONFIRMED)).toBe(new Date(CONFIRMED).toLocaleDateString());
    expect(formatIdentityConfirmTime(0)).toBe('未确认');
    const noHistory = buildActorSiteIdentityHtml(siteActor({ identities: [] }));
    expect(noHistory).toContain('还没有换过 ID');
  });

  it('关注状态：显式取消关注才说未关注', () => {
    expect(buildActorSiteIdentity(siteActor({ favorited: false })).followText).toBe('未关注');
    expect(buildActorSiteIdentity(siteActor({ favorited: true })).followText).toBe('已关注');
  });
});

describe('站点演员卡片', () => {
  it('站点记录的卡片没有作品数、订阅和刷新入口', () => {
    const html = buildActorCardHtml(siteActor({ details: { worksCount: 500 } }), { viewMode: 'list' });
    expect(html).not.toMatch(/actor-works-btn/);
    expect(html).not.toMatch(/actor-subscribe-toggle-btn/);
    expect(html).not.toMatch(/actor-refresh-btn/);
    expect(html).not.toMatch(/作品数|500 作品/);
    expect(html).toContain('StripChat');
    expect(html).toContain('换过 2 个 ID');
  });

  it('卡片上的站点名用站点本身，不写类别', () => {
    const html = buildActorCardHtml(siteActor(), { viewMode: 'card' });
    expect(html).toContain('StripChat');
    expect(html).not.toContain('直播平台主播');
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
    expect(html).toContain('StripChat');
    expect(html).not.toMatch(/<dialog|showModal|alert\(/);
    expect(html).not.toContain('直播平台主播');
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
