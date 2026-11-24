/**
 * @file siteMovieEntityBackfill.test.ts
 * @description 3b：site_movie 实体回填器（deps 注入）＝分批推进/断点续跑/done 零副作用/空库/无会话/legacy 跳过/入队失败重放
 * @module tests/extension
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import {
  runSiteMovieEntityBackfill,
  readSiteMovieEntityBackfillState,
  __resetSiteMovieEntityBackfillForTests,
  SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY,
  SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT,
  type SiteMovieEntityBackfillDeps,
  type SiteMovieEntityScanPage,
} from '../../apps/extension/src/features/siteData/siteMovieEntityBackfill';

function refFor(externalId: string): SiteMovieRef {
  return { siteId: 'javbus', kind: 'movie', externalId };
}

function row(externalId: string, overrides: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  const ref = refFor(externalId);
  return {
    key: siteMovieKey(ref),
    schemaVersion: 2,
    ref,
    status: 'viewed',
    updatedAt: 1000,
    bindingRevision: 1,
    ...overrides,
  } as SiteMovieRecord;
}

const microYield = () => Promise.resolve();

function presetState(state: Record<string, unknown>): Promise<void> {
  return chrome.storage.local.set({ [SITE_MOVIE_ENTITY_BACKFILL_STATE_KEY]: state });
}

describe('siteMovieEntityBackfill', () => {
  afterEach(() => {
    __resetSiteMovieEntityBackfillForTests();
  });

  it('分批推进：游标逐批持久化，批 limit 生效，ended 后 done', async () => {
    const scan = vi.fn(async (after: string | null): Promise<SiteMovieEntityScanPage> => {
      if (after === null) return { rows: [row('a'), row('b')], lastKey: siteMovieKey(refFor('b')), ended: false };
      return { rows: [row('c')], lastKey: siteMovieKey(refFor('c')), ended: true };
    });
    const enqueue = vi.fn(async () => undefined);
    const result = await runSiteMovieEntityBackfill({
      batchSize: 2, yieldToEventLoop: microYield, scan, enqueue,
      canEnqueue: async () => true, now: () => 777,
    } as SiteMovieEntityBackfillDeps);
    expect(result.status).toBe('done');
    expect(scan).toHaveBeenNthCalledWith(1, null, 2);
    expect(scan).toHaveBeenNthCalledWith(2, siteMovieKey(refFor('b')), 2);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue.mock.calls[0][0]).toHaveLength(2);
    expect(enqueue.mock.calls[0][0][0].type).toBe('site_movie');
    const state = await readSiteMovieEntityBackfillState();
    expect(state).toMatchObject({ version: 1, done: true, cursor: null, startedAt: 777, finishedAt: 777 });
    expect(state!.counts).toEqual({ scanned: 3, enqueued: 3, skipped: 0 });
  });

  it('batchSize 超上限时钳到 500', async () => {
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => ({ rows: [], lastKey: null, ended: true }));
    await runSiteMovieEntityBackfill({ batchSize: 99999, scan, enqueue: async () => {}, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(scan).toHaveBeenCalledWith(null, SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT);
  });

  it('断点续跑：从已存游标继续，counts 累计', async () => {
    const cursor = siteMovieKey(refFor('b'));
    await presetState({
      version: 1, done: false, cursor, counts: { scanned: 2, enqueued: 2, skipped: 1 }, startedAt: 1, finishedAt: null,
    });
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => ({ rows: [row('c')], lastKey: siteMovieKey(refFor('c')), ended: true }));
    const result = await runSiteMovieEntityBackfill({ scan, enqueue: async () => {}, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(scan).toHaveBeenCalledWith(cursor, SITE_MOVIE_ENTITY_BACKFILL_BATCH_LIMIT);
    expect(result.status).toBe('done');
    expect(result.counts).toEqual({ scanned: 3, enqueued: 3, skipped: 1 });
  });

  it('done 后二次触发零副作用', async () => {
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => ({ rows: [row('a')], lastKey: siteMovieKey(refFor('a')), ended: true }));
    const enqueue = vi.fn(async () => undefined);
    await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    scan.mockClear(); enqueue.mockClear();
    const second = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(second.status).toBe('already-done');
    expect(scan).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('movieStates 为空：done 且零入队', async () => {
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => ({ rows: [], lastKey: null, ended: true }));
    const enqueue = vi.fn(async () => undefined);
    const result = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(result.status).toBe('done');
    expect(enqueue).not.toHaveBeenCalled();
    expect(result.counts).toEqual({ scanned: 0, enqueued: 0, skipped: 0 });
  });

  it('无会话＝no-session 且零副作用（不写断点态、不扫描）', async () => {
    const scan = vi.fn();
    const enqueue = vi.fn();
    const result = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => false, yieldToEventLoop: microYield });
    expect(result.status).toBe('no-session');
    expect(scan).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(await readSiteMovieEntityBackfillState()).toBeNull();
  });

  it('legacyRecordId 行由工厂过滤＝skipped 计数、不入队', async () => {
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => ({
      rows: [row('a', { legacyRecordId: 'ABC-1' }), row('b')], lastKey: siteMovieKey(refFor('b')), ended: true,
    }));
    const enqueue = vi.fn(async () => undefined);
    const result = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(result.counts).toEqual({ scanned: 2, enqueued: 1, skipped: 1 });
    expect(enqueue.mock.calls[0][0].map((e: { id: string }) => e.id)).toEqual([siteMovieKey(refFor('b'))]);
  });

  it('enqueue 抛＝paused，游标停在上一成功批并重放', async () => {
    let fail = true;
    let enqueueCalls = 0;
    const scan = vi.fn(async (after: string | null): Promise<SiteMovieEntityScanPage> => {
      if (after === null) return { rows: [row('a')], lastKey: siteMovieKey(refFor('a')), ended: false };
      if (after === siteMovieKey(refFor('a'))) return { rows: [row('b')], lastKey: siteMovieKey(refFor('b')), ended: false };
      return { rows: [row('c')], lastKey: siteMovieKey(refFor('c')), ended: true };
    });
    const enqueue = vi.fn(async () => { enqueueCalls++; if (fail && enqueueCalls === 2) throw new Error('boom'); });
    const first = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(first.status).toBe('paused');
    const state = await readSiteMovieEntityBackfillState();
    expect(state!.done).toBe(false);
    expect(state!.cursor).toBe(siteMovieKey(refFor('a'))); // 只推进了成功的批一
    expect(state!.counts).toEqual({ scanned: 1, enqueued: 1, skipped: 0 });
    fail = false;
    const second = await runSiteMovieEntityBackfill({ scan, enqueue, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(second.status).toBe('done');
    // 重放：第二次运行首个 scan 必须等于失败批的起点游标
    expect(scan.mock.calls[2][0]).toBe(siteMovieKey(refFor('a')));
    expect(second.counts).toEqual({ scanned: 3, enqueued: 3, skipped: 0 });
  });

  it('scan 抛＝paused 且游标不推进', async () => {
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => { throw new Error('idb down'); });
    const result = await runSiteMovieEntityBackfill({ scan, enqueue: async () => {}, canEnqueue: async () => true, yieldToEventLoop: microYield });
    expect(result.status).toBe('paused');
    expect(await readSiteMovieEntityBackfillState()).toBeNull(); // 尚未成功写过任何批
  });

  it('inFlight 单例：并发触发复用同一运行', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const scan = vi.fn(async (): Promise<SiteMovieEntityScanPage> => { await gate; return { rows: [], lastKey: null, ended: true }; });
    const deps = { scan, enqueue: async () => {}, canEnqueue: async () => true, yieldToEventLoop: microYield };
    const a = runSiteMovieEntityBackfill(deps);
    const b = runSiteMovieEntityBackfill(deps);
    release();
    expect(await a).toBe(await b);
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
