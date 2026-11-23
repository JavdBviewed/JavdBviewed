/**
 * @file verbosity.ts
 * @description 内容侧信息性日志的唯一门槛：默认 DEBUG（不入日志中心），显式 verbose 才升 INFO
 * @module platform/logging
 * 背景：此前仓里有 7 份各自复制的 `window.__JDB_VERBOSE` 判据，且写法是 `!== false`
 * （恒真，因为没有任何地方赋值过它），结果一次页面加载就往日志中心灌 30 条初始化流水，
 * 5000 条保留窗口几小时就被刷空。这里收成一处：只认显式 `=== true`。
 */

/** 是否处于逐条排查模式（页面里把 window.__JDB_VERBOSE 置 true） */
export function isVerboseLoggingEnabled(): boolean {
  try {
    return typeof window !== 'undefined' && (window as any).__JDB_VERBOSE === true;
  } catch {
    return false;
  }
}

/**
 * 信息性日志：verbose 时 INFO（console 代理会持久化），否则 DEBUG（DevTools 可见、不持久化）。
 * 异常与用户可见提示不要用本函数——它们应当直接 console.warn/error 或走 enqueuePersistentLog。
 */
export function contentLog(...args: unknown[]): void {
  try {
    if (isVerboseLoggingEnabled()) {
      console.log('[JavDB Ext]', ...args);
    } else {
      console.debug('[JavDB Ext]', ...args);
    }
  } catch {
    // 宿主没有 console.debug 时静默，日志面永远不得影响业务
  }
}
