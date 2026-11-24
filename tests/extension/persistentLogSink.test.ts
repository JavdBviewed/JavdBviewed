/**
 * @file persistentLogSink.test.ts
 * @description SW 日志落库接缝：注册式 LogSink 优先于 chrome.runtime.sendMessage 通道，
 *              且 DB:LOGS_BULK 消息路径与 SW sink 共用同一 toLogEntries 转换口径。
 *              修的缺陷：SW 自己 runtime.sendMessage 不会投递回自己（发送方被排除），
 *              导致 SW 内 consoleProxy 与直接 enqueuePersistentLog 的条目整条静默丢失。
 * @module tests/extension
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LogPersistenceQueue,
  setLogSink,
  type PersistentLogEntry,
} from '../../apps/extension/src/platform/logging/persistentLogQueue';
import {
  createDbLogSink,
  handleLogMessage,
  toLogEntries,
} from '../../apps/extension/src/apps/background/dbLogMessageHandlers';

function makeEntry(overrides: Partial<PersistentLogEntry> = {}): PersistentLogEntry {
  return {
    timestamp: '2026-11-24T02:00:00.000Z',
    level: 'WARN',
    message: 'plain message',
    ...overrides,
  };
}

afterEach(() => {
  setLogSink(null);
});

describe('persistentLogQueue sink 接缝', () => {
  it('未注册 sink 时仍走 chrome.runtime.sendMessage（与现状逐字一致）', async () => {
    const entry = makeEntry({ message: 'no sink' });
    const queue = new LogPersistenceQueue({ batchSize: 1 });
    queue.enqueue(entry);
    await queue.flush();

    expect(chrome.runtime.sendMessage).toHaveBeenCalledTimes(1);
    const [msg, cb] = (chrome.runtime.sendMessage as any).mock.calls[0];
    expect(msg).toEqual({ type: 'DB:LOGS_BULK', payload: { entries: [entry] } });
    expect(typeof cb).toBe('function');
    expect(queue.pendingCount()).toBe(0);
  });

  it('注册 sink 后只调 sink，不再走消息通道', async () => {
    const sink = vi.fn(async () => undefined);
    setLogSink(sink);
    const entry = makeEntry({ message: 'sink path' });
    const queue = new LogPersistenceQueue({ batchSize: 1 });
    queue.enqueue(entry);
    await queue.flush();

    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0][0]).toEqual([entry]);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(queue.pendingCount()).toBe(0);
  });

  it('sink 同步抛异常：不炸调用方、不产生二次日志、不触发重试风暴', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const boom = vi.fn(() => {
      throw new Error('sink exploded');
    });
    setLogSink(boom as any);
    const queue = new LogPersistenceQueue({ batchSize: 1 });
    queue.enqueue(makeEntry({ message: 'sync boom' }));
    await expect(queue.flush()).resolves.toBeUndefined();

    expect(boom).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(queue.pendingCount()).toBe(0);
  });

  it('sink 返回 rejected Promise：同样静默吞掉，flush 正常收敛', async () => {
    const boom = vi.fn(async () => {
      throw new Error('async sink exploded');
    });
    setLogSink(boom);
    const queue = new LogPersistenceQueue({ batchSize: 1 });
    queue.enqueue(makeEntry({ message: 'async boom' }));
    await expect(queue.flush()).resolves.toBeUndefined();

    expect(boom).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    expect(queue.pendingCount()).toBe(0);
  });
});

const rawEntries: any[] = [
  { timestamp: '2026-11-24T02:00:00.000Z', level: 'WARN', message: '下行丢弃 ALDN-628 命中', data: { code: 'ALDN-628' } },
  { timestamp: '2026-11-24T02:00:01.000Z', level: 'ERROR', message: '已复制番号: 774412' },
  { timestamp: '2026-11-24T02:00:02.000Z', level: 'INFO', message: 'request took 12345 ms' },
];

function runHandler(message: any, deps: Record<string, any>): Promise<any> {
  return new Promise((resolve) => {
    handleLogMessage(message, (value: any) => resolve(value), deps as any);
  });
}

describe('消息路径与 SW sink 共用单一转换口径', () => {
  it('toLogEntries：掩码番号、保留 data、不误伤裸数字', () => {
    const out = toLogEntries(rawEntries);
    expect(out).toHaveLength(3);
    expect(out[0].message).toBe('下行丢弃 番号 命中');
    expect(out[0].data).toEqual({ code: 'ALDN-628' });
    expect(out[0].timestamp).toBe('2026-11-24T02:00:00.000Z');
    expect(out[1].message).toBe('已复制番号: 番号');
    expect(out[2].message).toBe('request took 12345 ms');
  });

  it('toLogEntries：raw 缺失时兜底空数组（原 || [] 语义不变）', () => {
    expect(toLogEntries(undefined)).toEqual([]);
    expect(toLogEntries(null)).toEqual([]);
  });

  it('sink 与 DB:LOGS_BULK 消息路径产出完全一致（同一函数，防两套尺漂移）', async () => {
    const msgBulkAdd = vi.fn(async () => undefined);
    const response = await runHandler({ type: 'DB:LOGS_BULK', payload: { entries: rawEntries } }, { bulkAdd: msgBulkAdd });
    expect(response).toEqual({ success: true });

    const sinkBulkAdd = vi.fn(async () => undefined);
    await createDbLogSink(sinkBulkAdd)(rawEntries);

    expect(msgBulkAdd).toHaveBeenCalledTimes(1);
    expect(sinkBulkAdd).toHaveBeenCalledTimes(1);
    const fromMessage = msgBulkAdd.mock.calls[0][0];
    const fromSink = sinkBulkAdd.mock.calls[0][0];
    expect(fromSink).toEqual(fromMessage);
    expect(fromMessage).toEqual(toLogEntries(rawEntries));
  });
});
