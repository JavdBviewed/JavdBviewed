/**
 * @file indexedDbActorsSite.test.ts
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
    // 统计走的是 store.count()/getAll() + 索引计数，这里给最小可用实现
    transaction: () => ({
      store: {
        count: async () => records.length,
        getAll: async () => records.map(record => ({ ...record })),
        index: () => ({ count: async () => 0 }),
      },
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
  vi.stubGlobal('IDBKeyRange', {
    only: (value: unknown) => ({ type: 'only', value }),
    lowerBound: (value: unknown) => ({ type: 'lowerBound', value }),
  });
  initDB.mockResolvedValue(makeFakeDb([JAVDB_ACTOR, STREAMER_ACTOR, LOCAL_ACTOR]));
});

describe('演员查询按来源站点筛', () => {
  it('不传 site 时行为与改动前一致：三件都返回', async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items, total } = await actorsQuery({ offset: 0, limit: 50 });
    expect(items.map(item => item.id).sort()).toEqual(['javdb-1', 'live-1', 'local-1']);
    expect(total).toBe(3);
  });

  it("site='javdb' 只看 JavDB 演员（本地添加也算这一侧）", async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items } = await actorsQuery({ site: 'javdb', offset: 0, limit: 50 });
    expect(items.map(item => item.id).sort()).toEqual(['javdb-1', 'local-1']);
  });

  it("site='stripchat' 按站点名筛，筛选项的值就是站点名", async () => {
    const { actorsQuery } = await import('./indexedDb');
    const { items } = await actorsQuery({ site: 'stripchat', offset: 0, limit: 50 });
    expect(items.map(item => item.id)).toEqual(['live-1']);
    expect(items[0]?.identities?.[0]?.former).toEqual(['oldbie']);
    // 类别名不是合法站点：按"没有这个站点的记录"处理，不会把主播塞进来
    const category = await actorsQuery({ site: 'streamer', offset: 0, limit: 50 });
    expect(category.items).toEqual([]);
  });

  it('分页总数跟着视图走，不会把被筛掉的算进去', async () => {
    const { actorsQuery } = await import('./indexedDb');
    const javdb = await actorsQuery({ site: 'javdb', offset: 0, limit: 1 });
    const streamer = await actorsQuery({ site: 'stripchat', offset: 0, limit: 1 });
    expect(javdb.total).toBe(2);
    expect(streamer.total).toBe(1);
  });

  it('recentlyAddedOnly 只返回最近 7 天创建的记录，分页总数也一致', async () => {
    const now = Date.now();
    initDB.mockResolvedValue(makeFakeDb([
      { ...JAVDB_ACTOR, id: 'recent-a', createdAt: now - 1_000 },
      { ...JAVDB_ACTOR, id: 'recent-b', source: 'stripchat', createdAt: now - 2_000 },
      { ...JAVDB_ACTOR, id: 'old', createdAt: now - 8 * 24 * 60 * 60 * 1000 },
    ]));
    const { actorsQuery } = await import('./indexedDb');
    const recent = await actorsQuery({ recentlyAddedOnly: true, offset: 0, limit: 1 });
    expect(recent.total).toBe(2);
    expect(recent.items).toHaveLength(1);
    expect(recent.items[0]?.id).toBe('recent-a');
  });
});

describe('演员概览按站点分', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    initDB.mockResolvedValue(makeFakeDb([JAVDB_ACTOR, STREAMER_ACTOR, LOCAL_ACTOR]));
  });

  it('每个站点各一个数，相加才是总数', async () => {
    const { actorsStats } = await import('./indexedDb');

    const stats = await actorsStats();

    // 存量两条（无 source）+ 本地创建一条 = JavDB 站点 2；stripchat 单独 1
    expect(stats.bySite).toEqual({ javdb: 2, stripchat: 1 });
    expect(stats.total).toBe(3);
    expect(Object.values(stats.bySite).reduce((sum, count) => sum + count, 0)).toBe(stats.total);
  });
});
