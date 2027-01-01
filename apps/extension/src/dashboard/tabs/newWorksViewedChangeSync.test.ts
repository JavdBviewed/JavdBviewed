/**
 * @file newWorksViewedChangeSync.test.ts
 * @description 番号库变化事件局部对账：合并窗口、按需重绘、页面不在前台时忽略、释放后不再处理
 * @module dashboard/tabs
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createNewWorksViewedChangeSync,
  type NewWorksViewedChangeSyncResult,
} from './newWorksViewedChangeSync';

function setup(overrides: {
  apply?: (ids: readonly string[]) => Promise<NewWorksViewedChangeSyncResult>;
} = {}) {
  let active = true;
  const apply = vi.fn(
    overrides.apply ?? (async () => ({ updated: 1 })),
  );
  const render = vi.fn();
  const logInfo = vi.fn();
  const logError = vi.fn();
  const sync = createNewWorksViewedChangeSync({
    canApply: () => active,
    apply,
    render,
    mergeMs: 150,
    logInfo,
    logError,
  });
  return {
    sync,
    apply,
    render,
    logInfo,
    logError,
    setActive: (value: boolean) => { active = value; },
  };
}

describe('番号库变化事件的局部对账合并', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('合并窗口内的连续事件合成一次对账，并对 id 去重', async () => {
    const { sync, apply, render } = setup();

    sync.handle(['ABC-001']);
    sync.handle(['ABC-002', 'ABC-001']);
    expect(apply).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(150);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(['ABC-001', 'ABC-002']);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('没有作品状态变化时不重绘', async () => {
    const { sync, apply, render } = setup({ apply: async () => ({ updated: 0 }) });

    sync.handle(['ABC-001']);
    await vi.advanceTimersByTimeAsync(150);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(render).not.toHaveBeenCalled();
  });

  it('页面未初始化或不在前台时忽略事件，不排队也不查库', async () => {
    const { sync, apply, render, setActive } = setup();
    setActive(false);

    sync.handle(['ABC-001']);
    await vi.advanceTimersByTimeAsync(500);
    expect(apply).not.toHaveBeenCalled();

    // 之后页面回到前台，也不补跑被忽略的事件（由回到页面的全量对账兜底）
    setActive(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(apply).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
  });

  it('对账进行中页面切走时不重绘', async () => {
    let resolveApply: (value: NewWorksViewedChangeSyncResult) => void = () => undefined;
    const { sync, render, setActive } = setup({
      apply: () => new Promise<NewWorksViewedChangeSyncResult>(resolve => { resolveApply = resolve; }),
    });

    sync.handle(['ABC-001']);
    await vi.advanceTimersByTimeAsync(150);

    setActive(false);
    resolveApply({ updated: 1 });
    await Promise.resolve();
    await Promise.resolve();

    expect(render).not.toHaveBeenCalled();
  });

  it('对账抛错时记录日志且不重绘', async () => {
    const { sync, render, logError } = setup({
      apply: async () => { throw new Error('boom'); },
    });

    sync.handle(['ABC-001']);
    await vi.advanceTimersByTimeAsync(150);

    expect(logError).toHaveBeenCalledTimes(1);
    expect(render).not.toHaveBeenCalled();
  });

  it('释放后丢弃未执行的合并任务，也不再接收新事件', async () => {
    const { sync, apply, render } = setup();

    sync.handle(['ABC-001']);
    sync.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(apply).not.toHaveBeenCalled();

    sync.handle(['ABC-002']);
    await vi.advanceTimersByTimeAsync(500);
    expect(apply).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
  });
});
