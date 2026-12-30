/**
 * @file actorSiteGroup.test.ts
 * @description 演员库两大类别：站点 → 类别的登记表、未登记站点的归属依据、按类别命中的口径
 * @module features/actors
 */
import { describe, expect, it } from 'vitest';
import {
  ACTOR_SITE_GROUP_REGISTRY,
  ACTOR_SITE_GROUPS,
  DEFAULT_ACTOR_SITE_GROUP,
  actorSiteGroupLabel,
  actorSiteGroupOf,
  isActorSiteGroupId,
  matchesActorSiteGroup,
  matchesActorSourceFilter,
} from './actorSiteGroup';
import { REGISTERED_SITE_IDS, siteHasDataKind } from '../siteSupport/domain/dataKinds';

describe('站点 → 类别登记表', () => {
  it('JavDB / JavBus / MissAV / AVMOO / JAVLibrary 归 JP-AV，StripChat 归 AV-LIVE', () => {
    expect(ACTOR_SITE_GROUP_REGISTRY.javdb).toBe('jp-av');
    expect(ACTOR_SITE_GROUP_REGISTRY.javbus).toBe('jp-av');
    expect(ACTOR_SITE_GROUP_REGISTRY.missav).toBe('jp-av');
    expect(ACTOR_SITE_GROUP_REGISTRY.avmoo).toBe('jp-av');
    expect(ACTOR_SITE_GROUP_REGISTRY.javlibrary).toBe('jp-av');
    expect(ACTOR_SITE_GROUP_REGISTRY.stripchat).toBe('av-live');
  });

  // 登记表与站点数据种类是两份表，谁改漏了这里当场红：有影片类数据的站点必须归 JP-AV
  it('登记表与站点数据种类对得上（有影片的站不可能落到 AV-LIVE）', () => {
    for (const siteId of REGISTERED_SITE_IDS) {
      expect(ACTOR_SITE_GROUP_REGISTRY[siteId], `${siteId} 没有在类别登记表里登记`).toBeTruthy();
      const hasVideo = siteHasDataKind(siteId, 'video');
      expect(
        actorSiteGroupOf(siteId),
        `${siteId}：数据种类 ${hasVideo ? '有' : '没有'}影片，类别却是 ${actorSiteGroupOf(siteId)}`,
      ).toBe(hasVideo ? 'jp-av' : 'av-live');
    }
  });

  it('两个类别的顺序与默认值：JP-AV 在前且默认', () => {
    expect(ACTOR_SITE_GROUPS).toEqual(['jp-av', 'av-live']);
    expect(DEFAULT_ACTOR_SITE_GROUP).toBe('jp-av');
    expect(isActorSiteGroupId('jp-av')).toBe(true);
    expect(isActorSiteGroupId('av-live')).toBe(true);
    expect(isActorSiteGroupId('stripchat')).toBe(false);
    expect(isActorSiteGroupId(null)).toBe(false);
  });
});

describe('未登记站点的归类依据', () => {
  // 依据：站点数据种类表对未登记站点回答空集（没有影片类数据）⇒ 归 AV-LIVE，不默认塞进 JP-AV
  it('没登记过的站点归 AV-LIVE', () => {
    expect(actorSiteGroupOf('chaturbate')).toBe('av-live');
    expect(actorSiteGroupOf('somefuture')).toBe('av-live');
    expect(siteHasDataKind('chaturbate', 'video')).toBe(false);
  });

  it('存量记录（没有来源）与本地手动创建都按 JavDB 那一档算', () => {
    expect(actorSiteGroupOf(undefined)).toBe('jp-av');
    expect(actorSiteGroupOf(null)).toBe('jp-av');
    expect(actorSiteGroupOf('')).toBe('jp-av');
    expect(actorSiteGroupOf('local')).toBe('jp-av');
  });

  it('类别显示名就是 JP-AV / AV-LIVE，不改写', () => {
    expect(actorSiteGroupLabel('jp-av')).toBe('JP-AV');
    expect(actorSiteGroupLabel('av-live')).toBe('AV-LIVE');
  });
});

describe('按类别命中', () => {
  it('记录只属于自己那一类', () => {
    expect(matchesActorSiteGroup({ source: 'stripchat' }, 'av-live')).toBe(true);
    expect(matchesActorSiteGroup({ source: 'stripchat' }, 'jp-av')).toBe(false);
    expect(matchesActorSiteGroup({ source: 'javbus' }, 'jp-av')).toBe(true);
    expect(matchesActorSiteGroup({}, 'jp-av')).toBe(true);
    expect(matchesActorSiteGroup(null, 'jp-av')).toBe(false);
  });

  it('筛选值收类别名，也收站点名（统计卡点的是站点）', () => {
    expect(matchesActorSourceFilter({ source: 'stripchat' }, 'av-live')).toBe(true);
    expect(matchesActorSourceFilter({ source: 'stripchat' }, 'stripchat')).toBe(true);
    expect(matchesActorSourceFilter({ source: 'stripchat' }, 'jp-av')).toBe(false);
    expect(matchesActorSourceFilter({ source: 'local' }, 'javdb')).toBe(true);
    // 缺省不过滤
    expect(matchesActorSourceFilter({ source: 'stripchat' }, undefined)).toBe(true);
  });
});
