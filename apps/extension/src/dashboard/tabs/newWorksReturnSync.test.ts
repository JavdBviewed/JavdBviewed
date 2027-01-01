/**
 * @file newWorksReturnSync.test.ts
 * @description 回到新作品页触发番号库对比：仅可见/聚焦时触发、有节流、可释放
 * @module dashboard/tabs
 */
import { describe, expect, it, vi } from 'vitest';
import { createNewWorksReturnSyncTrigger } from './newWorksReturnSync';

function createEventTarget() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type: string, fn: () => void): void {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void): void {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string): void {
      for (const fn of listeners.get(type) ?? []) fn();
    },
  };
}

function setup(overrides: { canSync?: () => boolean; now?: () => number } = {}) {
  const doc = { visibilityState: 'visible' as DocumentVisibilityState, ...createEventTarget() };
  const win = createEventTarget();
  const sync = vi.fn(async () => undefined);
  let nowValue = 1000;
  const trigger = createNewWorksReturnSyncTrigger({
    canSync: overrides.canSync ?? (() => true),
    sync,
    now: overrides.now ?? (() => nowValue),
    doc: doc as never,
    win: win as never,
  });
  return {
    doc,
    win,
    sync,
    trigger,
    advance: (ms: number) => { nowValue += ms; },
  };
}

describe('回到新作品页的番号库对比触发', () => {
  it('标签切回可见时触发一次', () => {
    const { doc, sync, advance } = setup();
    doc.dispatch('visibilitychange');
    advance(2000);
    doc.dispatch('visibilitychange');
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('切到隐藏时不触发', () => {
    const { doc, sync } = setup();
    doc.visibilityState = 'hidden';
    doc.dispatch('visibilitychange');
    expect(sync).not.toHaveBeenCalled();
  });

  it('窗口重新聚焦时触发', () => {
    const { win, sync } = setup();
    win.dispatch('focus');
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('节流窗口内的连续触发合并成一次', () => {
    const { doc, win, sync } = setup();
    doc.dispatch('visibilitychange');
    win.dispatch('focus');
    doc.dispatch('visibilitychange');
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('不在当前页时（canSync=false）不触发', () => {
    const { win, sync } = setup({ canSync: () => false });
    win.dispatch('focus');
    expect(sync).not.toHaveBeenCalled();
  });

  it('释放后不再触发', () => {
    const { doc, win, sync, trigger, advance } = setup();
    trigger.dispose();
    win.dispatch('focus');
    advance(5000);
    doc.dispatch('visibilitychange');
    expect(sync).not.toHaveBeenCalled();
  });
});
