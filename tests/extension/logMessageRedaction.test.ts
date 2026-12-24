/**
 * @file logMessageRedaction.test.ts
 * @description 旧 log-message 兼容路径：入日志中心前与 DB:LOGS_ADD/BULK 同样脱敏
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => ({
  listeners: [] as Array<(message: any, sender: any, sendResponse: (response: any) => void) => unknown>,
  logsAdd: vi.fn(async () => 1),
  logsQuery: vi.fn(async () => ({ items: [], total: 0 })),
}));

vi.mock('../../apps/extension/src/platform/storage/indexedDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/indexedDb')>();
  return {
    ...actual,
    logsAdd: testState.logsAdd,
    logsQuery: testState.logsQuery,
  };
});

vi.stubGlobal('chrome', {
  runtime: {
    id: 'test-ext',
    onMessage: {
      addListener: vi.fn((listener) => testState.listeners.push(listener)),
      removeListener: vi.fn(),
    },
  },
});

const { registerMiscRouter } = await import('../../apps/extension/src/apps/background/miscMessageRouter');
registerMiscRouter();

async function dispatch(message: Record<string, unknown>): Promise<unknown> {
  const listener = testState.listeners[0];
  if (!listener) throw new Error('misc router listener missing');
  return await new Promise((resolve) => {
    listener(message, {}, (response) => resolve(response));
  });
}

describe('旧 log-message 兼容路径', () => {
  it('落库前把消息里的番号替换为「番号」，并保留级别与详细数据', async () => {
    testState.logsAdd.mockClear();
    const response = await dispatch({
      type: 'log-message',
      payload: {
        level: 'ERROR',
        message: '同步失败：ABP-123 处理中断',
        data: { stage: 'pull' },
      },
    });

    expect(response).toEqual({ success: true });
    expect(testState.logsAdd).toHaveBeenCalledTimes(1);
    const entry = testState.logsAdd.mock.calls[0][0];
    expect(entry).toMatchObject({
      level: 'ERROR',
      message: '同步失败：番号 处理中断',
      data: { stage: 'pull' },
    });
    expect(typeof entry.timestamp).toBe('string');
  });
});