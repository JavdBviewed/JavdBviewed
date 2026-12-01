/**
 * @file actorSync.siteIsolation.test.ts
 * @description 隔离用例：JavDB 演员同步按来源跳过直播平台主播，不覆盖他的展示字段
 * @module features/actors
 */
import { describe, expect, it, vi } from 'vitest';

// 同步保存路径会查库，这里只留一个查询桩：编号 live-1 命中的是主播记录
const STREAMER_FIXTURE = vi.hoisted(() => ({
  id: 'live-1',
  name: 'newbie',
  source: 'stripchat',
  aliases: [] as string[],
  gender: 'unknown',
  category: 'unknown',
  profileUrl: 'https://zh.stripchat.com/newbie',
  createdAt: 1,
  updatedAt: 1,
  identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 7 }],
}));

vi.mock('./actorManager', () => ({
  actorManager: {
    getActorById: vi.fn(async (id: string) => (id === 'live-1' ? STREAMER_FIXTURE : null)),
    saveActor: vi.fn(async () => undefined),
  },
}));

import { ActorSyncService, isJavdbSyncTarget, mergeSyncedActor } from './actorSync';
import { actorManager } from './actorManager';
import { canRequestActorEnhancement, canSubscribeNewWorks } from './actorIdentity';
import type { ActorRecord } from '../../types';

const NOW = 5_000_000;

function actor(over: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: 'a1',
    name: '本地名',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://javdb.com/actors/a1',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...over,
  };
}

const STREAMER = STREAMER_FIXTURE as unknown as ActorRecord;

describe('演员同步的来源过滤', () => {
  it('存量记录（没有 source 字段）仍然照同步走，行为与改动前一致', () => {
    expect(isJavdbSyncTarget(actor())).toBe(true);
    expect(isJavdbSyncTarget(actor({ source: 'javdb' }))).toBe(true);
    expect(isJavdbSyncTarget(actor({ source: 'local' }))).toBe(true);
    expect(isJavdbSyncTarget(null)).toBe(true);
  });

  it('直播平台主播记录不进同步', () => {
    const streamer = actor({ id: 'live-1', source: 'stripchat' });
    expect(isJavdbSyncTarget(streamer)).toBe(false);
    expect(canSubscribeNewWorks(streamer)).toBe(false);
    expect(canRequestActorEnhancement(streamer)).toBe(false);
  });

  it('未来接入的其它站点来源同样被跳过（不靠站点名白名单）', () => {
    expect(isJavdbSyncTarget(actor({ source: 'bongacams' }))).toBe(false);
  });

  it('保存这一页时：主播被跳过、一次写库都不发生，JavDB 演员照常更新', async () => {
    const service = new ActorSyncService();
    const javdbIncoming = actor({ id: 'a1', name: '远端名' });
    const streamerIncoming = { ...STREAMER, name: 'JavDB 那边同名的记录' };

    // 直接跑保存这一页的逻辑（private 方法在测试里按名字取用，避免为了测试改公开面）
    const savePage = (service as unknown as {
      saveActorsToDatabase: (
        actors: ActorRecord[],
        syncType: 'full' | 'incremental',
        onProgress?: undefined,
        forceUpdate?: boolean,
      ) => Promise<{ synced: number; skipped: number; newActors: number; updatedActors: number; errors: string[] }>;
    }).saveActorsToDatabase;

    const result = await savePage.call(service, [javdbIncoming, streamerIncoming], 'full', undefined, false);

    expect(result.skipped).toBe(1);
    expect(result.newActors).toBe(1);
    expect(result.errors).toEqual([]);
    const savedIds = vi.mocked(actorManager.saveActor).mock.calls.map(call => call[0]?.id);
    expect(savedIds).toEqual(['a1']);
    expect(savedIds).not.toContain('live-1');
  });
});

describe('同步合并保住本地身份', () => {
  it('JavDB 侧不下发 identities/source，合并后本地值原样留着', () => {
    const existing = actor({
      source: 'stripchat',
      identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'u2', confirmedAt: 10 }],
    });
    const incoming = actor({ name: '远端名', aliases: ['远端别名'] });

    const merged = mergeSyncedActor(existing, incoming, false, NOW);

    expect(merged.source).toBe('stripchat');
    expect(merged.identities?.[0]?.current).toBe('newbie');
    expect(merged.identities?.[0]?.former).toEqual(['oldbie']);
  });

  it('两边都有同一平台身份时历史名取并集，不丢旧名', () => {
    const existing = actor({
      identities: [{ siteId: 'stripchat', current: 'c1', former: ['a'], currentUrl: 'u1', confirmedAt: 1 }],
    });
    const incoming = actor({
      identities: [{ siteId: 'stripchat', current: 'c1', former: ['b'], currentUrl: 'u1', confirmedAt: 1 }],
    });

    const merged = mergeSyncedActor(existing, incoming, false, NOW);

    expect(merged.identities?.[0]?.former).toEqual(['a', 'b']);
  });

  it('两边都没有身份 → 不凭空写字段', () => {
    const merged = mergeSyncedActor(actor(), actor(), false, NOW);
    expect('identities' in merged).toBe(false);
    expect('source' in merged).toBe(false);
  });

  it('手动编辑保护仍生效：展示名不被同步覆盖，身份合并照做', () => {
    const existing = actor({
      name: '我自己起的',
      manuallyEditedFields: ['name'],
      identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'u', confirmedAt: 3 }],
    });

    const merged = mergeSyncedActor(existing, actor({ name: '远端名' }), false, NOW);

    expect(merged.name).toBe('我自己起的');
    expect(merged.identities?.[0]?.former).toEqual(['oldbie']);
  });
});
