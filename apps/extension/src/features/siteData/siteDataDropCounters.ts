/**
 * @file siteDataDropCounters.ts
 * @description 站点数据写钩子的「丢弃计数」：把本来静默 return 的六类不入队情形记成可观测数字。
 *
 * 为什么要有这个模块（工单 2026-11-25-ticket-site-data-write-hook-silent-drop）：
 *  - 写钩子是 fire-and-forget，六种失败在生产上完全同形、零痕迹；上次排查「云侧为什么没有记录」
 *    时，只能靠临时插诊断件才能分辨是哪一条断的。
 *  - 计数**绝不含任何业务标识**（番号/键/站点条目 id 都不进），也不每写一条刷一行日志。
 *  - 独立模块的原因：siteDataWriteHook 依赖 siteDataRuntime，若让 runtime 反向 import 钩子会成环。
 *
 * 为什么改成落盘（同工单 12:1x 反证节）：
 *  - 上一版只放内存，真机实测「冷窗口丢弃确实发生、周期也确实在跑，但聚合 WARN 一条没出」。
 *    内存态天然按 JS 上下文/模块实例隔离：写路径记在 A 实例，周期在 B 实例取到空表。
 *  - 现在增量写进 `chrome.storage.session`（同 Profile 内扩展上下文共享，不落盘、浏览器重启即清），
 *    会话存储不可用时退回 `chrome.storage.local`，两者都不可用时退回内存（单测/非扩展环境）。
 *  - 已知代价（可接受，属诊断仪表不是账本）：跨上下文并发读改写可能丢少量增量；
 *    周期清零时另一上下文若有尚未落盘的增量，那部分会被清掉。
 * @module features/siteData
 */

/** 计数键闭集：新增键必须同时在这里登记，避免把自由文本变成无界基数。 */
export const SITE_DATA_DROP_REASONS = [
  'no-context',      // 运行时上下文还没建立（登录/能力协商之前）
  'kind-not-movie',  // 非 movie 引用：v1 协议没有对应 op，属已知协议缺口
  'null-op',         // 能构造上下文但 op 构造返回空
  'no-sender',       // 发送器未就绪（与 no-context 分开，便于定位是接线还是时序）
  'no-stream',       // 生产者流未注册：observe 挂起
  'enqueue-threw',   // 入队抛错（outbox 容量 / 端点缺失等）
] as const;

export type SiteDataDropReason = typeof SITE_DATA_DROP_REASONS[number];

export interface SiteDataDropSnapshot {
  total: number;
  byReason: Partial<Record<SiteDataDropReason, number>>;
}

/** 共享存储里的键；值是「已落盘的累计增量」，读取方据此跨上下文合并。 */
export const SITE_DATA_DROP_STORAGE_KEY = 'site_data_drop_counters_v1';

type Counts = Partial<Record<SiteDataDropReason, number>>;

/**
 * 本上下文两份账：
 *  - committed：本上下文记过的全部增量（内存即权威，记一下就立刻可见，不等落盘）；
 *  - pending：还没合进共享存储的部分（写失败会放回，重试时不重复计入 committed）。
 * 之前把 committed 当成「已落盘」用，导致落盘在飞的瞬间 peek 读到 0——诊断仪表不能有这么窄的空窗。
 */
let committed: Counts = {};
let pending: Counts = {};
/** 落盘串行队列：同上下文内的读改写必须排队，否则自己的增量也会互相盖掉。 */
let queue: Promise<void> = Promise.resolve();

function storageArea(): { area: chrome.storage.StorageArea; kind: 'session' | 'local' } | null {
  const chromeAny = (globalThis as { chrome?: any }).chrome;
  if (chromeAny?.storage?.session?.get && chromeAny?.storage?.session?.set) {
    return { area: chromeAny.storage.session, kind: 'session' };
  }
  if (chromeAny?.storage?.local?.get && chromeAny?.storage?.local?.set) {
    return { area: chromeAny.storage.local, kind: 'local' };
  }
  return null;
}

function normalize(raw: unknown): Counts {
  const out: Counts = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const reason of SITE_DATA_DROP_REASONS) {
    const value = (raw as Counts)[reason];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[reason] = Math.floor(value);
  }
  return out;
}

/** 读共享存储里其他上下文已写下的增量（不含本上下文未落盘的 pending）。 */
export async function persistedSiteDataDrops(): Promise<SiteDataDropSnapshot> {
  const found = storageArea();
  if (!found) return snapshotOf(committed);
  try {
    const raw = await new Promise<Record<string, unknown>>((resolve, reject) => {
      found.area.get([SITE_DATA_DROP_STORAGE_KEY], (items: Record<string, unknown>) => {
        const err = (globalThis as { chrome?: any }).chrome?.runtime?.lastError;
        if (err) reject(new Error(String(err))); else resolve(items || {});
      });
    });
    return snapshotOf(normalize(raw[SITE_DATA_DROP_STORAGE_KEY]));
  } catch {
    return snapshotOf(committed); // 存储读失败不让诊断把业务写链带崩
  }
}

