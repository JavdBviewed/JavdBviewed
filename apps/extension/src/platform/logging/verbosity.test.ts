// @vitest-environment jsdom
/**
 * @file verbosity.test.ts
 * @description 信息性日志唯一门槛的契约：默认 DEBUG（不落日志中心），显式 verbose 才 INFO
 * @module platform/logging
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentLog, isVerboseLoggingEnabled } from './verbosity';

describe('contentLog 门槛', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__JDB_VERBOSE;
    vi.restoreAllMocks();
  });

  it('未显式开启时走 DEBUG，且不产生 INFO', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    expect(isVerboseLoggingEnabled()).toBe(false);
    contentLog('一条初始化流水');
    expect(debug).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });

  it('__JDB_VERBOSE === true 才升 INFO（旧语义 !== false 恒真是本次根因）', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    (window as unknown as Record<string, unknown>).__JDB_VERBOSE = true;
    expect(isVerboseLoggingEnabled()).toBe(true);
    contentLog('逐条排查');
    expect(log).toHaveBeenCalledTimes(1);
    expect(debug).not.toHaveBeenCalled();
  });

  it('__JDB_VERBOSE 为假值（false/0/空串）时一律按 DEBUG 处理', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    for (const v of [false, 0, '']) {
      (window as unknown as Record<string, unknown>).__JDB_VERBOSE = v;
      expect(isVerboseLoggingEnabled()).toBe(false);
      contentLog('静音');
    }
    expect(debug).toHaveBeenCalledTimes(3);
    expect(log).not.toHaveBeenCalled();
  });
});
