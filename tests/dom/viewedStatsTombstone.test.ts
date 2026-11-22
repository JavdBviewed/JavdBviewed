/**
 * BUG1/BUG2 回归（逻辑合并第 1 批）：
 * - BUG1：viewedStats 计数不得包含回收站墓碑（viewedDelete 只立 deletedAt、status 不变，
 *   旧实现 store.count()/idxStatus.count()/idxCreated.lowerBound 全部不过滤 → 首页统计虚高）。
 * - BUG2：viewedPage 主路径 total 必须与 items 同口径（过滤墓碑后的计数），深页翻页正确。
 *
 * 假 IDB：无 fake-indexeddb 依赖（先例 tests/extension/viewedRatingAdvancedQuery.test.ts、
 * tests/extension/siteDataMutation.test.ts 均为手搓内存 fake），此处按 viewedRecords 真实
 * schema（indexedDbConnection.ts:34-37,67-68,136-146）实现 count/index/openCursor/复合键范围。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeRecord = {
  id: string;
  title?: string;
  videoCode?: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  isFavorite?: boolean;
  favoriteIndexed?: number;
};

// ----- 最小 IDBKeyRange 语义（仅覆盖被测代码用到的 only/lowerBound/bound 闭区间） -----
type KeyVal = number | string;
type FakeRange = { lower: KeyVal[] | KeyVal; upper: KeyVal[] | KeyVal; openEnd: boolean };

(globalThis as any).IDBKeyRange = {
  only: (k: KeyVal | KeyVal[]) => ({ lower: toArr(k), upper: toArr(k), openEnd: false }),
  lowerBound: (l: KeyVal | KeyVal[]) => ({ lower: toArr(l), upper: [Number.MAX_SAFE_INTEGER], openEnd: false }),
  upperBound: (u: KeyVal | KeyVal[]) => ({ lower: [Number.MIN_SAFE_INTEGER], upper: toArr(u), openEnd: false }),
  bound: (l: KeyVal | KeyVal[], u: KeyVal | KeyVal[]) => ({ lower: toArr(l), upper: toArr(u), openEnd: false }),
};

function toArr(v: KeyVal | KeyVal[]): KeyVal[] {
  return Array.isArray(v) ? v : [v];
}

function asArr(v: KeyVal[] | KeyVal): KeyVal[] {
  return Array.isArray(v) ? v : [v];
}

function cmpKey(a: KeyVal, b: KeyVal): number {
  // IDB 键序近似：仅数字/字符串（本场景 status 为字符串、时间为数字，复合键逐位同型）
  if (typeof a === 'number' && typeof b === 'number') return a - b || 0;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function cmpKeyArr(a: KeyVal[], b: KeyVal[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = cmpKey(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

function inRange(key: KeyVal[], range: FakeRange | undefined): boolean {
  if (!range) return true;
  return cmpKeyArr(key, asArr(range.lower)) >= 0 && cmpKeyArr(key, asArr(range.upper)) <= 0;
}

function keyOf(record: FakeRecord, keyPath: string | string[]): KeyVal[] | null {
  const parts = Array.isArray(keyPath) ? keyPath : [keyPath];
  const out: KeyVal[] = [];
  for (const p of parts) {
    const v = (record as any)[p];
    // IDB：键缺失（undefined/null）的记录不进索引
    if (v === undefined || v === null) return null;
    out.push(typeof v === 'number' ? v : String(v));
  }
  return out;
}

function createCursor<T>(entries: T[]): Promise<any> {
  let i = 0;
  const next = (): any => {
    if (i >= entries.length) return null;
    const value = entries[i];
    return {
      value,
      continue: async () => {
        i += 1;
        return next();
      },
    };
  };
  return Promise.resolve(next());
}

const DAY = 24 * 60 * 60 * 1000;

function createStore(rows: FakeRecord[]) {
  const indexSpec: Record<string, string | string[]> = {
    by_status: 'status',
    by_updatedAt: 'updatedAt',
    by_createdAt: 'createdAt',
    by_status_updatedAt: ['status', 'updatedAt'],
    by_status_createdAt: ['status', 'createdAt'],
    by_favorite_updatedAt: ['favoriteIndexed', 'updatedAt'],
    by_favorite_createdAt: ['favoriteIndexed', 'createdAt'],
    by_status_favorite_updatedAt: ['status', 'favoriteIndexed', 'updatedAt'],
    by_status_favorite_createdAt: ['status', 'favoriteIndexed', 'createdAt'],
  };
  const index = (name: string) => {
    const keyPath = indexSpec[name];
    if (!keyPath) throw new Error(`fake index missing: ${name}`);
    const entries = rows
      .map((record) => ({ record, key: keyOf(record, keyPath) }))
      .filter((e) => e.key !== null)
      .sort((a, b) => cmpKeyArr(a.key as KeyVal[], b.key as KeyVal[]) || String(a.record.id).localeCompare(String(b.record.id)));
    return {
      count: async (range?: FakeRange) => entries.filter((e) => inRange(e.key as KeyVal[], range)).length,
      openCursor: async (range?: FakeRange, direction?: string) => {
        const list = entries.filter((e) => inRange(e.key as KeyVal[], range)).map((e) => e.record);
        return createCursor(direction === 'prev' ? list.slice().reverse() : list);
      },
    };
  };
  return {
    count: async () => rows.length, // 真实 IDB：含墓碑
    get: async (id: string) => rows.find((r) => r.id === id),
    put: async (v: FakeRecord) => {
      const i = rows.findIndex((r) => r.id === v.id);
      if (i >= 0) rows[i] = v;
      else rows.push(v);
      return v.id;
    },
    index,
    openCursor: async (_range?: FakeRange, direction?: string) => createCursor(direction === 'prev' ? rows.slice().reverse() : rows),
  };
}

function createFakeDB(rows: FakeRecord[]) {
  const store = createStore(rows);
  return {
    transaction: (_names: any, _mode?: any) => ({
      store,
      objectStore: () => store,
      done: Promise.resolve(),
    }),
    objectStoreNames: ['viewedRecords'],
  };
}

async function importViewed(rows: FakeRecord[]) {
  vi.resetModules();
  vi.doMock('../../apps/extension/src/platform/storage/indexedDbConnection', () => ({
    initDB: vi.fn(async () => createFakeDB(rows)),
    resetDBConnection: vi.fn(),
  }));
  return await import('../../apps/extension/src/platform/storage/indexedDb');
}

const LIVE: FakeRecord[] = [
  { id: 'A', videoCode: 'AAA-001', status: 'viewed', createdAt: Date.now() - DAY, updatedAt: Date.now() - DAY },
  { id: 'B', videoCode: 'BBB-002', status: 'browsed', createdAt: Date.now() - 2 * DAY, updatedAt: Date.now() - 2 * DAY },
  { id: 'C', videoCode: 'CCC-003', status: 'want', createdAt: Date.now() - 100 * DAY, updatedAt: Date.now() - 3 * DAY },
];
const TOMBSTONES: FakeRecord[] = [
  { id: 'D', videoCode: 'DDD-004', status: 'viewed', createdAt: Date.now() - DAY, updatedAt: Date.now() - DAY, deletedAt: Date.now() },
  { id: 'E', videoCode: 'EEE-005', status: 'want', createdAt: Date.now() - 200 * DAY, updatedAt: Date.now() - DAY, deletedAt: Date.now() },
];

describe('BUG1 viewedStats 不得计入回收站墓碑', () => {
  beforeEach(() => { vi.unstubAllGlobals(); });
  afterEach(() => {
    vi.doUnmock('../../apps/extension/src/platform/storage/indexedDbConnection');
    vi.resetModules();
  });

  it('total/byStatus/last7Days/last30Days 全部过滤 deletedAt', async () => {
    const { viewedStats } = await importViewed([...LIVE, ...TOMBSTONES]);
    const stats = await viewedStats();
    expect(stats.total).toBe(3); // 现状（红）：5 —— store.count() 含墓碑
    expect(stats.byStatus.viewed).toBe(1); // 现状（红）：2（墓碑 D status=viewed 仍计入）
    expect(stats.byStatus.browsed).toBe(1);
    expect(stats.byStatus.want).toBe(1); // 现状（红）：2（墓碑 E）
    expect(stats.last7Days).toBe(2); // 现状（红）：4 —— A/B 入窗 + 墓碑 D(1d)/E…lowerBound 不过滤 deletedAt
    expect(stats.last30Days).toBe(2); // A(1d)+B(2d)；C 的 createdAt=100d 不入 30 日窗；现状（红）：4（含墓碑 D/E）
  });

  it('纯存量库（无墓碑）统计口径不变', async () => {
    const { viewedStats } = await importViewed([...LIVE]);
    const stats = await viewedStats();
    expect(stats).toMatchObject({ total: 3, last7Days: 2, last30Days: 2 });
    expect(stats.byStatus).toMatchObject({ viewed: 1, browsed: 1, want: 1 });
  });
});

describe('BUG2 viewedPage 主路径 total 与 items 同口径', () => {
  afterEach(() => {
    vi.doUnmock('../../apps/extension/src/platform/storage/indexedDbConnection');
    vi.resetModules();
  });

  it('total 为过滤墓碑后的计数且窗口翻页正确（desc 序：A(1d) > B(2d) > C(3d)）', async () => {
    const rows: FakeRecord[] = [...LIVE, ...TOMBSTONES];
    const { viewedPage } = await importViewed(rows);
    const first = await viewedPage({ offset: 0, limit: 2 });
    expect(first.total).toBe(3); // 现状（红）：5 —— 主路径 store.count() 含墓碑
    expect(first.items.map((r: FakeRecord) => r.id)).toEqual(['A', 'B']);
    const second = await viewedPage({ offset: 2, limit: 2 });
    expect(second.total).toBe(3);
    expect(second.items.map((r: FakeRecord) => r.id)).toEqual(['C']);
  });

  it('status 过滤下 total 同样为过滤后口径', async () => {
    const rows: FakeRecord[] = [...LIVE, ...TOMBSTONES];
    const { viewedPage } = await importViewed(rows);
    const res = await viewedPage({ offset: 0, limit: 50, status: 'viewed' as any });
    expect(res.total).toBe(1); // 现状（红）：2 —— by_status_updatedAt count 含墓碑 D
    expect(res.items.map((r: FakeRecord) => r.id)).toEqual(['A']);
  });

  it('大库深页：5000+ 记录 offset 深翻正确且耗时可接受', async () => {
    const t0 = Date.now();
    const base = t0 - 200 * DAY;
    const rows: FakeRecord[] = [];
    for (let i = 0; i < 5200; i++) {
      rows.push({ id: `P${String(i).padStart(5, '0')}`, status: i % 7 === 0 ? 'viewed' : 'browsed', createdAt: base + i * 1000, updatedAt: base + i * 1000 });
    }
    for (let i = 0; i < 300; i++) {
      rows.push({ id: `T${i}`, status: 'viewed', createdAt: base + i, updatedAt: base + i, deletedAt: Date.now() });
    }
    const { viewedPage } = await importViewed(rows);
    // 深页：desc 序过滤后为 P5199…P0，offset 5150 → P49..P0（墓碑 T* 交错但不计入 total/窗口）
    const res = await viewedPage({ offset: 5150, limit: 50 });
    expect(res.total).toBe(5200); // 300 墓碑被过滤
    expect(res.items.length).toBe(50);
    expect(res.items[0].id).toBe(`P${String(49).padStart(5, '0')}`);
    expect(res.items[49].id).toBe(`P${String(0).padStart(5, '0')}`);
    expect(Date.now() - t0).toBeLessThan(8000); // 8s 消息超时预算内（对齐 dbClient 默认超时）
  });
});
