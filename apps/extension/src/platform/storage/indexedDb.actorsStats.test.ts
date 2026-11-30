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

  it('uses actor indexes for group counts and tolerates boolean blacklist fields', async () => {
    const count = vi.fn(async (range?: { value?: unknown; type?: string }) => {
      if (!range) return 100;
      if (range.type === 'lowerBound') return 11;
      if (range.value === true) return 9;
      return 0;
    });
    const index = vi.fn((name: string) => ({
      count: async (range?: { value?: unknown; type?: string }) => {
        if (range?.type === 'lowerBound') return 11;
        if (name === 'by_gender') {
          return ({ female: 70, male: 25, unknown: 5 } as Record<string, number>)[String(range?.value)] ?? 0;
        }
        if (name === 'by_category') {
          return ({ censored: 60, uncensored: 30, western: 7, unknown: 3 } as Record<string, number>)[String(range?.value)] ?? 0;
        }
        if (name === 'by_blacklisted') return 0;
        return 0;
      },
    }));
    const getAll = vi.fn(async () => Array.from({ length: 100 }, (_, index) => ({
      gender: index < 70 ? 'female' : index < 95 ? 'male' : 'unknown',
      category: index < 60 ? 'censored' : index < 90 ? 'uncensored' : index < 97 ? 'western' : 'unknown',
      blacklisted: index < 9,
      createdAt: index < 11 ? 1_001 : 0,
      updatedAt: index < 11 ? 1_001 : 0,
    })));
    initDB.mockResolvedValue({
      transaction: () => ({
        store: {
          count,
          getAll,
          index,
        },
      }),
    });
    vi.spyOn(Date, 'now').mockReturnValue(604_801_000);

    const { actorsStats } = await import('./indexedDb');
    const result = await actorsStats();

    expect(result).toEqual({
      total: 100,
      // 全部记录都没有 source 字段 → 都算 JavDB 演员，主播数为 0
      javdbTotal: 100,
      streamerTotal: 0,
      byGender: { female: 70, male: 25, unknown: 5 },
      byCategory: { censored: 60, uncensored: 30, western: 7, unknown: 3 },
      blacklisted: 9,
      recentlyAdded: 11,
      recentlyUpdated: 11,
    });
    expect(getAll).toHaveBeenCalledTimes(1);
  });
});

describe('actorsStats 平台两个数', () => {
  beforeEach(() => {
    vi.resetModules();
    initDB.mockReset();
    vi.stubGlobal('IDBKeyRange', {
      only: (value: unknown) => ({ type: 'only', value }),
      lowerBound: (value: unknown) => ({ type: 'lowerBound', value }),
    });
  });

  it('JavDB 演员与直播平台主播各算各的，两个数相加才等于总数', async () => {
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

    // 存量无 source 的两条 + 本地创建的一条 = 3 名 JavDB 演员；两个平台来源 = 2 名主播
    expect(result.javdbTotal).toBe(3);
    expect(result.streamerTotal).toBe(2);
    expect(result.javdbTotal + result.streamerTotal).toBe(result.total);
  });
});
