/**
 * @file actorIdentity.roundtrip.test.ts
 * @description 读写层用例：老记录缺新字段照常读出、写入带身份的主播记录后回读逐字一致
 * @module features/actors
 *
 * 沿用 actorManager.crossContext.test.ts 的 mock 口径：存储层与 IndexedDB 门面都换成内存实现。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/storage', () => ({
  getValue: vi.fn(),
  setValue: vi.fn(),
}));

vi.mock('../../utils/config', () => ({
  STORAGE_KEYS: { ACTOR_RECORDS: 'actor_records' },
}));

vi.mock('../../dashboard/dbClient', () => ({
  dbActorsQuery: vi.fn(),
  dbActorsGet: vi.fn(),
  dbActorsPut: vi.fn(),
  dbActorsDelete: vi.fn(),
  dbActorsBulkPut: vi.fn(),
  dbActorsBulkPurge: vi.fn(),
  dbActorsStats: vi.fn(),
}));

import { ActorManager } from './actorManager';
import { getValue, setValue } from '../../utils/storage';
import { dbActorsGet, dbActorsPut, dbActorsQuery } from '../../dashboard/dbClient';
import { resolveActorSource } from './actorIdentity';
import type { ActorRecord } from '../../types';

const store = new Map<string, ActorRecord>();

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

beforeEach(() => {
  store.clear();
  vi.mocked(getValue).mockImplementation(async () => clone(Object.fromEntries(store)) as never);
  vi.mocked(setValue).mockImplementation(async (_key: string, value: unknown) => {
    store.clear();
    for (const [id, record] of Object.entries((value as Record<string, ActorRecord>) || {})) {
      store.set(id, clone(record));
    }
    return true as never;
  });
  vi.mocked(dbActorsGet).mockImplementation(async (id: string) => store.get(id) ? clone(store.get(id) as ActorRecord) : undefined);
  vi.mocked(dbActorsPut).mockImplementation(async (record: ActorRecord) => {
    store.set(record.id, clone(record));
  });
  vi.mocked(dbActorsQuery).mockImplementation(async () => ({ items: [...store.values()].map(clone), total: store.size }));
});

function base(over: Partial<ActorRecord>): ActorRecord {
  return {
    id: 'x',
    name: '名字',
    aliases: [],
    gender: 'unknown',
    category: 'unknown',
    profileUrl: 'https://example.invalid/x',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

describe('演员身份字段读写', () => {
  it('存量记录没有 source/identities → 读出来仍按 JavDB 演员，且不凭空多字段', async () => {
    store.set('legacy-1', base({ id: 'legacy-1' }));
    const manager = new ActorManager();
    await manager.initialize();

    const read = await manager.getActorById('legacy-1');

    expect(resolveActorSource(read)).toBe('javdb');
    expect(read?.identities).toBeUndefined();
    expect('source' in (read ?? {})).toBe(false);
    expect('identities' in (read ?? {})).toBe(false);
  });

  it('写入主播记录 → 按 id 读回，身份与来源逐字一致', async () => {
    const streamer = base({
      id: 'live-1',
      name: 'newbie',
      source: 'stripchat',
      profileUrl: 'https://zh.stripchat.com/newbie',
      identities: [{
        siteId: 'stripchat',
        current: 'newbie',
        former: ['oldbie', 'firstbie'],
        currentUrl: 'https://zh.stripchat.com/newbie',
        confirmedAt: 1_760_000_000_000,
        platformStableId: '42',
      }],
    });
    store.set('live-1', clone(streamer));
    const manager = new ActorManager();
    await manager.initialize();

    const read = await manager.getActorById('live-1');

    expect(read?.source).toBe('stripchat');
    expect(read?.identities).toEqual(streamer.identities);
  });

  it('经 IndexedDB 门面写入再查回：历史 ID 顺序不变', async () => {
    const manager = new ActorManager();
    await manager.initialize();
    const streamer = base({
      id: 'live-2',
      source: 'stripchat',
      identities: [{ siteId: 'stripchat', current: 'c', former: ['a', 'b'], currentUrl: 'u', confirmedAt: 5 }],
    });

    await manager.saveActor(streamer);
    const { items } = await dbActorsQuery({ offset: 0, limit: 10 });

    const stored = items.find(item => item.id === 'live-2');
    expect(stored?.identities?.[0]?.former).toEqual(['a', 'b']);
    expect(stored?.identities?.[0]?.current).toBe('c');
  });

  it('主播记录不会带上作品字段', async () => {
    const manager = new ActorManager();
    await manager.initialize();

    await manager.saveActor(base({ id: 'live-3', source: 'stripchat' }));
    const read = store.get('live-3');

    expect(read?.worksUrl).toBeUndefined();
    expect(read?.details).toBeUndefined();
  });
});
