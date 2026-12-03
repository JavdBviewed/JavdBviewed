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
  buildActorSiteFilterOptions,
  buildActorSiteGroupSwitchHtml,
  matchesActorSiteFilter,
  normalizeActorSiteFilter,
} from './actorSiteFilterModel';
import { buildActorSiteIdentity } from './actorSiteIdentityView';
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

describe('演员库按类别筛', () => {
  it('默认是 JP-AV；外面传站点名也折成它所属的类别', () => {
    expect(DEFAULT_ACTOR_SITE_FILTER).toBe('jp-av');
    expect(normalizeActorSiteFilter('')).toBe('jp-av');
    expect(normalizeActorSiteFilter('   ')).toBe('jp-av');
    expect(normalizeActorSiteFilter('av-live')).toBe('av-live');
    // 统计概览的卡片是按站点分的数字，点哪张卡都要落到它所属的类别
    expect(normalizeActorSiteFilter('stripchat')).toBe('av-live');
    expect(normalizeActorSiteFilter('javbus')).toBe('jp-av');
    expect(actorSiteFilterLabel('av-live')).toBe('AV-LIVE');
    expect(actorSiteFilterLabel('jp-av')).toBe('JP-AV');
  });

  // 用户口径：不用按站点筛，直接两个类别就够了——加站点也不会多出一项
  it('筛选项恒为两个类别，加站点不会多出一项', () => {
    const options = buildActorSiteFilterOptions();
    expect(options.map(option => option.value)).toEqual(['jp-av', 'av-live']);
    expect(options.map(option => option.label)).toEqual(['JP-AV', 'AV-LIVE']);
    expect(options).toHaveLength(2);
  });

  it('两个类别的显示名固定是 JP-AV / AV-LIVE，控件里不出现站点名', () => {
    const html = buildActorSiteGroupSwitchHtml('av-live');
    expect(html).toContain('data-site-group="av-live"');
    expect(html).toMatch(/data-site-group="av-live"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-site-group="jp-av"[^>]*aria-pressed="false"/);
    expect(html).toContain('>JP-AV<');
    expect(html).toContain('>AV-LIVE<');
    // 不再按站点筛，所以控件里不该出现站点名
    expect(html).not.toContain('StripChat');
    expect(html).not.toContain('JavDB');
  });

  it('一条记录只属于它自己那个类别', () => {
    expect(matchesActorSiteFilter(siteActor(), 'jp-av')).toBe(false);
    expect(matchesActorSiteFilter(siteActor(), 'av-live')).toBe(true);
    expect(matchesActorSiteFilter(javdbActor(), 'jp-av')).toBe(true);
    expect(matchesActorSiteFilter(javdbActor({ source: 'local' }), 'jp-av')).toBe(true);
    // 没登记过的站点按"没有影片类数据"归 AV-LIVE，不默认塞进 JP-AV
    expect(matchesActorSiteFilter({ source: 'chaturbate' }, 'av-live')).toBe(true);
    expect(matchesActorSiteFilter({ source: 'chaturbate' }, 'jp-av')).toBe(false);
    // JavBus / MissAV 有影片，归 JP-AV
    expect(matchesActorSiteFilter({ source: 'javbus' }, 'jp-av')).toBe(true);
    expect(matchesActorSiteFilter({ source: 'missav' }, 'jp-av')).toBe(true);
  });

  it('「只看已订阅」这条路径也按类别筛', () => {
    const subscriptions = [{ actorId: 'live-1', enabled: true }, { actorId: 'javdb-1', enabled: true }] as never;
    const javdbOnly = buildSubscribedActorSearchResult({
      actors: [javdbActor(), siteActor()],
      subscriptions,
      query: '',
      page: 1,
      pageSize: 20,
      sortBy: 'name',
      order: 'asc',
      blacklistFilter: 'all',
      site: 'jp-av',
    });
    expect(javdbOnly.actors.map(actor => actor.id)).toEqual(['javdb-1']);
    expect(javdbOnly.total).toBe(1);

    const liveOnly = buildSubscribedActorSearchResult({
      actors: [javdbActor(), siteActor()],
      subscriptions,
      query: '',
      page: 1,
      pageSize: 20,
      sortBy: 'name',
      order: 'asc',
      blacklistFilter: 'all',
      site: 'av-live',
    });
    expect(liveOnly.actors.map(actor => actor.id)).toEqual(['live-1']);
    expect(liveOnly.total).toBe(1);
  });

  it('空列表说法按类别说，不写站点名', () => {
    expect(actorSourceLabelOf(siteActor())).toBe('StripChat');
    expect(buildActorSiteEmptyHint('av-live', false)).toBe('还没有添加 AV-LIVE 的演员');
    expect(buildActorSiteEmptyHint('av-live', true)).toBe('没有匹配 AV-LIVE 的演员');
    expect(buildActorSiteEmptyHint('jp-av', true)).toBe('未找到匹配的演员');
    expect(buildActorSiteEmptyHint('jp-av', false)).toBe('暂无演员数据');
    expect(buildActorSiteEmptyHint('av-live', false)).not.toContain('StripChat');
  });

  it('概览仍按站点各一个数，没有混在一起的总数', () => {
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

describe('站点演员卡片上的资料字段', () => {
  it('只给头像、当前 ID、历史 ID、站点、主页、关注状态', () => {
    const detail = buildActorSiteIdentity(siteActor());
    expect(detail.currentId).toBe('newbie');
    expect(detail.siteLabel).toBe('StripChat');
    expect(detail.formerNames.map(item => item.name)).toEqual(['oldbie', 'firstbie']);
    expect(detail.homeUrl).toBe('https://zh.stripchat.com/newbie');
    expect(detail.followText).toBe('已关注');
    expect(detail.lastConfirmedAt).toBe(CONFIRMED);
  });

  it('卡片上不出现作品、增强信息、导演，也不出现类别名', () => {
    const html = buildActorCardHtml(siteActor({ details: { worksCount: 999 }, worksUrl: 'https://javdb.com/actors/live-1' }), { viewMode: 'card' });
    expect(html).not.toMatch(/作品/);
    expect(html).not.toMatch(/增强/);
    expect(html).not.toMatch(/导演/);
    expect(html).not.toContain('直播平台主播');
    // 站点名与"换过几个 ID"这两条信息留在卡片正文里，不因为去掉资料卡而消失
    expect(html).toContain('StripChat');
    expect(html).toContain('换过 2 个 ID');
  });

  it('历史 ID 的确认时间还在资料里；没换过 ID 时卡片不多这一行', () => {
    const detail = buildActorSiteIdentity(siteActor());
    expect(detail.formerNames.map(item => item.confirmedAt)).toEqual([CONFIRMED, CONFIRMED]);
    expect(buildActorCardHtml(siteActor(), { viewMode: 'list' })).toContain('换过 2 个 ID');
    expect(buildActorCardHtml(siteActor({ identities: [] }), { viewMode: 'list' })).not.toContain('换过');
  });

  it('关注状态：显式取消关注才说未关注', () => {
    expect(buildActorSiteIdentity(siteActor({ favorited: false })).followText).toBe('未关注');
    expect(buildActorSiteIdentity(siteActor({ favorited: true })).followText).toBe('已关注');
  });
});

describe('站点演员卡片', () => {
  it('站点记录的卡片没有作品数与订阅入口，但编辑/同步/删除都在', () => {
    const html = buildActorCardHtml(siteActor({ details: { worksCount: 500 } }), { viewMode: 'list' });
    expect(html).not.toMatch(/actor-works-btn/);
    expect(html).not.toMatch(/actor-subscribe-toggle-btn/);
    expect(html).toMatch(/actor-edit-btn/);
    expect(html).toMatch(/actor-refresh-btn/);
    expect(html).toMatch(/actor-delete-btn/);
    expect(html).not.toMatch(/作品数|500 作品/);
    expect(html).toContain('StripChat');
    expect(html).toContain('换过 2 个 ID');
    // "看资料"那张卡按用户要求去掉了，入口按钮一并不留
    expect(html).not.toContain('fa-id-card');
    expect(html).not.toContain('看资料');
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
