/**
 * @file actorSearchPaths.test.ts
 * @description 同一套演员搜索口径的四条入口必须给出同一批结果（列表、分页查询、按名查询、内存回落）
 * @module tests/extension
 *
 * 再加 `tests/dom/actorSelectorFormerIdSearch.test.ts`（选择器下拉）与
 * `queryModel` 已在本文件覆盖（"只看已订阅"路径），凑齐全部入口。
 * 这条用例存在的理由：本仓反复出现过"列表能搜到、下拉搜不到"——同义功能各写一遍匹配逻辑就会漂。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { initDB, storageMap, dbClientDelegate } = vi.hoisted(() => ({
  initDB: vi.fn(),
  storageMap: { current: {} as Record<string, unknown> },
  dbClientDelegate: { query: undefined as undefined | ((params: unknown) => Promise<{ items: unknown[]; total: number }>) },
}));

vi.mock('../../apps/extension/src/platform/storage/indexedDbConnection', () => ({
  initDB,
  resetDBConnection: vi.fn(),
}));

vi.mock('../../apps/extension/src/utils/storage', () => ({
  getValue: vi.fn(async (key: string, fallback?: unknown) => (storageMap.current[key] ?? fallback)),
  setValue: vi.fn(async (key: string, value: unknown) => {
    storageMap.current[key] = value;
  }),
  getSettings: vi.fn(async () => ({})),
  saveSettings: vi.fn(async () => undefined),
}));

vi.mock('../../apps/extension/src/dashboard/dbClient', () => ({
  dbActorsQuery: vi.fn(async (params: unknown) => {
    if (!dbClientDelegate.query) throw new Error('未接线');
    return dbClientDelegate.query(params);
  }),
  dbActorsQueryIndex: vi.fn(async () => ({ items: [], total: 0 })),
  dbActorsGet: vi.fn(async () => undefined),
  dbActorsPut: vi.fn(async () => undefined),
  dbActorsDelete: vi.fn(async () => undefined),
  dbActorsBulkPut: vi.fn(async () => undefined),
  dbActorsBulkPurge: vi.fn(async () => undefined),
  dbActorsStats: vi.fn(async () => ({ total: 0, javdbTotal: 0, streamerTotal: 0, byGender: {}, byCategory: {}, blacklisted: 0, recentlyAdded: 0, recentlyUpdated: 0 })),
}));

import { actorsQuery } from '../../apps/extension/src/platform/storage/indexedDb';
import { ActorManager } from '../../apps/extension/src/features/actors/actorManager';
import { buildSubscribedActorSearchResult } from '../../apps/extension/src/dashboard/tabs/actors/queryModel';
import type { ActorRecord } from '../../apps/extension/src/types';

const JAVDB_ACTOR: ActorRecord = {
  id: 'javdb-1',
  name: '有码女优',
  aliases: ['别名甲'],
  gender: 'female',
  category: 'censored',
  profileUrl: 'https://javdb.com/actors/javdb-1',
  createdAt: 1,
  updatedAt: 1,
};

const JAVDB_NO_HIT: ActorRecord = {
  id: 'javdb-2',
  name: '另一位',
  aliases: [],
  gender: 'female',
  category: 'censored',
  profileUrl: 'https://javdb.com/actors/javdb-2',
  createdAt: 1,
  updatedAt: 1,
};

const LIVE_RENAMED: ActorRecord = {
  id: 'live-1',
  name: 'newbie',
  source: 'stripchat',
  aliases: [],
  gender: 'unknown',
  category: 'unknown',
  profileUrl: 'https://zh.stripchat.com/newbie',
  createdAt: 1,
  updatedAt: 1,
  identities: [{
    siteId: 'stripchat',
    current: 'newbie',
    former: ['oldbie', 'firstbie'],
    currentUrl: 'https://zh.stripchat.com/newbie',
    confirmedAt: 1_760_000_000_000,
  }],
};

const LIBRARY = [JAVDB_ACTOR, JAVDB_NO_HIT, LIVE_RENAMED];

function makeFakeDb() {
  const store = new Map(LIBRARY.map(actor => [actor.id, { ...actor }]));
  return {
    getAll: vi.fn(async () => Array.from(store.values()).map(actor => ({ ...actor }))),
    get: vi.fn(async (id: string) => store.get(id)),
    put: vi.fn(async (actor: ActorRecord) => {
      store.set(actor.id, actor);
    }),
    transaction: () => ({ store: { count: async () => store.size, getAll: async () => Array.from(store.values()), index: () => ({ count: async () => 0 }) } }),
  };
}

function idsOf(actors: Array<Pick<ActorRecord, 'id'>>): string[] {
  return actors.map(actor => actor.id).sort();
}

beforeEach(() => {
  vi.clearAllMocks();
  storageMap.current = { actor_records: Object.fromEntries(LIBRARY.map(actor => [actor.id, { ...actor }])) };
  const db = makeFakeDb();
  initDB.mockResolvedValue(db);
  dbClientDelegate.query = async (params) => {
    const result = await actorsQuery(params as never);
    return { items: result.items, total: result.total };
  };
});

async function managerWithCache(): Promise<ActorManager> {
  const manager = new ActorManager();
  await manager.initialize();
  return manager;
}

describe('演员搜索的各条入口', () => {
  const queries = ['OLD', 'oldbie', 'newbie', 'firstbie', '有码', '别名甲', 'nz', '不存在的名字'];

  it.each(queries)('查询「%s」：列表查询、分页搜索、按名搜索三条入口结果一致', async (query) => {
    const manager = await managerWithCache();

    const direct = await actorsQuery({ query, offset: 0, limit: 50 });
    const paged = await manager.searchActors(query, 1, 50, 'name', 'asc');
    const byName = await manager.searchActorsByName(query);

    expect(idsOf(paged.actors)).toEqual(idsOf(direct.items));
    expect(idsOf(byName)).toEqual(idsOf(direct.items));
  });

  it.each(queries)('查询「%s」：IDB 不可用时的内存回落与主路径一致', async (query) => {
    const manager = await managerWithCache();
    const expected = idsOf((await actorsQuery({ query, offset: 0, limit: 50 })).items);

    // 打断 IDB 通道，逼 actorManager 走内存回落
    dbClientDelegate.query = async () => {
      throw new Error('IDB 查询失败');
    };

    const fallback = await manager.searchActors(query, 1, 50, 'name', 'asc');
    expect(idsOf(fallback.actors)).toEqual(expected);
  });

  it('「只看已订阅」路径与列表查询一致（含靠曾用 ID 命中）', async () => {
    const query = 'firstbie';
    const expected = idsOf((await actorsQuery({ query, offset: 0, limit: 50 })).items);

    const result = buildSubscribedActorSearchResult({
      actors: LIBRARY,
      subscriptions: LIBRARY.map(actor => ({ actorId: actor.id, enabled: true })),
      query,
      page: 1,
      pageSize: 20,
      sortBy: 'name',
      order: 'asc',
      blacklistFilter: 'all',
    });

    expect(expected).toEqual(['live-1']);
    expect(idsOf(result.actors)).toEqual(expected);
  });

  it('搜曾用 ID 命中时，结果里给的是当前名字，且能说明靠哪个旧 ID 找到', async () => {
    const { matchActorQuery } = await import('../../apps/extension/src/shared/records/actorSearch');

    const items = (await actorsQuery({ query: 'oldbie', offset: 0, limit: 50 })).items;

    expect(idsOf(items)).toEqual(['live-1']);
    expect(items[0]?.name).toBe('newbie');
    const hit = matchActorQuery(items[0], 'oldbie');
    expect(hit.hitFormerNames).toEqual(['oldbie']);
    expect(hit.hitCurrent).toBe(false);
  });

  it('大小写不敏感：当前 ID 与曾用 ID 都一样', async () => {
    const upper = await actorsQuery({ query: 'NEWBIE', offset: 0, limit: 50 });
    const lower = await actorsQuery({ query: 'newbie', offset: 0, limit: 50 });

    expect(idsOf(upper.items)).toEqual(['live-1']);
    expect(idsOf(upper.items)).toEqual(idsOf(lower.items));
  });

  // 这条只碰 JavDB 演员：不看 identities，改前改后必须逐字一样
  it('JavDB 演员的搜索行为与改前逐字一致（只看展示名与别名）', async () => {
    expect(idsOf((await actorsQuery({ query: '有码', offset: 0, limit: 50 })).items)).toEqual(['javdb-1']);
    expect(idsOf((await actorsQuery({ query: '别名甲', offset: 0, limit: 50 })).items)).toEqual(['javdb-1']);
    expect(idsOf((await actorsQuery({ query: '女优', offset: 0, limit: 50 })).items)).toEqual(['javdb-1']);
    expect(idsOf((await actorsQuery({ query: '另一位', offset: 0, limit: 50 })).items)).toEqual(['javdb-2']);
    expect(idsOf((await actorsQuery({ query: 'nz', offset: 0, limit: 50 })).items)).toEqual([]);
    expect(idsOf((await actorsQuery({ query: 'zzz', offset: 0, limit: 50 })).items)).toEqual([]);
  });

  it('空查询不过滤，三类记录都按原样返回', async () => {
    expect(idsOf((await actorsQuery({ query: '', offset: 0, limit: 50 })).items)).toEqual(['javdb-1', 'javdb-2', 'live-1']);
  });

  it('最近新增筛选在内存回落路径也只保留 7 天内的记录', async () => {
    const now = Date.now();
    const fresh = { ...JAVDB_ACTOR, id: 'fresh', createdAt: now - 1_000 };
    const old = { ...JAVDB_ACTOR, id: 'old', createdAt: now - 8 * 24 * 60 * 60 * 1000 };
    storageMap.current = { actor_records: { fresh, old } };
    const manager = await managerWithCache();
    dbClientDelegate.query = async () => {
      throw new Error('IDB 查询失败');
    };

    const result = await manager.searchActors('', 1, 50, 'name', 'asc', undefined, undefined, 'all', undefined, true);

    expect(idsOf(result.actors)).toEqual(['fresh']);
    expect(result.total).toBe(1);
  });
});
