// @vitest-environment jsdom
/**
 * @file contentLogGate.test.ts
 * @description 内容脚本信息性日志必须默认走 DEBUG（不落日志中心），显式 verbose 才升 INFO
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('contentState log 门槛', () => {
  afterEach(() => {
    delete (window as any).__JDB_VERBOSE;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('默认降级 DEBUG，不产生 INFO 流水', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const { log } = await import('../../apps/extension/src/features/contentState');
    log('初始化流水一条');
    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('window.__JDB_VERBOSE=true 时恢复 INFO（可入库、可逐条排查）', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    (window as any).__JDB_VERBOSE = true;
    const { log } = await import('../../apps/extension/src/features/contentState');
    log('逐条排查模式');
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('__JDB_VERBOSE=false 仍按 DEBUG 处理（旧语义的显式关闭不被当成开启）', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    (window as any).__JDB_VERBOSE = false;
    const { log } = await import('../../apps/extension/src/features/contentState');
    log('静音');
    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).not.toHaveBeenCalled();
  });
});
