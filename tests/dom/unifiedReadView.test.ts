/**
 * 逻辑合并第 1 批：双库统一读视图（unifiedReadGateway + siteRecordsModel 合并面）dom 测试。
 * 用例：纯旧库存量显示不变、纯新库行出现且计入首页统计、同番号双记录去重为一（含多站点择优）、
 *       墓碑旧行不进统计（投影不含墓碑→同号站点行接棒）、合并分页翻页正确（含 tie 规则）、kill-switch 回退。
 * fakeIndexedDB 先例=vi.doMock 内存假件（项目无 fake-indexeddb 依赖，同 siteDataMutation.test.ts 口径）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { parseRecordsSearchTokens } from '../../apps/extension/src/dashboard/tabs/records/searchQueryModel';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';

const DAY = 24 * 60 * 60 * 1000;

const clientMock = vi.hoisted(() => ({
  fetchSiteMovieRecords: vi.fn(),
  fetchLegacyCodeEntries: vi.fn(),
  setSiteMovieStatus: vi.fn(),
  setSiteMovieFavorite: vi.fn(),
}));

vi.doMock('../../apps/extension/src/dashboard/tabs/records/siteRecordsClient', () => clientMock);

function siteRecord(overrides: Partial<SiteMovieRecord> & { siteId?: string; externalId?: string } = {}): SiteMovieRecord {
  const siteId = overrides.siteId || 'javbus';
  const externalId = overrides.externalId || 'ABC-001';
  return {
    key: JSON.stringify(['site', 1, siteId, 'movie', externalId]),
    schemaVersion: 1,
    ref: { siteId, kind: 'movie', externalId } as SiteMovieRecord['ref'],
    status: (overrides.status || 'viewed') as SiteMovieRecord['status'],
    updatedAt: overrides.updatedAt ?? DAY,
    bindingRevision: overrides.bindingRevision ?? 0,
    ...overrides,
  } as SiteMovieRecord;
}

function mockScan(
  records: SiteMovieRecord[],
  legacyEntries: Array<{ id: string; videoCode: string; status?: string }>,
  truncated = false,
) {
  clientMock.fetchSiteMovieRecords.mockResolvedValue({ success: true, records, truncated });
  clientMock.fetchLegacyCodeEntries.mockResolvedValue(legacyEntries);
}

function makePageRecords(rows: Array<Record<string, unknown>>) {
  // 假 viewedPage：按 updatedAt desc 排序后返回 [0, limit) 前缀（provider 传 offset=0,limit=offset+limit）
  return vi.fn(async (params: { offset: number; limit: number; status?: string; orderBy?: string; order?: string }) => {
    const order = params.order === 'asc' ? 1 : -1;
    const field = params.orderBy === 'createdAt' ? 'createdAt' : 'updatedAt';
    const sorted = [...rows].sort((a, b) => (Number(a[field]) - Number(b[field])) * order);
    return { items: sorted.slice(0, params.limit), total: sorted.length };
  });
}

function serverInput(overrides: Partial<{
  currentPage: number;
  recordsPerPage: number;
  searchText: string;
  status: string;
  sort: { orderBy: string; order: 'asc' | 'desc' } | null;
  selectedTags: Set<string>;
  selectedListIds: Set<string>;
  listNameById: Map<string, string>;
  advancedConditions: unknown[];
  favoritesFilterActive: boolean;
  pageRecords: ReturnType<typeof makePageRecords>;
  queryRecords: ReturnType<typeof vi.fn>;
}> = {}) {
  return {
    currentPage: 1,
    recordsPerPage: 2,
    searchText: '',
    status: 'all',
    sort: { orderBy: 'updatedAt', order: 'desc' as const },
    selectedTags: new Set<string>(),
    selectedListIds: new Set<string>(),
    listNameById: new Map<string, string>(),
    advancedConditions: [],
    favoritesFilterActive: false,
    queryRecords: vi.fn(async () => ({ items: [], total: 0 })),
    pageRecords: makePageRecords([]),
    ...overrides,
  } as any;
}

async function loadGateway() {
  return import('../../apps/extension/src/dashboard/tabs/records/unifiedReadGateway');
}

beforeEach(() => {
  vi.resetModules();
  clientMock.fetchSiteMovieRecords.mockReset();
  clientMock.fetchLegacyCodeEntries.mockReset();
  try { globalThis.localStorage?.clear(); } catch { /* noop */ }
});

