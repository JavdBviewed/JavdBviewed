/**
 * @file siteMovieEntityCount.test.ts
 * @description 3b 复检补格：countLocalSyncEntities 的 site_movie 工厂口径计数（混排/truncated/fail-open/耗时有界）
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';

const spies = vi.hoisted(() => ({
  openMultisiteDatabase: vi.fn(),
  // 旧库 count()：返回不含 site_movie 的固定表，聚焦新格
  initDB: vi.fn(async () => ({ count: async (_store: string) => 0 })),
}));

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/multisiteDatabase')>();
  return { ...actual, openMultisiteDatabase: spies.openMultisiteDatabase };
});
vi.mock('../../apps/extension/src/platform/storage/indexedDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/indexedDb')>();
  return { ...actual, initDB: spies.initDB };
});

function refFor(externalId: string): SiteMovieRef {
  return { siteId: 'javbus', kind: 'movie', externalId };
}

function row(externalId: string, overrides: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  return {
    key: siteMovieKey(refFor(externalId)),
    schemaVersion: 2,
    ref: refFor(externalId),
    status: 'viewed',
    updatedAt: 1000,
    bindingRevision: 1,
    ...overrides,
  } as SiteMovieRecord;
}

/** 假游标（对齐 idb tx.store.openCursor 的最小子集）。 */
function fakeCursor(rows: SiteMovieRecord[]) {
  let index = 0;
  return {
    async getCursor() {
      return rows.length ? {
        get value() { return rows[index]; },
        async continue() { index++; return index < rows.length ? this : null; },
      } : null;
    },
  };
}

function stubMovieStates(rows: SiteMovieRecord[]) {
  let txDone = false;
  const cursor = (() => {
    let i = 0;
    return async () => (rows.length === 0 ? null : {
      get value() { return rows[i]; },
      async continue() { i++; return i < rows.length ? this : null; },
    });
  })();
  let firstCall = true;
  spies.openMultisiteDatabase.mockResolvedValue({
    transaction: () => ({
      store: {
        openCursor: async () => {
          if (firstCall) { firstCall = false; return cursor(); }
          return null;
        },
      },
      get done() { return Promise.resolve().then(() => { txDone = true; }); },
    }),
  } as never);
  return () => txDone;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

describe('countLocalSyncEntities site_movie 格', () => {
  it('纯行/BIND/继承/脏行混排：只计工厂合格行', async () => {
    stubMovieStates([
      row('a'),
      row('bind', { legacyRecordId: 'ABC-1' }),           // BIND 行：已整条走 video，不双计
      row('inh', { legacyRecordId: 'ABC-2', inheritedAt: 9 }), // 3a 继承行：同上
      row('c'),
      { ...row('dirty'), key: '' } as SiteMovieRecord,     // 缺 key 脏行：null
      row('d'),
    ]);
    const { countLocalSyncEntities } = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const result = await countLocalSyncEntities();
    expect(result.byType.site_movie).toBe(3);
    expect(result.truncatedTypes ?? []).not.toContain('site_movie');
    expect(result.total).toBeGreaterThanOrEqual(3);
  });

  it('空库：byType 无 site_movie 键（add 零值不入表，旧口径不变）', async () => {
    stubMovieStates([]);
    const { countLocalSyncEntities } = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const result = await countLocalSyncEntities();
    expect('site_movie' in result.byType).toBe(false);
  });

  it('扫到上限＝truncatedTypes 如实标记且游标停在上限', async () => {
    const rows: SiteMovieRecord[] = [];
    for (let i = 0; i < 10; i++) rows.push(row(`id${i}`));
    stubMovieStates(rows);
    const mod = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    // 直接测导出的计数子函数：limit=6 截断语义
    const counted = await mod.countSiteMovieEntitiesForCount(6);
    expect(counted).toEqual({ matched: 6, scanned: 6, truncated: true });
    // 完整路径（默认上限 20000）不截断
    stubMovieStates(rows);
    const full = await mod.countSiteMovieEntitiesForCount();
    expect(full).toEqual({ matched: 10, scanned: 10, truncated: false });
  });

  it('异常＝fail-open：省略 site_movie 键，不阻断其余计数', async () => {
    spies.openMultisiteDatabase.mockRejectedValue(new Error('idb down'));
    spies.initDB.mockResolvedValue({
      count: async (store: string) => (store === 'viewedRecords' ? 7 : 0),
    } as never);
    const { countLocalSyncEntities } = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const result = await countLocalSyncEntities();
    expect('site_movie' in result.byType).toBe(false);
    expect(result.byType.video).toBe(7);
    expect(result.total).toBe(7);
    expect(result.truncatedTypes ?? []).toEqual([]);
  });

  it('游标中途抛错＝同样省略键（tx.abort 兜住不冒泡）', async () => {
    let calls = 0;
    spies.openMultisiteDatabase.mockResolvedValue({
      transaction: () => ({
        store: {
          openCursor: async () => ({
            get value() { return row('a'); },
            async continue() { calls++; if (calls === 2) throw new Error('cursor boom'); return this; },
          }),
        },
        done: Promise.resolve(),
      }),
    } as never);
    const { countLocalSyncEntities } = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const result = await countLocalSyncEntities();
    expect('site_movie' in result.byType).toBe(false);
  });

  it('耗时有界：满上限 20000 行工厂口径游标计数单次实测（假游标=每行一个 microtask，JS 侧成本下界）', async () => {
    const rows: SiteMovieRecord[] = [];
    for (let i = 0; i < 20000; i++) rows.push(row(`x${i}`, i % 4 === 0 ? { legacyRecordId: `ABC-${i}` } : {}));
    stubMovieStates(rows);
    const mod = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
    const t0 = performance.now();
    const counted = await mod.countSiteMovieEntitiesForCount();
    const ms = performance.now() - t0;
    console.log(`[siteMovieEntityCount] 20000 行假游标计数实测 ${ms.toFixed(1)}ms (matched=${counted.matched})`);
    expect(counted).toEqual({ matched: 15000, scanned: 20000, truncated: false });
    expect(ms).toBeLessThan(3000);
  });
});
