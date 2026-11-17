/**
 * @file collector.arFilter.test.ts
 * @description 拓展本地收集链 AR 口径回归锁（11-17 云侧 f0a340b 移植）：
 * applyGlobalFilters（checkActorNewWorks 链）与 applyGlobalFiltersWithStats
 * （checkActorNewWorksDetailed 链）两处调用点必须共用 matchARSeries 新口径——
 * flag 开时旧 /\bAR\b/ 漏杀的站方形态（AR260612/ar-0923/99AR 021/AR_012/ＡＲ１２３４/2-AR-123）
 * 当场排除，合法番号（ZMAR-171/START-636/ARX-001/1234AR-56 等）保留；flag 关全保留。
 * 桩口径同 collector.blacklistOrder.test.ts：parseActorWorksPage/delay 实例桩，
 * applyGlobalFilters* 走真实实现（本测试的被测面）。
 * @module features/newWorks
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NewWorksCollector } from './collector';
import { newWorksGet } from '../../platform/storage/indexedDb';
import { readActorPenetrationCache } from '../listEnhancement/actorPenetration/actorPenetrationCache';

vi.mock('../../platform/storage/indexedDb', () => ({
  newWorksGet: vi.fn(),
  viewedGetAll: vi.fn(async () => []),
}));
vi.mock('../listEnhancement/actorPenetration/actorPenetrationCache', () => ({
  readActorPenetrationCache: vi.fn(),
  writeActorPenetrationSuccess: vi.fn(async () => undefined),
  writeActorPenetrationFailure: vi.fn(async () => undefined),
  writeActorPenetrationLoginRequired: vi.fn(async () => undefined),
}));
vi.mock('../routeManagement', () => ({
  buildJavDBUrl: vi.fn(async (path: string) => `https://javdb.com${path}`),
}));
vi.mock('../../utils/storage', () => ({
  getSettings: vi.fn(async () => ({})),
}));

const makeWork = (id: string, javdbId: string, title: string) => ({
  id,
  javdbId,
  title,
  releaseDate: '2026-11-10',
  url: `https://javdb.com/v/${javdbId}`,
  coverImage: '',
  tags: [],
});

const makeConfig = (excludeAR: boolean) =>
  ({
    checkInterval: 24,
    requestInterval: 3,
    autoCheckEnabled: false,
    concurrency: 1,
    showActorPageScanButton: false,
    maxWorksPerCheck: 100,
    autoCleanup: true,
    cleanupDays: 30,
    filters: {
      excludeViewed: false,
      excludeBrowsed: false,
      excludeWant: false,
      excludeAR,
      applyContentFilter: false,
      dateRange: 0,
      categoryFilters: [],
      categoryBlackFilters: [],
    },
  }) as any;

const SUB = { actorId: 'B8gBr', actorName: '测试演员', enabled: true, subscribedAt: 0 } as any;

// 混池夹具：云侧漏杀形态（旧 /\bAR\b/ 全穿透）+ 旧口径对照组 + 防误杀保留组
const FIXTURE = [
  makeWork('1234567', 'a1', '国产 磁力狗 AR260612 第一场'), // 数字直连
  makeWork('1234568', 'a2', 'ar-0923 国产无码 完整未删减'), // 小写连字符
  makeWork('1234569', 'a3', '99AR 021 国产实拍'), // 前置数字段无分隔
  makeWork('1234570', 'a4', 'AR_012 国产'), // 下划线
  makeWork('1234571', 'a5', 'ＡＲ１２３４ 国产无码'), // 全角
  makeWork('1234572', 'a6', '2-AR-123 国产系列'), // 前置数字段带分隔
  makeWork('1234573', 'a7', 'AR-1234 国产无码系列'), // 对照组：旧口径已覆盖
  makeWork('1234574', 'a8', 'AAA-123 AR uncensored'), // 对照组：独立大写 AR 词
  makeWork('ZMAR-171', 'k1', 'ZMAR-171 まるっと！尾崎えりか （BOD）'), // 防误杀
  makeWork('START-636', 'k2', 'START-636 神木麗 専属デビュースタート'), // 防误杀
  makeWork('ARX-001', 'k3', 'ARX-001 4K'), // 防误杀
  makeWork('1234AR-56', 'k4', '1234AR-56 合集'), // 防误杀：≥4 位粘连
  makeWork('some-ar', 'k5', 'some ar film 2026'), // 防误杀：小写远端数字
];

// 应保留的 id（防误杀组）
const KEEP_IDS = ['ZMAR-171', 'START-636', 'ARX-001', '1234AR-56', 'some-ar'];
// 应排除的 AR 形态数（漏杀 6 + 对照 2）
const AR_KILLED = 8;

describe('NewWorksCollector AR 口径（云侧 matchARSeries 移植回归锁）', () => {
  let collector: NewWorksCollector;

  beforeEach(() => {
    vi.clearAllMocks();
    collector = new NewWorksCollector();
    vi.spyOn(collector as any, 'delay').mockResolvedValue(undefined);
    vi.spyOn(collector as any, 'parseActorWorksPage').mockResolvedValue(FIXTURE);
    vi.spyOn(collector as any, 'loadDetailInTab').mockResolvedValue(null);
    vi.mocked(newWorksGet).mockResolvedValue(null);
    vi.mocked(readActorPenetrationCache).mockResolvedValue({ status: 'miss' } as any);
  });

  it('checkActorNewWorks（applyGlobalFilters 链）：flag 开 → AR 全形态排除、合法番号保留', async () => {
    const works = await collector.checkActorNewWorks(SUB, makeConfig(true));
    expect(works.map((w) => w.id).sort()).toEqual([...KEEP_IDS].sort());
  });

  it('checkActorNewWorksDetailed（applyGlobalFiltersWithStats 链）：flag 开 → 计数入 ar、结果同上', async () => {
    const r = await collector.checkActorNewWorksDetailed(SUB, makeConfig(true));
    expect(r.works.map((w) => w.id).sort()).toEqual([...KEEP_IDS].sort());
    expect(r.filterBreakdown.ar).toBe(AR_KILLED);
  });

  it('flag 关 → 全形态保留（两条链）', async () => {
    const works = await collector.checkActorNewWorks(SUB, makeConfig(false));
    expect(works).toHaveLength(FIXTURE.length);
    const r = await collector.checkActorNewWorksDetailed(SUB, makeConfig(false));
    expect(r.works).toHaveLength(FIXTURE.length);
    expect(r.filterBreakdown.ar).toBe(0);
  });
});
