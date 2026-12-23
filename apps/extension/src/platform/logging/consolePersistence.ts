/**
 * @file consolePersistence.ts
 * @description 控制台代理的“本条日志已由调用方入库”标记
 * @module platform/logging
 *
 * LogController 与 recordLogCenter 会先把事件交给 persistentLogQueue，
 * 再调用 console 输出只为开发者可见；consoleProxy 看到标记后不再重复入库，
 * 避免同一条日志在日志中心出现两次。
 */

const OWNED_FLAG = '__JDB_CONSOLE_PERSISTENCE_OWNED__';

/** 在回调期间标记 console 输出已由调用方负责入库（支持嵌套调用）。 */
export function withConsolePersistenceOwned<T>(callback: () => T): T {
  const globalRecord = globalThis as Record<string, unknown>;
  const hadFlag = Object.prototype.hasOwnProperty.call(globalRecord, OWNED_FLAG);
  const previous = globalRecord[OWNED_FLAG];
  globalRecord[OWNED_FLAG] = true;
  try {
    return callback();
  } finally {
    if (hadFlag) {
      globalRecord[OWNED_FLAG] = previous;
    } else {
      delete globalRecord[OWNED_FLAG];
    }
  }
}

/** 当前是否处于“调用方已负责入库”的 console 输出中。 */
export function isConsolePersistenceOwned(): boolean {
  return (globalThis as Record<string, unknown>)[OWNED_FLAG] === true;
}