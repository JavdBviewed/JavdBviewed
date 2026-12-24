/**
 * @file logger.ts
 * @description 控制台页面沿用旧名的日志入口 —— 统一委托给日志中心队列
 * @module dashboard
 *
 * 旧实现通过 chrome.runtime.sendMessage('log-message') 发给后台落库；
 * Service Worker 自身的 sendMessage 不会投递回自己，且绕过批量队列的脱敏/上限口径。
 * 现在统一走 recordLogCenter：页面/内容脚本/后台都能写入，仍由后台边界统一脱敏与保留清理。
 */
import { recordLogCenter } from '../platform/logging/logCenter';

export function logAsync(
  level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG',
  message: string,
  data?: unknown,
): Promise<void> {
  recordLogCenter(level, message, data);
  return Promise.resolve();
}
