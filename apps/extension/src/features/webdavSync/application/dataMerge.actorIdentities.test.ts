/**
 * @file dataMerge.actorIdentities.test.ts
 * @description WebDAV 合并：同一内部编号的两条记录合完，历史 ID 取并集去重、不丢历史名
 * @module features/webdavSync
 */
import { describe, expect, it } from 'vitest';
import { mergeData } from './dataMerge';
import { analyzeDataDifferences } from './dataDiff';
import type { ActorRecord } from '../../../types';

const SITE = 'stripchat';

function streamer(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'live-1',
    name: 'newbie',
    source: SITE,
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://zh.stripchat.com/newbie',
    createdAt: 1,
    updatedAt: 2,
    identities: [{ siteId: SITE, current: 'newbie', former: ['oldbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 300 }],
    ...over,
  };
}

function wrap(actors: ActorRecord[]) {
  return { actorRecords: Object.fromEntries(actors.map(actor => [actor.id, actor])) };
}

function mergeOptions() {
  return {
    strategy: 'smart' as const,
    restoreRecords: false,
    restoreActorRecords: true,
    restoreSettings: false,
    restoreUserProfile: false,
    restoreNewWorks: false,
  };
}

describe('WebDAV 演员身份合并', () => {
  it('识别出身份差异并按"合并"推荐，而不是当成同一条', () => {
    const local = streamer();
    const cloud = streamer({
      updatedAt: 9,
      identities: [{ siteId: SITE, current: 'newbie', former: ['firstbie'], currentUrl: 'u', confirmedAt: 100 }],
    });

    const diff = analyzeDataDifferences(wrap([local]), wrap([cloud]));

    expect(diff.actorRecords.conflicts[0]?.differences).toContain('identities');
    expect(diff.actorRecords.conflicts[0]?.recommendation).toBe('merge');
  });

  it('历史 ID 取并集去重，两边确认过的旧名都留着', () => {
    const local = streamer();
    const cloud = streamer({
      updatedAt: 9,
      identities: [{ siteId: SITE, current: 'newbie', former: ['oldbie', 'firstbie'], currentUrl: 'u', confirmedAt: 100 }],
    });

    const diff = analyzeDataDifferences(wrap([local]), wrap([cloud]));
    const result = mergeData(wrap([local]), wrap([cloud]), diff, mergeOptions());

    const merged = result.mergedData.actorRecords?.['live-1'];
    expect(merged?.identities?.[0]?.former).toEqual(['oldbie', 'firstbie']);
    expect(merged?.identities?.[0]?.current).toBe('newbie');
    expect(merged?.id).toBe('live-1');
  });

  it('两边当前名不一样时，确认时间新的一方作数，另一方的人名进历史', () => {
    const local = streamer({
      identities: [{ siteId: SITE, current: 'thirdbie', former: ['oldbie'], currentUrl: 'u3', confirmedAt: 400 }],
    });
    const cloud = streamer({
      identities: [{ siteId: SITE, current: 'newbie', former: ['firstbie'], currentUrl: 'u2', confirmedAt: 200 }],
    });

    const diff = analyzeDataDifferences(wrap([local]), wrap([cloud]));
    const result = mergeData(wrap([local]), wrap([cloud]), diff, mergeOptions());

    const merged = result.mergedData.actorRecords?.['live-1'];
    expect(merged?.identities?.[0]?.current).toBe('thirdbie');
    expect(merged?.identities?.[0]?.former).toEqual(['oldbie', 'firstbie', 'newbie']);
    expect(merged?.identities?.[0]?.confirmedAt).toBe(400);
  });

  it('多平台身份各留各的，来源字段不被合并抹掉', () => {
    const local = streamer();
    const cloud = streamer({
      identities: [
        { siteId: SITE, current: 'newbie', former: ['firstbie'], currentUrl: 'u', confirmedAt: 100 },
        { siteId: 'bongacams', current: 'bongoboy', former: [], currentUrl: 'u9', confirmedAt: 50 },
      ],
    });

    const diff = analyzeDataDifferences(wrap([local]), wrap([cloud]));
    const result = mergeData(wrap([local]), wrap([cloud]), diff, mergeOptions());

    const merged = result.mergedData.actorRecords?.['live-1'];
    expect(merged?.source).toBe(SITE);
    expect(merged?.identities?.map(item => item.siteId).sort()).toEqual(['bongacams', SITE]);
  });

  it('JavDB 演员没有身份列表 → 合完仍然不多出这个字段', () => {
    const local: ActorRecord = {
      id: 'javdb-1', name: '演员', aliases: [], gender: 'female', category: 'censored',
      profileUrl: 'https://javdb.com/actors/javdb-1', createdAt: 1, updatedAt: 1,
    };
    const cloud: ActorRecord = { ...local, name: '改名', updatedAt: 5 };

    const diff = analyzeDataDifferences(wrap([local]), wrap([cloud]));
    const result = mergeData(wrap([local]), wrap([cloud]), diff, mergeOptions());

    const merged = result.mergedData.actorRecords?.['javdb-1'];
    expect(merged?.identities).toBeUndefined();
    expect('identities' in (merged ?? {})).toBe(false);
  });
});
