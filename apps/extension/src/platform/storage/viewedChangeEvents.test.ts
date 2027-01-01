/**
 * @file viewedChangeEvents.test.ts
 * @description 番号库变化事件：本地订阅、跨上下文广播、id 去重、退订与容错。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  VIEWED_CHANGED_MESSAGE_TYPE,
  notifyViewedChanged,
  resetViewedChangeEventsForTests,
  subscribeViewedChanges,
  type ViewedChangedPayload,
} from './viewedChangeEvents';

function stubChrome() {
  const sendMessage = vi.fn(async (_message: unknown) => undefined);
  const addListener = vi.fn();
  const removeListener = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: { addListener, removeListener },
    },
  });
  return { sendMessage, addListener, removeListener };
}

describe('viewedChangeEvents', () => {
  beforeEach(() => {
    resetViewedChangeEventsForTests();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    resetViewedChangeEventsForTests();
    vi.unstubAllGlobals();
  });

  it('本地订阅者收到去重后的 ids，并广播同一条 payload', () => {
    const { sendMessage } = stubChrome();
    const received: ViewedChangedPayload[] = [];
    const unsubscribe = subscribeViewedChanges((payload) => received.push(payload));

    notifyViewedChanged([' A-1 ', 'B-2', 'A-1', '', '   ']);

    expect(received).toHaveLength(1);
    expect(received[0].ids).toEqual(['A-1', 'B-2']);
    expect(received[0].at).toBeGreaterThan(0);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const message = sendMessage.mock.calls[0][0] as { type: string; payload: ViewedChangedPayload };
    expect(message.type).toBe(VIEWED_CHANGED_MESSAGE_TYPE);
    expect(message.payload.ids).toEqual(['A-1', 'B-2']);
    expect(message.payload.at).toBe(received[0].at);
    unsubscribe();
  });

  it('空 ids 既不通知本地订阅者也不广播', () => {
    const { sendMessage } = stubChrome();
    const listener = vi.fn();
    const unsubscribe = subscribeViewedChanges(listener);

    notifyViewedChanged([]);
    notifyViewedChanged(['', '   ']);

    expect(listener).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('取消订阅后不再收到通知，最后一个订阅退订时移除 runtime 监听', () => {
    const { addListener, removeListener } = stubChrome();
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribeViewedChanges(first);
    const unsubscribeSecond = subscribeViewedChanges(second);

    // 多个订阅共用同一个 runtime 监听
    expect(addListener).toHaveBeenCalledTimes(1);

    unsubscribeFirst();
    notifyViewedChanged(['A-1']);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(removeListener).not.toHaveBeenCalled();

    unsubscribeSecond();
    expect(removeListener).toHaveBeenCalledTimes(1);
  });

  it('监听方抛错不影响其它监听方与广播', () => {
    const { sendMessage } = stubChrome();
    const good = vi.fn();
    const unsubscribeBad = subscribeViewedChanges(() => {
      throw new Error('boom');
    });
    const unsubscribeGood = subscribeViewedChanges(good);

    expect(() => notifyViewedChanged(['A-1'])).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);

    unsubscribeBad();
    unsubscribeGood();
  });

  it('无 chrome 环境下只通知本地订阅者且不抛异常', () => {
    Reflect.deleteProperty(globalThis, 'chrome');
    const received: ViewedChangedPayload[] = [];
    const unsubscribe = subscribeViewedChanges((payload) => received.push(payload));

    expect(() => notifyViewedChanged(['A-1'])).not.toThrow();
    expect(received).toHaveLength(1);
    expect(received[0].ids).toEqual(['A-1']);
    unsubscribe();
  });

  it('sendMessage 同步抛错不影响本地通知', () => {
    const sendMessage = vi.fn(() => {
      throw new Error('runtime missing');
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage } });
    const listener = vi.fn();
    const unsubscribe = subscribeViewedChanges(listener);

    expect(() => notifyViewedChanged(['A-1'])).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('sendMessage 返回 rejected Promise 时不产生未处理拒绝', async () => {
    const sendMessage = vi.fn(() => Promise.reject(new Error('no receiver')));
    vi.stubGlobal('chrome', { runtime: { sendMessage } });

    notifyViewedChanged(['A-1']);
    await Promise.resolve();

    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('订阅者能收到其它上下文广播来的变化消息', () => {
    const { addListener } = stubChrome();
    const received: ViewedChangedPayload[] = [];
    const unsubscribe = subscribeViewedChanges((payload) => received.push(payload));
    expect(addListener).toHaveBeenCalledTimes(1);
    const handler = addListener.mock.calls[0][0] as (message: unknown) => boolean;

    expect(handler({ type: 'OTHER:MESSAGE', payload: { ids: ['A-1'] } })).toBe(false);
    expect(received).toHaveLength(0);

    expect(handler({ type: VIEWED_CHANGED_MESSAGE_TYPE, payload: { ids: ['B-2', 'B-2', ' '], at: 123 } })).toBe(false);
    expect(received).toEqual([{ ids: ['B-2'], at: 123 }]);

    // 空 ids 的远端消息直接忽略
    handler({ type: VIEWED_CHANGED_MESSAGE_TYPE, payload: { ids: [] } });
    expect(received).toHaveLength(1);
    unsubscribe();
  });
});
