/**
 * @file indexedDbActorsPlatform.test.ts
 * @description 演员查询的平台视图：默认视图不把主播混进来，切到主播视图才出得来
 * @module platform/storage
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { initDB } = vi.hoisted(() => ({ initDB: vi.fn() }));

vi.mock('./indexedDbConnection', () => ({
  initDB,
  resetDBConnection: vi.fn(),
}));

vi.mock('../../features/cloudSync/enqueueLocalChange', () => ({
  enqueueActorChange: vi.fn(),
  enqueueActorChanges: vi.fn(),
  scheduleEnqueue: vi.fn((task?: () => void) => {
    if (typeof task === 'function') task();
  }),
}));

function makeFakeDb(records: Array<Record<string, unknown>>) {
  const store: Record<string, Record<string, unknown>> = {};
  for (const record of records) store[String(record.id)] = record;
  return {
    getAll: vi.fn(async () => records.map(record => ({ ...record }))),
    get: vi.fn(async (_store: string, id: string) => store[id]),
    put: vi.fn(async (_store: string, value: Record<string, unknown>) => {
      store[String(value.id)] = value;
    }),
  };
}

const JAVDB_ACTOR = {
  id: 'javdb-1',
  name: '有码女优',
  aliases: [],
  gender: 'female',
  category: 'censored',
  profileUrl: 'https://javdb.com/actors/javdb-1',
  createdAt: 1,
  updatedAt: 10,
};

const STREAMER_ACTOR = {
  id: 'live-1',
  name: 'newbie',
  source: 'stripchat',
  aliases: [],
  gender: 'unknown',
  category: 'unknown',
  profileUrl: 'https://zh.stripchat.com/newbie',
  createdAt: 2,
  updatedAt: 20,
  identities: [{ siteId: 'stripchat', current: 'newbie', former: ['oldbie'], currentUrl: 'https://zh.stripchat.com/newbie', confirmedAt: 5 }],
};

const LOCAL_ACTOR = {
  id: 'local-1',
  name: '本地添加',
  source: 'local',
  aliases: [],
  gender: 'unknown',
  category: 'unknown',
  profileUrl: '',
  createdAt: 3,
  updatedAt: 5,
};

beforeEach(() => {
  vi.clearAllMocks();
  initDB.mockResolvedValue(makeFakeDb([JAVDB_ACTOR, STREAMER_ACTOR, LOCAL_ACTOR]));
});

describe('演员查询按平台筛', () => {
  it('不传 platform 时行为与改动前一致：三件都返回', async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items, total } = await actorsQuery({ offset: 0, limit: 50 });
    expect(items.map(item => item.id).sort()).toEqual(['javdb-1', 'live-1', 'local-1']);
    expect(total).toBe(3);
  });

  it("platform='javdb' 只看演员视图（本地添加也算这一侧）", async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items } = await actorsQuery({ platform: 'javdb', offset: 0, limit: 50 });
    expect(items.map(item => item.id).sort()).toEqual(['javdb-1', 'local-1']);
  });

  it("platform='streamer' 只看主播", async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items } = await actorsQuery({ platform: 'streamer', offset: 0, limit: 50 });
    expect(items.map(item => item.id)).toEqual(['live-1']);
    expect(items[0]?.identities?.[0]?.former).toEqual(['oldbie']);
  });

  it('分页总数跟着视图走，不会把被筛掉的算进去', async () => {
    const { actorsQuery } = await import('./indexedDb');
    const javdb = await actorsQuery({ platform: 'javdb', offset: 0, limit: 1 });
    const streamer = await actorsQuery({ platform: 'streamer', offset: 0, limit: 1 });
    expect(javdb.total).toBe(2);
    expect(streamer.total).toBe(1);
  });
});
