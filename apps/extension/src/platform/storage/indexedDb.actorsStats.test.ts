import { beforeEach, describe, expect, it, vi } from 'vitest';

const initDB = vi.fn();

vi.mock('./indexedDbConnection', () => ({
  initDB,
  resetDBConnection: vi.fn(),
}));

describe('actorsStats', () => {
  beforeEach(() => {
    vi.resetModules();
    initDB.mockReset();
    vi.stubGlobal('IDBKeyRange', {
      only: (value: unknown) => {
        if (typeof value === 'boolean') throw new DOMException('The parameter is not a valid key.');
        return { type: 'only', value };
      },
      lowerBound: (value: unknown) => ({ type: 'lowerBound', value }),
    });
  });

  it('counts live actors from one consistent snapshot instead of mixing total and index counters', async () => {
    const now = 604_801_000;
    const getAll = vi.fn(async () => Array.from({ length: 100 }, (_, index) => ({
      id: `actor-${index}`,
      gender: index < 70 ? 'female' : index < 95 ? 'male' : 'unknown',
      category: index < 60 ? 'censored' : index < 90 ? 'uncensored' : index < 97 ? 'western' : 'unknown',
      blacklisted: index < 9,
      createdAt: index < 11 ? now - 1_000 : now - 8 * 24 * 60 * 60 * 1000,
      updatedAt: index < 11 ? now - 1_000 : now - 8 * 24 * 60 * 60 * 1000,
    })));
    initDB.mockResolvedValue({
      transaction: () => ({
        store: {
          getAll,
        },
      }),
    });
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const { actorsStats } = await import('./indexedDb');
    const result = await actorsStats();

    expect(result).toEqual({
      total: 100,
      // 全部记录都没有 source 字段 → 都归 JavDB 站点一个数
      bySite: { javdb: 100 },
      byGender: { female: 70, male: 25, unknown: 5 },
      byCategory: { censored: 60, uncensored: 30, western: 7, unknown: 3 },
      blacklisted: 9,
      recentlyAdded: 11,
      recentlyUpdated: 11,
    });
    expect(getAll).toHaveBeenCalledTimes(1);
  });

  it('ignores deleted actors and keeps group totals equal to the visible library total', async () => {
    const now = 604_801_000;
    const rows = [
      { id: 'a', gender: 'female', category: 'censored', createdAt: now, updatedAt: now },
      { id: 'b', source: 'stripchat', gender: undefined, category: undefined, blacklisted: true, createdAt: now, updatedAt: now },
      { id: 'deleted', gender: 'male', category: 'uncensored', blacklisted: true, createdAt: now, updatedAt: now, deletedAt: now - 1 },
    ];
    initDB.mockResolvedValue({
      transaction: () => ({ store: { getAll: async () => rows } }),
    });
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const { actorsStats } = await import('./indexedDb');
    const result = await actorsStats();

    expect(result.total).toBe(2);
    expect(result.bySite).toEqual({ javdb: 1, stripchat: 1 });
    expect(result.byGender).toEqual({ female: 1, male: 0, unknown: 1 });
    expect(result.byCategory).toEqual({ censored: 1, uncensored: 0, western: 0, unknown: 1 });
    expect(result.blacklisted).toBe(1);
    expect(result.recentlyAdded).toBe(2);
    expect(Object.values(result.byGender).reduce((sum, count) => sum + count, 0)).toBe(result.total);
    expect(Object.values(result.byCategory).reduce((sum, count) => sum + count, 0)).toBe(result.total);
    expect(Object.values(result.bySite).reduce((sum, count) => sum + count, 0)).toBe(result.total);
  });
});

describe('actorsStats 按来源站点分', () => {
  beforeEach(() => {
    vi.resetModules();
    initDB.mockReset();
    vi.stubGlobal('IDBKeyRange', {
      only: (value: unknown) => ({ type: 'only', value }),
      lowerBound: (value: unknown) => ({ type: 'lowerBound', value }),
    });
  });

  it('每个来源站点各一个数，相加才等于总数', async () => {
    const rows = [
      { id: 'a', gender: 'female', category: 'censored' },
      { id: 'b', gender: 'female', category: 'censored' },
      { id: 'c', source: 'local', gender: 'female', category: 'censored' },
      { id: 'd', source: 'stripchat', gender: 'unknown', category: 'unknown' },
      { id: 'e', source: 'bongacams', gender: 'unknown', category: 'unknown' },
    ];
    initDB.mockResolvedValue({
      transaction: () => ({
        store: {
          count: async () => rows.length,
          getAll: async () => rows,
          index: () => ({ count: async () => 0 }),
        },
      }),
    });
    vi.spyOn(Date, 'now').mockReturnValue(604_801_000);

    const { actorsStats } = await import('./indexedDb');
    const result = await actorsStats();

    // 存量无 source 的两条 + 本地创建的一条 = JavDB 站点 3；两个站点各 1
    expect(result.bySite).toEqual({ javdb: 3, stripchat: 1, bongacams: 1 });
    expect(Object.values(result.bySite).reduce((sum, count) => sum + count, 0)).toBe(result.total);
  });
});
