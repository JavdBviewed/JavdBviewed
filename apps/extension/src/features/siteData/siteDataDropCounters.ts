/**
 * @file siteDataDropCounters.ts
 * @description 站点数据写钩子的「丢弃计数」：把本来静默return 的六类不入队情形记成可观测数字。
 *
 * 为什么要有这个模块（工单 2026-11-25-ticket-site-data-write-hook-silent-drop）：
 *  - 写钩子是 fire-and-forget，六种失败在生产上完全同形、零痕迹；上次排查「云侧为什么没有记录」
 *    时，只能靠临时插诊断件才能分辨是哪一条断的。
 *  - 计数只在内存里（SW 生命周期内有效），由同步周期末尾一次性打一条聚合 WARN 后清零，
 *    因此**绝不含任何业务标识**（番号/键/站点条目 id 都不进），也不会每写一条刷一行日志。
 *  - 独立模块的原因：siteDataWriteHook 依赖 siteDataRuntime，若让 runtime 反向 import 钩子会成环。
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

let counts: Partial<Record<SiteDataDropReason, number>> = {};

/** 记一次丢弃。count 只接受正整数，非法值按 1 处理（宁多记不漏记）。 */
export function recordSiteDataDrop(reason: SiteDataDropReason, count: number = 1): void {
  const step = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
  counts[reason] = (counts[reason] ?? 0) + step;
}

/** 只看不清零（给后续面板/诊断口用）。 */
export function peekSiteDataDrops(): SiteDataDropSnapshot {
  const byReason: Partial<Record<SiteDataDropReason, number>> = { ...counts };
  const total = Object.values(byReason).reduce((sum, n) => sum + (n ?? 0), 0);
  return { total, byReason };
}

/** 取走并清零：同步周期末尾打聚合 WARN 时使用，保证一条日志只覆盖一个周期窗口。 */
export function takeSiteDataDrops(): SiteDataDropSnapshot {
  const snapshot = peekSiteDataDrops();
  counts = {};
  return snapshot;
}

/** 测试与 SW 重启时的复位口。 */
export function resetSiteDataDrops(): void {
  counts = {};
}

/** 聚合成一行文本（不含业务标识）；无丢弃时返回空串，调用方据此决定是否打日志。 */
export function formatSiteDataDrops(snapshot: SiteDataDropSnapshot): string {
  if (snapshot.total <= 0) return '';
  const parts = SITE_DATA_DROP_REASONS
    .filter((reason) => (snapshot.byReason[reason] ?? 0) > 0)
    .map((reason) => `${reason}=${snapshot.byReason[reason]}`);
  return `自上次同步周期以来丢弃 ${snapshot.total} 条待上云变更: ${parts.join(' ')}`;
}