describe('统一读视图：首页统计合并', () => {
  it('纯旧库（站点空）→ 统计逐字段不变', async () => {
    mockScan([], []);
    const gw = await loadGateway();
    const base = { total: 3, byStatus: { viewed: 2, want: 1 }, last7Days: 2, last30Days: 3 };
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged).toEqual(base);
  });

  it('纯新库行出现并计入首页统计（total/byStatus/last7/last30）', async () => {
    const now = Date.now();
    mockScan([
      siteRecord({ externalId: 'SSS-100', status: 'viewed', updatedAt: now - DAY }),
      siteRecord({ siteId: 'missav', externalId: 'SSS-200', status: 'want', updatedAt: now - 60 * DAY }),
    ], []);
    const gw = await loadGateway();
    const base = { total: 1, byStatus: { viewed: 1 }, last7Days: 1, last30Days: 1 };
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged.total).toBe(3);
    expect(merged.byStatus.viewed).toBe(2);
    expect(merged.byStatus.want).toBe(1);
    expect(merged.last7Days).toBe(2); // 旧 1 + SSS-100（updatedAt 1 天前入窗）
    expect(merged.last30Days).toBe(2); // SSS-200 60 天前不入窗
  });

  it('同番号双库记录去重为一：命中活旧库行号/legacyRecordId 的站点行不重复计数', async () => {
    const now = Date.now();
    mockScan([
      siteRecord({ externalId: 'dup-100', status: 'viewed', updatedAt: now - DAY }),
      siteRecord({ siteId: 'missav', externalId: 'other-900', status: 'viewed', updatedAt: now - DAY, legacyRecordId: 'L1' }),
    ], [{ id: 'L1', videoCode: 'DUP-100', status: 'viewed' }]);
    const gw = await loadGateway();
    const base = { total: 1, byStatus: { viewed: 1 }, last7Days: 1, last30Days: 1 };
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged.total).toBe(1); // 两条站点行都被活旧库吸收（同号 / legacyRecordId）
    expect(merged.byStatus.viewed).toBe(1);
  });

  it('多站点同独立番号择优折单：信息更全者胜出（大小写折叠同号）', async () => {
    const now = Date.now();
    mockScan([
      siteRecord({ siteId: 'javbus', externalId: 'abc-777', title: '', isFavorite: false, updatedAt: now - 2 * DAY }),
      siteRecord({ siteId: 'missav', externalId: 'ABC-777', title: '有标题', isFavorite: true, categories: ['UHD'], updatedAt: now - 10 * DAY }),
    ], []);
    const gw = await loadGateway();
    const base = { total: 0, byStatus: {}, last7Days: 0, last30Days: 0 };
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged.total).toBe(1); // 折单为一条
    // 胜出=信息更全的 missav 行（其 updatedAt 10 天前 → 不入 7 日窗；若错选 javbus 行会入窗）
    expect(merged.last7Days).toBe(0);
    expect(merged.last30Days).toBe(1);
  });

  it('墓碑不进统计：番号投影不含墓碑→已删旧行的同号站点行接棒，总数不双计', async () => {
    const now = Date.now();
    // 旧库：墓碑行 D（viewedStats 已过滤——commit1 修复口径下 base 不含它；投影 DB:VIEWED_CODE_INDEX 也剔除墓碑）
    mockScan([siteRecord({ externalId: 'TOMB-1', status: 'viewed', updatedAt: now - DAY })], []);
    const gw = await loadGateway();
    const base = { total: 1, byStatus: { viewed: 1 }, last7Days: 1, last30Days: 1 }; // 仅剩的非墓碑旧行
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged.total).toBe(2); // 站点行接棒计入（无活旧同号行）
    expect(merged.byStatus.viewed).toBe(2);
  });

  it('kill-switch：localStorage 逃生阀关闭后统计走旧链原样', async () => {
    globalThis.localStorage?.setItem('jdb.unifiedReadDisabled', '1');
    mockScan([siteRecord({ externalId: 'KKK-1' })], []);
    const gw = await loadGateway();
    const base = { total: 2, byStatus: { viewed: 2 }, last7Days: 1, last30Days: 2 };
    const merged = await gw.loadUnifiedStats({ loadLegacyStats: async () => base });
    expect(merged).toEqual(base);
    expect(clientMock.fetchSiteMovieRecords).not.toHaveBeenCalled();
  });
});

