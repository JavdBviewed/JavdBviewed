/**
 * @file siteDataBackfillFlushOnDone.test.ts
 * @description 本地历史回填 done 出口的收尾补做用例：回填跑完就地推一次同步周期，
 * 让攒进 outbox 的来源观察当场出站，而不是等下一个闹钟。
 * 锁四件事：①done 之后恰好触发一次（不随批次数放大）；②补做排在 done 落盘之前
 * （读侧看见 done 就一定看见这批来源）；③paused / no-context / already-done / 抛错
 * 四条出口一次都不触发；④补做自身出错只留一次尝试，不重试、不排队定时器。
 * @module tests/extension
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 受控桩（顶层 collect 阶段一次成型，每个用例只换 holder 内容）：
 * 回填器只依赖 runtime 的三件套与写钩子的转换函数，这里全部接管，
 * 让扫描/入队/补做各自可编排，避免为一条触发断言拖整张真模块图。
 */
const boxes = vi.hoisted(() => {
  type Row = { key: string; value: Record<string, unknown> };
  type FakeCursor = { key: string; value: Record<string, unknown>; continue: () => Promise<FakeCursor | null> };
  const rows: { movieStates: Row[]; sourceHeads: Row[] } = { movieStates: [], sourceHeads: [] };
  const scan = {
    /** 有界游标扫描（按 store 名取当前行集）：range.lower 之后的键续扫。 */
    openCursor: async (store: 'movieStates' | 'sourceHeads', range?: { lower?: string; lowerOpen?: boolean }): Promise<FakeCursor | null> => {
      const keys = rows[store].filter(r => !range || typeof range.lower !== 'string' || (range.lowerOpen ? r.key > range.lower : r.key >= range.lower));
      let i = 0;
      const next = async (): Promise<FakeCursor | null> => {
        if (i >= keys.length) return null;
        const row = keys[i];
        return { key: row.key, value: row.value, continue: async () => { i += 1; return next(); } };
      };
      return next();
    },
  };
  return {
    rows,
    scan,
    /** 运行时上下文与 sender：null = 未接线（no-context 出口）。 */
    ctx: null as Record<string, unknown> | null,
    sender: null as { enqueueAction: (ops: unknown[][], pre: unknown[], caps: string[]) => Promise<unknown> } | null,
    /** 补做计权与可编排实现（抛出即模拟周期本身出错）。 */
    syncCycleCalls: 0,
    cycleImpl: null as null | (() => Promise<void>),
    /** 补做被调用那一刻已落盘的 done（顺序断言用）。 */
    doneAtFlush: 'unset' as unknown,
    enqueueError: null as null | Error,
    headResult: 'done' as 'done' | 'skipped-no-stream' | 'skipped-no-context',
    headHook: null as null | (() => void),
  };
});

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: async () => ({
    transaction: (store: string) => ({
      store: { openCursor: (range?: { lower?: string; lowerOpen?: boolean }) => boxes.scan.openCursor(store as 'movieStates' | 'sourceHeads', range) },
      done: Promise.resolve(),
    }),
  }),
}));

vi.mock('../../apps/extension/src/platform/storage/siteDataDatabase', () => ({
  // 去重层 (a)(b) 一律放行：本文件只关心触发点，不重复测回填自身的去重。
  getSiteDataRecord: async () => undefined,
  listSiteDataActions: async () => [],
}));

vi.mock('../../apps/extension/src/features/siteData/siteDataWriteHook', () => ({
  SITE_DATA_MAX_OPS_PER_ACTION: 16,
  workKeyArray: (ref: { siteId: string; kind: string; externalId: string }) => ['work', 1, ['site', 1, ref.siteId, ref.kind, ref.externalId]],
  discoveryStateReadOps: async (ref: { siteId: string; kind: string; externalId: string }, value: boolean) => ({
    op: 'set-discovery-state',
    workKey: ['work', 1, ['site', 1, ref.siteId, ref.kind, ref.externalId]],
    dimension: 'read',
    value,
    baseRevision: 0,
  }),
  noteSourceHeadCaptured: async () => {
    if (boxes.headHook) boxes.headHook();
    return boxes.headResult;
  },
}));

vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  peekSiteDataRuntimeContext: () => boxes.ctx,
  getSiteDataSenderForWrite: () => boxes.sender,
  runSiteDataSyncCycle: async () => {
    boxes.syncCycleCalls += 1;
    const raw = await chrome.storage.local.get('siteDataBackfillState_v1');
    const stored = raw?.['siteDataBackfillState_v1'] as { done?: boolean } | undefined;
    boxes.doneAtFlush = stored?.done ?? null;
    if (boxes.cycleImpl) await boxes.cycleImpl();
    return null;
  },
}));

const backfill = await import('../../apps/extension/src/features/siteData/localBackupBackfill');
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';

const ENDPOINT: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42',
  schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1',
};

function movieRow(externalId: string, status = 'viewed'): { key: string; value: Record<string, unknown> } {
  const ref = { siteId: 'javdb', kind: 'movie', externalId };
  return { key: JSON.stringify(ref), value: { key: JSON.stringify(ref), ref, status, schemaVersion: 1 } };
}

function headRow(externalId: string): { key: string; value: Record<string, unknown> } {
  const ref = { siteId: 'javdb', kind: 'movie', externalId };
  return { key: `head-${externalId}`, value: { key: `head-${externalId}`, ref, fields: { title: { value: 'T', coverage: 'complete' } } } };
}

