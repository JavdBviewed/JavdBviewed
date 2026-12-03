/**
 * @file actorIdentity.test.ts
 * @description 演员平台身份的读取与合并：老数据缺省按 JavDB 读、历史名并集不丢、写入后回读一致
 * @module features/actors
 */
import { describe, expect, it } from 'vitest';
import {
  actorSourceLabel,
  canRequestActorEnhancement,
  canSubscribeNewWorks,
  findActorIdentity,
  actorSiteHasVideos,
  isJavdbSourcedActor,
  mergeActorIdentities,
  resolveActorSource,
  unionFormerNames,
} from './actorIdentity';
import type { ActorRecord } from '../../types';

function actor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'a1',
    name: '测试演员',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://javdb.com/actors/a1',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...over,
  };
}

describe('演员来源读取', () => {
  it('老数据没有 source 字段 → 按 javdb 读，不回填', () => {
    const legacy = actor();
    expect(resolveActorSource(legacy)).toBe('javdb');
    expect('source' in legacy).toBe(false);
    expect(isJavdbSourcedActor(legacy)).toBe(true);
    expect(actorSiteHasVideos(legacy)).toBe(true);
  });

  it('空串/空格来源也按 javdb 读', () => {
    expect(resolveActorSource(actor({ source: '   ' }))).toBe('javdb');
    expect(resolveActorSource(undefined)).toBe('javdb');
  });

  it('别的站点的来源 → 按站点名判断，不走 JavDB 那套流程', () => {
    const siteActor = actor({ source: 'stripchat' });
    expect(resolveActorSource(siteActor)).toBe('stripchat');
    expect(isJavdbSourcedActor(siteActor)).toBe(false);
    expect(canSubscribeNewWorks(siteActor)).toBe(false);
    expect(canRequestActorEnhancement(siteActor)).toBe(false);
    expect(actorSiteHasVideos(siteActor)).toBe(false);
    expect(canSubscribeNewWorks(actor())).toBe(true);
    expect(canRequestActorEnhancement(actor())).toBe(true);
  });

  it('站点种类表加一行就自动生效，不靠界面或流程里写站点名', () => {
    // 未登记的站点没有任何数据种类 → 三类流程都不碰它
    const unknown = actor({ source: 'some_future_site' });
    expect(canSubscribeNewWorks(unknown)).toBe(false);
    expect(canRequestActorEnhancement(unknown)).toBe(false);
    expect(actorSiteHasVideos(unknown)).toBe(false);
    // JavBus/MissAV 有影片与新作品，但没有 JavDB 那套增强信息
    expect(canSubscribeNewWorks(actor({ source: 'javbus' }))).toBe(true);
    expect(canRequestActorEnhancement(actor({ source: 'javbus' }))).toBe(false);
    expect(actorSiteHasVideos(actor({ source: 'missav' }))).toBe(true);
  });

  it('来源显示名用大白话，没登记的站点原样显示', () => {
    expect(actorSourceLabel(undefined)).toBe('JavDB');
    expect(actorSourceLabel('local')).toBe('本地添加');
    expect(actorSourceLabel('stripchat')).toBe('StripChat');
    expect(actorSourceLabel('somefuture')).toBe('somefuture');
    // 站点名走 shared 那个唯一出口：这里以前只登了两站，MissAV 的演员在界面上露出 'missav'
    expect(actorSourceLabel('missav')).toBe('MissAV');
    expect(actorSourceLabel('javbus')).toBe('JavBus');
  });
});

describe('平台身份读取', () => {
  it('identities 缺失 → 查不到身份，不凭空造', () => {
    const legacy = actor();
    expect(legacy.identities).toBeUndefined();
    expect(findActorIdentity(legacy, 'stripchat')).toBeUndefined();
    expect(mergeActorIdentities(undefined, undefined)).toBeUndefined();
  });

  it('按平台取身份', () => {
    const record = actor({
      source: 'stripchat',
      identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 300 }],
    });
    expect(findActorIdentity(record, 'stripchat')?.current).toBe('newbie');
    expect(findActorIdentity(record, 'javbus')).toBeUndefined();
  });
});

describe('历史用户名合并', () => {
  it('并集去重，保持先来后到', () => {
    expect(unionFormerNames(['a', 'b'], ['b', 'c', ''])).toEqual(['a', 'b', 'c']);
  });

  it('两份身份的当前名和旧名都不丢', () => {
    const local = { siteId: 'stripchat', current: 'ccc', former: ['aaa', 'bbb'], currentUrl: 'u3', confirmedAt: 300 };
    const cloud = { siteId: 'stripchat', current: 'bbb', former: ['aaa'], currentUrl: 'u2', confirmedAt: 200 };

    const merged = mergeActorIdentities([local], [cloud]);

    expect(merged).toHaveLength(1);
    expect(merged?.[0]?.current).toBe('ccc');
    // 另一台设备记的当前名 bbb 也是这个人用过的，进历史名
    expect(merged?.[0]?.former).toEqual(['aaa', 'bbb']);
    expect(merged?.[0]?.confirmedAt).toBe(300);
  });

  it('不同平台的身份各自保留', () => {
    const merged = mergeActorIdentities(
      [{ siteId: 'stripchat', current: 'x', former: ['x1'], currentUrl: 'u1', confirmedAt: 10 }],
      [{ siteId: 'bongacams', current: 'y', former: ['y1'], currentUrl: 'u2', confirmedAt: 20 }],
    );
    expect(merged?.map(item => item.siteId).sort()).toEqual(['bongacams', 'stripchat']);
  });

  it('平台编号任一侧有就留下', () => {
    const merged = mergeActorIdentities(
      [{ siteId: 'stripchat', current: 'x', former: [], currentUrl: 'u1', confirmedAt: 10 }],
      [{ siteId: 'stripchat', current: 'x', former: [], currentUrl: 'u1', confirmedAt: 10, platformStableId: '777' }],
    );
    expect(merged?.[0]?.platformStableId).toBe('777');
  });
});