describe('统一读视图：主表合并分页', () => {
  it('纯旧库页面：合并开+站点空 → 行集与 total 与旧链一致', async () => {
    const rows = [legacy('L5', 50), legacy('L4', 40), legacy('L3', 30)];
    mockScan([], []);
    const gw = await loadGateway();
    const pageRecords = makePageRecords(rows);
    const res = await gw.createUnifiedServerPageProvider()(serverInput({ pageRecords, currentPage: 1, recordsPerPage: 2 }));
    expect(res.items.map((r: any) => r.id)).toEqual(['L5', 'L4']);
    expect(res.total).toBe(3);
    expect(gw.isUnifiedPageMergeActive()).toBe(true);
  });

  it('纯新库行出现在首页列表并按 updatedAt 参与排序', async () => {
    mockScan([siteRecord({ externalId: 'NEW-1', title: '新库行', updatedAt: 45 })], []);
    const gw = await loadGateway();
    const pageRecords = makePageRecords([legacy('L5', 50), legacy('L4', 40)]);
    const res = await gw.createUnifiedServerPageProvider()(serverInput({ pageRecords, currentPage: 1, recordsPerPage: 2 }));
    expect(res.items.map((r: any) => r.id)).toEqual(['L5', 'site:' + JSON.stringify(['site', 1, 'javbus', 'movie', 'NEW-1'])]);
    expect((res.items[1] as any).unifiedSource).toBe('site');
    expect(res.total).toBe(3);
  });

  it('合并分页翻页正确：四页窗口不重不漏、tie 时旧库行在前', async () => {
    const now = Date.now();
    mockScan([
      siteRecord({ externalId: 'S-45', updatedAt: now - 45 * DAY }),
      siteRecord({ siteId: 'missav', externalId: 'S-25', updatedAt: now - 25 * DAY }),
    ], []);
    const gw = await loadGateway();
    const rows = [
      legacy('L50', now - 50 * DAY), legacy('L40', now - 40 * DAY),
      legacy('L30', now - 30 * DAY), legacy('L25', now - 25 * DAY), legacy('L10', now - 10 * DAY),
    ];
    const pageRecords = makePageRecords(rows);
    const load = gw.createUnifiedServerPageProvider();
    const p1 = await load(serverInput({ pageRecords, currentPage: 1, recordsPerPage: 2 }));
    const p2 = await load(serverInput({ pageRecords, currentPage: 2, recordsPerPage: 2 }));
    const p3 = await load(serverInput({ pageRecords, currentPage: 3, recordsPerPage: 2 }));
    const p4 = await load(serverInput({ pageRecords, currentPage: 4, recordsPerPage: 2 }));
    const ids = [...p1.items, ...p2.items, ...p3.items, ...p4.items].map((r: any) => r.id);
    // desc 时间序（now-10d 最新）：L10, L25(now-25d 同刻 tie 旧库在前), S-25, L30, L40(now-40d), S-45(now-45d), L50
    expect(p1.items.map((r: any) => r.id)).toEqual(['L10', 'L25']);
    expect(p2.items.map((r: any) => r.id)).toEqual(['site:' + JSON.stringify(['site', 1, 'missav', 'movie', 'S-25']), 'L30']);
    expect(p3.items.map((r: any) => r.id)).toEqual(['L40', 'site:' + JSON.stringify(['site', 1, 'javbus', 'movie', 'S-45'])]);
    expect(p4.items.map((r: any) => r.id)).toEqual(['L50']);
    expect(ids).toEqual([
      'L10', 'L25',
      'site:' + JSON.stringify(['site', 1, 'missav', 'movie', 'S-25']),
      'L30', 'L40',
      'site:' + JSON.stringify(['site', 1, 'javbus', 'movie', 'S-45']),
      'L50',
    ]);
    expect(p1.total).toBe(7); // 旧库 5 + 站点独立 2
    expect(new Set(ids).size).toBe(7); // 不重不漏
  });

  it('深页窗口用前缀取数：pageRecords 只被请求 offset=0 limit=offset+limit 一次', async () => {
    mockScan([siteRecord({ externalId: 'DEEP-1', updatedAt: 5 })], []);
    const gw = await loadGateway();
    const rows = Array.from({ length: 20 }, (_, i) => legacy(`D${i}`, i));
    const pageRecords = makePageRecords(rows);
    await gw.createUnifiedServerPageProvider()(serverInput({ pageRecords, currentPage: 5, recordsPerPage: 4 }));
    expect(pageRecords).toHaveBeenCalledTimes(1);
    expect(pageRecords.mock.calls[0][0]).toMatchObject({ offset: 0, limit: 20, orderBy: 'updatedAt', order: 'desc' });
  });

  it('QUERY 路径（搜索激活）透传旧链不合并', async () => {
    mockScan([siteRecord({ externalId: 'Q-1' })], []);
    const gw = await loadGateway();
    const base = vi.fn(async () => ({ items: [], total: 0, durationMs: 1 }));
    const load = gw.createUnifiedServerPageProvider({ base });
    const res = await load(serverInput({ searchText: 'hello', currentPage: 1 }));
    expect(base).toHaveBeenCalledTimes(1);
    expect(res.total).toBe(0);
    expect(gw.isUnifiedPageMergeActive()).toBe(false);
  });

  it('kill-switch：主表 provider 关闭后原样走旧链 base', async () => {
    globalThis.localStorage?.setItem('jdb.unifiedReadDisabled', '1');
    mockScan([siteRecord({ externalId: 'OFF-1' })], []);
    const gw = await loadGateway();
    const base = vi.fn(async () => ({ items: [{ id: 'X' }], total: 9, durationMs: 2 }));
    const res = await gw.createUnifiedServerPageProvider({ base })(serverInput({}));
    expect(base).toHaveBeenCalledTimes(1);
    expect(res.total).toBe(9);
  });
});