async function readState(): Promise<Record<string, unknown> | null> {
  const raw = await chrome.storage.local.get(backfill.BACKFILL_STATE_KEY);
  const value = raw?.[backfill.BACKFILL_STATE_KEY] as Record<string, unknown> | undefined;
  return value ?? null;
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).IDBKeyRange = {
    lowerBound: (lower: string, lowerOpen?: boolean) => ({ lower, lowerOpen: !!lowerOpen }),
  };
});

beforeEach(async () => {
  boxes.rows.movieStates = [movieRow('AAA001'), movieRow('AAA002')];
  boxes.rows.sourceHeads = [headRow('AAA001')];
  boxes.ctx = { endpoint: ENDPOINT, capabilities: ['identity-proof-facts/1'], streamId: 'stream-1', updatedAt: 1 };
  boxes.sender = { enqueueAction: async () => {
    if (boxes.enqueueError) throw boxes.enqueueError;
    return { actionId: 'a1', seq: 1, kind: 'control' };
  } };
  boxes.syncCycleCalls = 0;
  boxes.cycleImpl = null;
  boxes.doneAtFlush = 'unset';
  boxes.enqueueError = null;
  boxes.headResult = 'done';
  boxes.headHook = null;
  backfill.__resetLocalBackupBackfillForTests();
  await chrome.storage.local.remove(backfill.BACKFILL_STATE_KEY);
});

describe('回填 done 出口的收尾补做', () => {
  it('done：补做恰好一次，且发生在 done 标记落盘之前', async () => {
    const result = await backfill.runLocalBackupBackfill({ batchSize: 1, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    expect(boxes.syncCycleCalls, 'done 之后应补做一次同步周期').toBe(1);
    // 顺序锁：补做被调用时落盘的 done 还是 false——读侧不可能先看见 done 再等来源。
    expect(boxes.doneAtFlush, '补做时 done 标记不得已落盘').toBe(false);
    const st = await readState();
    expect(st?.done).toBe(true);
  });

  it('批次数放大不影响触发次数（4 批扫描仍只补做一次）', async () => {
    boxes.rows.movieStates = Array.from({ length: 4 }, (_, i) => movieRow(`BBB00${i}`));
    const result = await backfill.runLocalBackupBackfill({ batchSize: 1, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    expect(boxes.syncCycleCalls, '补做次数应恒为 1，不随批次或 head 数放大').toBe(1);
  });

  it('补做自身抛错：done 照常落盘，只留一次尝试，不重试也不排队定时器', async () => {
    const timersBefore = vi.getTimerCount();
    boxes.cycleImpl = async () => { throw new Error('cycle-boom'); };
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    expect((await readState())?.done).toBe(true);
    expect(boxes.syncCycleCalls).toBe(1);
    // 推进一个远超闹钟周期的窗口：没有任何排队重试被放出来。
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(boxes.syncCycleCalls, '补做失败不得留下重试队列').toBe(1);
    expect(vi.getTimerCount(), '补做不得新建定时器').toBe(timersBefore);
  });

  it('head 收尾前上下文被清掉（登出竞态）：仍只补做一次，不在这里另判一次也不抛', async () => {
    boxes.headHook = () => { boxes.ctx = null; };
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('done');
    // 上下文缺位交由同步周期自身的 resolveEndpoint 早退兜住（未配置云 = 零网络请求），
    // 这里不再另判一次：加了守卫就等于把「回填跑完但来源没上来」留在登出竞态这个边角。
    expect(boxes.syncCycleCalls, '补做次数与上下文在不在无关，恒为一次').toBe(1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(boxes.syncCycleCalls, '缺上下文的那一次尝试不许引出重试').toBe(1);
    expect((await readState())?.done).toBe(true);
  });
});

describe('四条非 done 出口一次都不触发', () => {
  it('容量中断（paused=capacity）：不补做、不落 done', async () => {
    const error = new Error('outbox 已满') as Error & { code: string };
    error.code = 'outbox-capacity';
    boxes.enqueueError = error;
    const result = await backfill.runLocalBackupBackfill({ batchSize: 1, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('paused');
    expect(boxes.syncCycleCalls).toBe(0);
    expect((await readState())?.done).toBe(false);
  });

  it('stream 挂起（paused=stream）：不补做、不落 done', async () => {
    boxes.headResult = 'skipped-no-stream';
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result.status).toBe('paused');
    expect((result as { paused: string }).paused).toBe('stream');
    expect(boxes.syncCycleCalls).toBe(0);
    expect((await readState())?.done).toBe(false);
  });

  it('未接线（no-context）：零副作用、零触发', async () => {
    boxes.ctx = null;
    boxes.sender = null;
    const result = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(result).toEqual({ status: 'no-context' });
    expect(boxes.syncCycleCalls).toBe(0);
    expect(await readState()).toBeNull();
  });

  it('扫描抛非容量错误：异常照常冒泡给调用方，不补做', async () => {
    boxes.enqueueError = new Error('db-locked');
    await expect(backfill.runLocalBackupBackfill({ batchSize: 1, yieldToEventLoop: async () => {} })).rejects.toThrow('db-locked');
    expect(boxes.syncCycleCalls).toBe(0);
    expect(await readState(), '抛错路径不得写出完成标记').toBeNull();
  });

  it('已完成的二轮调用（already-done）：不再补做', async () => {
    expect((await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} })).status).toBe('done');
    expect(boxes.syncCycleCalls).toBe(1);
    backfill.__resetLocalBackupBackfillForTests(); // 模拟 SW 重启后再被闹钟触发
    const second = await backfill.runLocalBackupBackfill({ batchSize: 10, yieldToEventLoop: async () => {} });
    expect(second.status).toBe('already-done');
    expect(boxes.syncCycleCalls, 'done 已落盘后的重入不该再补做').toBe(1);
  });
});
