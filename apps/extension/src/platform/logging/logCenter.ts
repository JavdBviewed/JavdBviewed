/**
 * @file logCenter.ts
 * @description 重要运行事件直写日志中心的最小公共入口
 * @module platform/logging
 *
 * consoleProxy 的模块分类开关会先拦 console.*，未启用分类的 INFO/WARN/ERROR 连 IndexedDB 都不入库；
 * 后台（Service Worker）与内容脚本还有一批默认关闭的分类。需要保证进入日志中心的失败、跳过、
 * 写入结果与关键动作统一走这里：直接交给既有 LogPersistenceQueue（SW 走 sink，其他上下文走
 * DB:LOGS_BULK），由后台边界统一脱敏并遵守条数与保留策略——不另造日志存储。
 * 调用方仍会看到一条控制台输出；该输出已被标记为“调用方负责入库”，consoleProxy 不会重复写入。
 */

import { redactCodeTokens } from './codeRedaction';
import { withConsolePersistenceOwned } from './consolePersistence';
import { enqueuePersistentLog } from './persistentLogQueue';

/** 日志中心支持的级别（与持久化条目一致）。 */
export type LogCenterLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

/** 单条消息上限，避免超长异常文本挤占日志中心的条数窗口。 */
const MESSAGE_MAX_CHARS = 500;

/** 错误摘要上限（单行、截断，不携带堆栈）。 */
const ERROR_TEXT_MAX_CHARS = 200;

function consoleMethodFor(level: LogCenterLevel): (...args: unknown[]) => void {
  if (level === 'ERROR') return console.error.bind(console);
  if (level === 'WARN') return console.warn.bind(console);
  if (level === 'DEBUG') return console.debug.bind(console);
  return console.info.bind(console);
}

/**
 * 记录一条重要运行事件：写入日志中心 + 输出到控制台。
 *
 * 消息前缀请使用大写的现有分类标签（如 `[SYNC]`、`[UPDATE]`、`[NEWWORKS]`），
 * 后台会据此派生日志类别，供日志中心按类别筛选。data 只放必要诊断字段（计数、错误摘要、
 * 站点/类型枚举），不要放 cookie、token、密码或完整请求/响应体。
 */
export function recordLogCenter(
  level: LogCenterLevel,
  message: string,
  data?: unknown,
): void {
  const normalizedMessage = redactCodeTokens(String(message ?? '')).slice(0, MESSAGE_MAX_CHARS);
  if (!normalizedMessage) return;

  try {
    withConsolePersistenceOwned(() => {
      const consoleMethod = consoleMethodFor(level);
      if (data === undefined) {
        consoleMethod(normalizedMessage);
      } else {
        consoleMethod(normalizedMessage, data);
      }
    });
  } catch {
    // 控制台不可用不影响日志中心写入
  }

  try {
    enqueuePersistentLog({
      timestamp: new Date().toISOString(),
      level,
      message: normalizedMessage,
      ...(data === undefined ? {} : { data }),
    });
  } catch {
    // 日志中心不可用不得影响业务主流程
  }
}

/** 把任意异常收敛成单行、截断的错误摘要；调用方再按需脱敏（本函数只取 message，不含堆栈）。 */
export function describeLogError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const singleLine = raw.replace(/\s+/g, ' ').trim().slice(0, ERROR_TEXT_MAX_CHARS);
  return redactCodeTokens(singleLine) || '未知错误';
}