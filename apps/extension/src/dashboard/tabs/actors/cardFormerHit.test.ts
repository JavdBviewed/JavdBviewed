/**
 * @file cardFormerHit.test.ts
 * @description 靠曾用 ID 搜到主播时，卡片显示当前名字并说明是哪个旧 ID 命中
 * @module dashboard/tabs/actors
 */
import { describe, expect, it } from 'vitest';
import { buildActorCardHtml } from './cardViewModel';
import type { ActorRecord } from '../../../types';

function streamer(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'live-1',
    name: 'newbie',
    source: 'stripchat',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/newbie',
    createdAt: 1,
    updatedAt: 1,
    identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie', 'firstbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 1_760_000_000_000 }],
    ...over,
  };
}

function javdbActor(): ActorRecord {
  return {
    id: 'javdb-1',
    name: '有码女优',
    aliases: ['别名甲'],
    gender: 'female',
    category: 'censored',
    profileUrl: 'https://javdb.com/actors/javdb-1',
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('卡片上的命中来源提示', () => {
  it('靠曾用 ID 搜到时：标题是当前名字，另起一行说明靠哪个旧 ID', () => {
    const html = buildActorCardHtml(streamer(), { viewMode: 'list', query: 'oldbie' });

    expect(html).toContain('newbie');
    expect(html).toContain('曾用 ID：oldbie');
    // 当前名字仍是主标题
    expect(html).toMatch(/actor-name-text">newbie</);
  });

  it('卡片视图同样有这一行', () => {
    const html = buildActorCardHtml(streamer(), { viewMode: 'card', query: 'firstbie' });
    expect(html).toContain('曾用 ID：firstbie');
    // 标题仍是当前名字
    expect(html).toMatch(/actor-name-text">newbie</);
    expect(html).not.toMatch(/actor-name-text">firstbie</);
  });

  it('直接搜当前名字时不多这一行', () => {
    const html = buildActorCardHtml(streamer(), { viewMode: 'list', query: 'newbie' });
    expect(html).not.toContain('曾用 ID');
  });

  it('没有搜索词时不显示来源提示', () => {
    expect(buildActorCardHtml(streamer(), { viewMode: 'list' })).not.toContain('曾用 ID');
    expect(buildActorCardHtml(streamer(), { viewMode: 'list', query: '' })).not.toContain('曾用 ID');
  });

  it('JavDB 演员的卡片一个字都不多（没有身份就没有这一行）', () => {
    const withQuery = buildActorCardHtml(javdbActor(), { viewMode: 'list', query: '有码' });
    const withoutQuery = buildActorCardHtml(javdbActor(), { viewMode: 'list' });

    expect(withQuery).toBe(withoutQuery);
    expect(withQuery).not.toContain('曾用 ID');
  });

});
