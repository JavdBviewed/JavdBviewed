/**
 * @file dbLogMessageHandlers.test.ts
 * @description db log message handlers 测试
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';
import { handleLogMessage } from '../../apps/extension/src/apps/background/dbLogMessageHandlers';

describe('db log message handlers', () => {
  it('adds one log entry and returns the inserted id', async () => {
    const deps = {
      add: vi.fn(async () => 7),
    };

    const response = await runHandler({
      type: 'DB:LOGS_ADD',
      payload: { entry: { level: 'INFO', message: 'hello' } },
    }, deps);

    expect(response.handled).toBe(true);
    expect(deps.add).toHaveBeenCalledWith({ level: 'INFO', message: 'hello' });
    expect(response.value).toEqual({ success: true, id: 7 });
  });

  it('落库前把番号形换成「番号」，并且不动 data', async () => {
    const deps = {
      add: vi.fn(async () => 1),
    };

    await runHandler({
      type: 'DB:LOGS_ADD',
      payload: {
        entry: { level: 'INFO', message: '[JavDB Ext] Found record for ALDN-628: status=viewed', data: { videoId: 'ALDN-628' } },
      },
    }, deps);

    const arg = deps.add.mock.calls[0][0];
    expect(arg.message).toBe('[JavDB Ext] Found record for 番号: status=viewed');
    expect(arg.data).toEqual({ videoId: 'ALDN-628' });
    expect(arg.level).toBe('INFO');
  });

  it('批量入口逐条脱敏，且不误伤裸数字与无番号条目', async () => {
    const deps = {
      bulkAdd: vi.fn(async () => undefined),
    };

    await runHandler({
      type: 'DB:LOGS_BULK',
      payload: {
        entries: [
          { level: 'INFO', message: 'request took 12345 ms' },
          { level: 'INFO', message: '已复制番号: 774412' },
          { level: 'INFO', message: '无码 111426_001 已入库' },
          { level: 'INFO', message: '普通消息' },
        ],
      },
    }, deps);

    const arg = deps.bulkAdd.mock.calls[0][0];
    expect(arg[0].message).toBe('request took 12345 ms');
    expect(arg[1].message).toBe('已复制番号: 番号');
    expect(arg[2].message).toBe('无码 番号 已入库');
    expect(arg[3].message).toBe('普通消息');
  });

  it('queries logs and forwards result data', async () => {
    const deps = {
      query: vi.fn(async () => ({ items: [{ id: 1, message: 'hello' }], total: 1 })),
    };

    const response = await runHandler({
      type: 'DB:LOGS_QUERY',
      payload: { query: 'hello', limit: 20 },
    }, deps);

    expect(response.handled).toBe(true);
    expect(deps.query).toHaveBeenCalledWith({ query: 'hello', limit: 20 });
    expect(response.value).toEqual({
      success: true,
      items: [{ id: 1, message: 'hello' }],
      total: 1,
    });
  });

  it('exports logs as JSON', async () => {
    const deps = {
      exportJSON: vi.fn(async () => '[{"id":1}]'),
    };

    const response = await runHandler({ type: 'DB:LOGS_EXPORT' }, deps);

    expect(response.handled).toBe(true);
    expect(response.value).toEqual({ success: true, json: '[{"id":1}]' });
  });

  it('returns false for unrelated DB messages', () => {
    const sendResponse = vi.fn();

    const handled = handleLogMessage({ type: 'DB:VIEWED_GET_ALL' }, sendResponse);

    expect(handled).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('DB:LOGS_REDACT_HISTORY 走历史回填并把计数回给调用方', async () => {
    const deps = { redactHistory: vi.fn(async () => ({ status: 'done', scanned: 12, redacted: 3 })) };

    const response = await runHandler({ type: 'DB:LOGS_REDACT_HISTORY' }, deps);

    expect(response.handled).toBe(true);
    expect(deps.redactHistory).toHaveBeenCalledTimes(1);
    expect(response.value).toEqual({ success: true, status: 'done', scanned: 12, redacted: 3 });
  });

  it('DB:LOGS_REDACT_STATUS 只读回断点状态', async () => {
    const state = { version: 1 as const, done: false, cursor: 600, scanned: 600, redacted: 5, startedAt: 1, finishedAt: null };
    const deps = { redactStatus: vi.fn(async () => state) };

    const response = await runHandler({ type: 'DB:LOGS_REDACT_STATUS' }, deps);

    expect(response.handled).toBe(true);
    expect(deps.redactStatus).toHaveBeenCalledTimes(1);
    expect(response.value).toEqual({ success: true, state });
  });
});

async function runHandler(message: any, deps: Record<string, any>): Promise<{ handled: boolean; value: any }> {
  return await new Promise((resolve) => {
    const handled = handleLogMessage(message, (value) => resolve({ handled, value }), deps as any);
  });
}
