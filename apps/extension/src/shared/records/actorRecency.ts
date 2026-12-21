/**
 * @file actorRecency.ts
 * @description 演员“本周新增”的统一时间口径：概览计数和列表筛选共用
 * @module shared/records
 */

/** 最近新增统计窗口：7 天。 */
export const ACTOR_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 判断时间戳是否落在最近 7 天内。
 * 概览和列表都走这里，避免两边使用不同的边界。
 */
export function isActorTimestampRecent(value: unknown, now: number = Date.now()): boolean {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value > now - ACTOR_RECENT_WINDOW_MS;
}
