/**
 * @file siteDataDropCounters.test.ts
 * @description 丢弃计数落盘改造：跨模块实例可见、取走清零、写失败不丢增量、键闭集、文案无业务标识
 * @module tests/extension
 *
 * 判据来历（工单 2026-11-25-ticket-site-data-write-hook-silent-drop 12:1x 反证节）：
 * 上一版计数只在内存，真机出现「丢弃确实发生、周期也在跑、聚合 WARN 一条没出」——
 * 内存态按 JS 上下文/模块实例隔离，写路径记在 A 实例、周期在 B 实例取到空表。
 * 本文件的第 2 条就是那条事故的单元测试等价物：不 resetModules 它就红。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock } from '../setup/chrome';

const KEY = 'site_data_drop_counters_v1';

async function loadStore() {
  return import('../../apps/extension/src/features/siteData/siteDataDropCounters');
}

/** 让排队的落盘写完：桩里的 storage 回调是同步的，只需把微任务排空（本套用了假定时器，别靠 setTimeout）。 */
async function settle(rounds: number = 60): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

describe('siteDataDropCounters（落盘版）', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('本上下文记一次即可同步读回（旧调用点语义不变）', async () => {
    const store = await loadStore();
    store.recordSiteDataDrop('no-context');
    const snap = store.peekSiteDataDrops();
    expect(snap.total).toBe(1);
    expect(snap.byReason['no-context']).toBe(1);
  });

  it('增量落进共享存储：换一个模块实例仍读得到（内存版做不到，这条即真机事故的判据）', async () => {
    const first = await loadStore();
    first.recordSiteDataDrop('no-context', 2);
    first.recordSiteDataDrop('kind-not-movie');
    await settle();
    // 存储里确实有东西（不是只活在内存）
    expect(getChromeStorageSnapshot()[KEY]).toMatchObject({ 'no-context': 2, 'kind-not-movie': 1 });

    vi.resetModules();
    const second = await loadStore(); // 全新实例：自身 committed/pending 皆空
    expect(second.peekSiteDataDrops().total).toBe(0); // 本上下文视角确实为空
    const shared = await second.peekSiteDataDropsShared();
    expect(shared.total).toBe(3); // 但全上下文视角看见前一个实例记的
    expect(shared.byReason['no-context']).toBe(2);
  });

  it('takeSiteDataDrops 取走即清零共享存储（一条日志只覆盖一个周期窗口）', async () => {
    const store = await loadStore();
    store.recordSiteDataDrop('enqueue-threw');
    const taken = await store.takeSiteDataDrops();
    expect(taken.total).toBe(1);
    expect(await store.peekSiteDataDropsShared()).toMatchObject({ total: 0 });
    expect(getChromeStorageSnapshot()[KEY]).toEqual({});
    expect((await store.takeSiteDataDrops()).total).toBe(0);
  });

  it('写存储失败时增量留在本上下文，不静默丢失（宁多记不漏记）', async () => {
    const store = await loadStore();
    const chromeAny = (globalThis as any).chrome;
    const realSet = chromeAny.storage.local.set;
    let failNext = true;
    chromeAny.storage.local.set = (payload: any, cb?: () => void) => {
      if (failNext) {
        failNext = false;
        chromeAny.runtime.lastError = { message: 'quota' };
        cb?.();
        delete chromeAny.runtime.lastError;
        return;
      }
      return realSet(payload, cb);
    };
    store.recordSiteDataDrop('no-sender');
    await settle();
    expect(store.peekSiteDataDrops().byReason['no-sender']).toBe(1); // 首次写失败也看得见
    store.recordSiteDataDrop('no-sender');
    await settle();
    const shared = await store.peekSiteDataDropsShared();
    expect(shared.byReason['no-sender']).toBe(2); // 重试后两条都在
    chromeAny.storage.local.set = realSet;
  });

  it('非闭集键与非法计数不进存储（防自由文本撑爆基数）', async () => {
    const store = await loadStore();
    store.recordSiteDataDrop('unexpected-reason' as any);
    store.recordSiteDataDrop('null-op', -5);
    await settle();
    const persisted = getChromeStorageSnapshot()[KEY];
    expect(Object.keys(persisted).sort()).toEqual(['null-op']);
    const snap = await store.peekSiteDataDropsShared();
    expect(snap.total).toBe(1); // 非法 count 按 1 计
  });

  it('聚合文案不含番号形状与站点标识', async () => {
    const store = await loadStore();
    store.recordSiteDataDrop('no-context', 3);
    const text = store.formatSiteDataDrops(store.peekSiteDataDrops());
    expect(text).toContain('丢弃 3 条待上云变更');
    expect(text).not.toMatch(/javbus|javdb/i);
    expect(text).not.toMatch(/[A-Za-z]{3,}\d{3,}/); // 番号/键的形状
  });
});
