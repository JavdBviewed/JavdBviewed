/**
 * @file siteDataReplay.test.ts
 * @description 冷窗口丢弃的「待补做」名单与补做语义（工单 2026-11-25-ticket-site-data-cold-window-drop §5 后半）
 * @module tests/extension
 *
 * 判据来历：焐热改造只缩短窗口、不消除窗口——SW 冷启到首个周期之间、以及空闲休眠到下次闹钟之间
 * 被 `no-context` 丢掉的标记，此前永不补做（只留计数）。本文件钉的是「补做用的是**当前真值**、
 * 放得回、不重复丢」这套语义，而不是日志文案。
 *
 * 手法：假 chrome.storage 桩（同 siteDataDropCounters.test.ts）+ mock 掉 runtime 与 siteDataDatabase，
 * 用 stub sender 直接断言 enqueueAction 收到的 op 批次——本文件不测 IDB 落库形状（那边由
 * siteDataWriteHook.test.ts 用真 sender 钉）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock } from '../setup/chrome';

const runtimeBox = vi.hoisted(() => ({
  current: null as unknown,
  sender: null as unknown,
  registered: null as null | (() => Promise<number>),
}));

vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  peekSiteDataRuntimeContext: () => runtimeBox.current,
  getSiteDataSenderForWrite: () => runtimeBox.sender,
  warmSiteDataRuntime: () => Promise.resolve(null),
  registerSiteDataReplayFlush: (fn: (() => Promise<number>) | null) => { runtimeBox.registered = fn as never; },
}));

// discoveryStateReadOps 会读本地记录算 baseRevision；本文件只关心补做语义，钉成 0 即可。
vi.mock('../../apps/extension/src/platform/storage/siteDataDatabase', () => ({
  getSiteDataRecord: async () => undefined,
}));

const queue = await import('../../apps/extension/src/features/siteData/siteDataReplayQueue');
const hook = await import('../../apps/extension/src/features/siteData/siteDataWriteHook');

const REF = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC123' };
const REF2 = { siteId: 'javbus', kind: 'movie' as const, externalId: 'DEF456' };

function setContext(capabilities: string[] = []) {
  runtimeBox.current = {
    endpoint: { canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42', schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1' },
    capabilities,
    streamId: '0123456789abcdef0123456789abcdef',
    updatedAt: Date.now(),
  };
}

function stubSender(impl?: (ops: unknown[]) => Promise<void>) {
  const enqueueAction = vi.fn(async (ops: unknown[]) => { if (impl) await impl(ops); });
  runtimeBox.sender = { enqueueAction };
  return enqueueAction;
}

async function settle(rounds: number = 60): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

beforeEach(() => {
  resetChromeMock();
  vi.clearAllMocks();
  runtimeBox.current = null;
  runtimeBox.sender = null;
  runtimeBox.registered = null;
  queue.resetSiteDataReplay();
});

describe('siteDataReplayQueue 名单本体', () => {
  it('同一引用重复登记只留一条，并更新为较新时刻', async () => {
    queue.markSiteDataReplay(REF);
    queue.markSiteDataReplay(REF);
    await settle();
    expect(await queue.peekSiteDataReplayCount()).toBe(1);
    const taken = await queue.takeSiteDataReplay();
    expect(taken).toEqual([REF]);
    expect(await queue.peekSiteDataReplayCount()).toBe(0);
  });

  it('落进共享存储：换一个读取路径仍看得见（内存版做不到）', async () => {
    queue.markSiteDataReplay(REF);
    await settle();
    // 桩里只有 chrome.storage.local，getChromeStorageSnapshot() 返回扁平 state
    const dump = JSON.stringify(getChromeStorageSnapshot());
    expect(dump).toContain('site_data_replay_v1');
    expect(dump).toContain('ABC123');
  });

  it('超过上限按 FIFO 挤掉最早登记的', async () => {
    for (let i = 0; i < queue.SITE_DATA_REPLAY_MAX_REFS + 5; i += 1) {
      queue.markSiteDataReplay({ siteId: 'javbus', kind: 'movie', externalId: `CODE${i}` });
    }
    await settle();
    const taken = await queue.takeSiteDataReplay();
    expect(taken).toHaveLength(queue.SITE_DATA_REPLAY_MAX_REFS);
    expect(taken[0].externalId).toBe('CODE5');
    expect(taken.some(r => r.externalId === 'CODE0')).toBe(false);
  });

  it('放回（requeue）与既有名单合并且不去重失败', async () => {
    queue.markSiteDataReplay(REF);
    await queue.requeueSiteDataReplay([REF2, REF]);
    const count = await queue.peekSiteDataReplayCount();
    expect(count).toBe(2);
  });
});

describe('写钩子在丢弃时就登记补做', () => {
  it('no-context：既计一次丢弃，也登记待补做', async () => {
    runtimeBox.current = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: { status: 'browsed' } as never, next: { status: 'viewed' } as never });
    expect(await queue.peekSiteDataReplayCount()).toBe(1);
  });

  it('no-sender：登记待补做（上下文在但发送器没就绪）', async () => {
    setContext();
    runtimeBox.sender = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: { status: 'browsed' } as never, next: { status: 'viewed' } as never });
    expect(await queue.peekSiteDataReplayCount()).toBe(1);
  });

  it('enqueue-threw：登记待补做并原样上抛（调用方 fire-and-forget 语义不变）', async () => {
    setContext();
    stubSender(async () => { throw new Error('outbox-boom'); });
    await expect(hook.noteSiteMovieStateChange({ ref: REF, previous: { status: 'browsed' } as never, next: { status: 'viewed' } as never }))
      .rejects.toThrow('outbox-boom');
    expect(await queue.peekSiteDataReplayCount()).toBe(1);
  });

  it('同值重写与 movie 之外的引用都不登记（前者没丢东西，后者补不出 op）', async () => {
    setContext();
    stubSender();
    await hook.noteSiteMovieStateChange({ ref: REF, previous: { status: 'viewed' } as never, next: { status: 'viewed' } as never });
    await hook.noteSiteMovieStateChange({ ref: { ...REF, kind: 'actor' as never }, previous: { status: 'browsed' } as never, next: { status: 'viewed' } as never });
    expect(await queue.peekSiteDataReplayCount()).toBe(0);
  });
});

describe('flushSiteDataReplay 用当前真值补做', () => {
  it('读到的当前状态决定 value：viewed→true、want→false（不回放旧值）', async () => {
    setContext();
    const enqueueAction = stubSender();
    const statuses: Record<string, string> = { ABC123: 'viewed', DEF456: 'want' };
    queue.markSiteDataReplay(REF);
    queue.markSiteDataReplay(REF2);
    const n = await hook.flushSiteDataReplay(async (ref) => ({ status: statuses[ref.externalId] } as never));
    expect(n).toBe(2);
    const ops = enqueueAction.mock.calls[0][0] as { workKey: unknown[]; value: boolean }[];
    expect(ops.map(op => op.value)).toEqual([true, false]);
    expect(await queue.peekSiteDataReplayCount()).toBe(0);
  });

  it('本机已删除或非 movie 引用不补做', async () => {
    setContext();
    const enqueueAction = stubSender();
    queue.markSiteDataReplay(REF);
    const n = await hook.flushSiteDataReplay(async () => undefined);
    expect(n).toBe(0);
    expect(enqueueAction).not.toHaveBeenCalled();
  });

  it('上下文没焐热：名单原样放回，本轮不补（下一轮继续）', async () => {
    runtimeBox.current = null;
    runtimeBox.sender = null;
    queue.markSiteDataReplay(REF);
    const n = await hook.flushSiteDataReplay(async () => ({ status: 'viewed' } as never));
    expect(n).toBe(0);
    expect(await queue.peekSiteDataReplayCount()).toBe(1);
  });

  it('超过单批上限分批入队；某批失败时把未入队的放回名单', async () => {
    setContext();
    const calls: number[] = [];
    const enqueueAction = stubSender(async (ops) => {
      calls.push(ops.length);
      if (calls.length === 2) throw new Error('second-chunk-boom'); // 第二批失败
    });
    const refs = Array.from({ length: hook.SITE_DATA_MAX_OPS_PER_ACTION * 2 }, (_, i) => ({
      siteId: 'javbus', kind: 'movie' as const, externalId: `CODE${i}`,
    }));
    for (const ref of refs) queue.markSiteDataReplay(ref);
    const n = await hook.flushSiteDataReplay(async () => ({ status: 'viewed' } as never));
    expect(calls[0]).toBe(hook.SITE_DATA_MAX_OPS_PER_ACTION); // 首批满 16 条
    expect(n).toBe(hook.SITE_DATA_MAX_OPS_PER_ACTION);        // 只算真正入队的
    expect(await queue.peekSiteDataReplayCount()).toBe(hook.SITE_DATA_MAX_OPS_PER_ACTION); // 剩下的放回等下轮
    expect(enqueueAction).toHaveBeenCalledTimes(2);
  });

  it('装配口把实现登记进 runtime 的槽位（真机上周期才调得到）', async () => {
    hook.installSiteDataReplayFlush(async () => undefined);
    expect(typeof runtimeBox.registered).toBe('function');
  });
});