function snapshotOf(counts: Counts): SiteDataDropSnapshot {
  const byReason: Counts = {};
  let total = 0;
  for (const reason of SITE_DATA_DROP_REASONS) {
    const value = counts[reason] ?? 0;
    if (value > 0) { byReason[reason] = value; total += value; }
  }
  return { total, byReason };
}

/** 本上下文视角（同步）：记一下就可见，不等落盘。 */
export function peekSiteDataDrops(): SiteDataDropSnapshot {
  return snapshotOf(committed);
}

/** 全上下文视角（异步）：共享存储与本上下文内存取大（避免自己记的数被别人的快照盖掉）。诊断口用这个。 */
export async function peekSiteDataDropsShared(): Promise<SiteDataDropSnapshot> {
  await queue;
  const persisted = await persistedSiteDataDrops();
  const merged: Counts = { ...persisted.byReason };
  for (const reason of SITE_DATA_DROP_REASONS) {
    merged[reason] = Math.max(merged[reason] ?? 0, committed[reason] ?? 0);
  }
  return snapshotOf(merged);
}

function add(target: Counts, reason: SiteDataDropReason, step: number): void {
  target[reason] = (target[reason] ?? 0) + step;
}

function schedulePersist(): void {
  queue = queue.then(async () => {
    const found = storageArea();
    if (!found) { // 没有可用存储：增量直接算已确认，退回纯内存语义
      for (const reason of SITE_DATA_DROP_REASONS) {
        if (pending[reason]) { committed[reason] = (committed[reason] ?? 0) + pending[reason]; }
      }
      pending = {};
      return;
    }
    const deltas = pending;
    pending = {};
    try {
      const persisted = await persistedSiteDataDrops();
      const next: Counts = { ...persisted.byReason };
      for (const reason of SITE_DATA_DROP_REASONS) {
        if (deltas[reason]) add(next, reason, deltas[reason]!);
      }
      await new Promise<void>((resolve, reject) => {
        found.area.set({ [SITE_DATA_DROP_STORAGE_KEY]: next }, () => {
          const err = (globalThis as { chrome?: any }).chrome?.runtime?.lastError;
          if (err) reject(new Error(String(err))); else resolve();
        });
      });
    } catch {
      // 写失败：把增量放回 pending，等下一次落盘重试（宁多记不漏记）
      for (const reason of SITE_DATA_DROP_REASONS) {
        if (deltas[reason]) add(pending, reason, deltas[reason]!);
      }
    }
  });
}

/** 记一次丢弃。count 只接受正整数，非法值按 1 处理（宁多记不漏记）。同步返回，落盘排队。 */
export function recordSiteDataDrop(reason: SiteDataDropReason, count: number = 1): void {
  const step = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
  add(committed, reason, step); // 内存先记，同步可见
  add(pending, reason, step);   // 再排队合进共享存储，供其他上下文看见
  schedulePersist();
}

/**
 * 周期末尾收口：先把本上下文增量落盘，再读全上下文的累计，然后**清空共享存储与本上下文镜像**。
 * 返回的快照就是这一周期窗口内所有上下文记录的丢弃数；取走即清零，保证一条日志只覆盖一个窗口。
 */
export async function takeSiteDataDrops(): Promise<SiteDataDropSnapshot> {
  await queue;
  const shared = await peekSiteDataDropsShared();
  committed = {};
  pending = {};
  const found = storageArea();
  if (found) {
    try {
      await new Promise<void>((resolve, reject) => {
        found.area.set({ [SITE_DATA_DROP_STORAGE_KEY]: {} }, () => {
          const err = (globalThis as { chrome?: any }).chrome?.runtime?.lastError;
          if (err) reject(new Error(String(err))); else resolve();
        });
      });
    } catch {
      // 清空失败不影响本轮播报；下一轮会重复播报，比漏播好
    }
  }
  return shared;
}

/** 测试与 SW 重启时的复位口（同步语义：清本上下文；共享存储由下一次 take 清）。 */
export function resetSiteDataDrops(): void {
  committed = {};
  pending = {};
}

/** 聚合成一行文本（不含业务标识）；无丢弃时返回空串，调用方据此决定是否打日志。 */
export function formatSiteDataDrops(snapshot: SiteDataDropSnapshot): string {
  if (snapshot.total <= 0) return '';
  const parts = SITE_DATA_DROP_REASONS
    .filter((reason) => (snapshot.byReason[reason] ?? 0) > 0)
    .map((reason) => `${reason}=${snapshot.byReason[reason]}`);
  return `自上次同步周期以来丢弃 ${snapshot.total} 条待上云变更: ${parts.join(' ')}`;
}