function legacy(id: string, updatedAt: number) {
  return { id, videoCode: id, status: 'viewed', updatedAt, createdAt: updatedAt };
}

// 工单 2026-11-25 Q2：段落折叠若读分页副作用变量会滞后一轮，出现站点行两处重复显示。
// 判据＝折叠谓词与分页 provider 实际合并行为逐项相同（五种筛选），且 mergeAllowed 真的生效。
describe('统一读视图：折叠判定与分页合并判定同源', () => {
  const foldInput = (overrides: Record<string, unknown> = {}) => {
    const input = serverInput(overrides as any);
    const searchText = String(input.searchText || '');
    return {
      searchTerm: searchText,
      selectedTags: input.selectedTags,
      selectedListIds: input.selectedListIds,
      parsedTokens: parseRecordsSearchTokens(searchText),
      advancedConditions: input.advancedConditions,
      sort: input.sort,
      favoritesFilterActive: input.favoritesFilterActive,
    };
  };

  const cases: Array<[string, Record<string, unknown>, boolean]> = [
    ['默认浏览（updatedAt 排序）', {}, true],
    ['搜索词激活', { searchText: 'hello' }, false],
    ['标签筛选', { selectedTags: new Set(['t1']) }, false],
    ['清单筛选', { selectedListIds: new Set(['l1']) }, false],
    ['高级条件', { advancedConditions: [{ field: 'year', op: 'gte', value: 2020 }] }, false],
    ['按 id 排序', { sort: { orderBy: 'id', order: 'desc' } }, false],
    ['收藏筛选', { favoritesFilterActive: true }, false],
  ];

  for (const [name, overrides, expected] of cases) {
    it(`provider 合并结果与折叠谓词一致：${name}`, async () => {
      mockScan([siteRecord({ externalId: 'FOLD-1' })], []);
      const gw = await loadGateway();
      const base = vi.fn(async () => ({ items: [], total: 0, durationMs: 1 }));
      await gw.createUnifiedServerPageProvider({ base })(serverInput(overrides as any));
      expect(gw.wouldMergeSiteRecordsIntoPage(foldInput(overrides))).toBe(expected);
      expect(gw.isUnifiedPageMergeActive()).toBe(gw.wouldMergeSiteRecordsIntoPage(foldInput(overrides)));
    });
  }

  it('mergeAllowed 为假 → provider 透传旧链且折叠谓词同步判否', async () => {
    mockScan([siteRecord({ externalId: 'GATE-1' })], []);
    const gw = await loadGateway();
    const base = vi.fn(async () => ({ items: [], total: 0, durationMs: 1 }));
    const res = await gw.createUnifiedServerPageProvider({ base, mergeAllowed: () => false })(serverInput());
    expect(base).toHaveBeenCalledTimes(1);
    expect(res.total).toBe(0);
    expect(gw.isUnifiedPageMergeActive()).toBe(false);
    expect(gw.wouldMergeSiteRecordsIntoPage({ ...foldInput(), mergeAllowed: false })).toBe(false);
  });

  it('kill-switch 关闭 → 折叠谓词判否（回到段落展示）', async () => {
    globalThis.localStorage?.setItem('jdb.unifiedReadDisabled', '1');
    mockScan([siteRecord({ externalId: 'KILL-1' })], []);
    const gw = await loadGateway();
    expect(gw.wouldMergeSiteRecordsIntoPage(foldInput())).toBe(false);
  });
});
