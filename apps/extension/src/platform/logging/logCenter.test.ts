/**
 * @file logCenter.test.ts
 * @description 重要事件日志中心直写入口测试：脱敏、截断、控制台输出与避免重复入库
 * @module platform/logging
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface PersistentEntry {
  timestamp: string;
  level: string;
  message: string;
  data?: unknown;
}

const persistentMock = vi.hoisted(() => ({ entries: [] as PersistentEntry[] }));

vi.mock('./persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: PersistentEntry) => {
    persistentMock.entries.push(entry);
  },
}));

import { installConsoleProxy, uninstallConsoleProxy } from './consoleProxy';
import { describeLogError, recordLogCenter } from './logCenter';

describe('recordLogCenter', () => {
  afterEach(() => {
    uninstallConsoleProxy();
    delete (globalThis as { chrome?: unknown }).chrome;
    persistentMock.entries.length = 0;
    vi.restoreAllMocks();
  });

  it('writes one redacted entry with timestamp and mirrors it to the console', () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    recordLogCenter('INFO', '云端同步完成 ABP-123', { count: 2 });

    expect(persistentMock.entries).toHaveLength(1);
    expect(persistentMock.entries[0]).toMatchObject({
      level: 'INFO',
      message: '云端同步完成 番号',
      data: { count: 2 },
    });
    expect(Date.parse(persistentMock.entries[0].timestamp)).not.toBeNaN();
    expect(infoSpy).toHaveBeenCalledWith('云端同步完成 番号', { count: 2 });
  });

  it('caps long messages and omits data when it is not provided', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    recordLogCenter('WARN', `[SYNC] ${'长'.repeat(900)}`);

    const entry = persistentMock.entries[0];
    expect(entry.message.length).toBeLessThanOrEqual(500);
    expect(entry.message.startsWith('[SYNC] ')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(entry, 'data')).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('does not persist twice when consoleProxy is installed', () => {
    installConsoleProxy({
      level: 'INFO',
      categories: { general: { enabled: true, match: () => true, label: 'DB' } },
    });
    (globalThis as { chrome?: unknown }).chrome = { runtime: { id: 'test-extension' } };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    recordLogCenter('ERROR', '[SYNC] 本地改动触发云同步失败', { error: '网络错误' });

    const hits = persistentMock.entries.filter(entry => entry.message.includes('本地改动触发云同步失败'));
    expect(hits).toHaveLength(1);
    expect(hits[0].level).toBe('ERROR');
  });

  it('keeps direct console output on its original persistence path', () => {
    installConsoleProxy({
      level: 'INFO',
      categories: { general: { enabled: true, match: () => true, label: 'DB' } },
    });
    (globalThis as { chrome?: unknown }).chrome = { runtime: { id: 'test-extension' } };

    console.warn('直接控制台告警');

    expect(persistentMock.entries.filter(entry => entry.message.includes('直接控制台告警'))).toHaveLength(1);
  });
});

describe('describeLogError', () => {
  it('returns a single-line redacted summary', () => {
    expect(describeLogError(new Error('pull failed\n  for ABP-999'))).toBe('pull failed for 番号');
  });

  it('truncates long error text and falls back for empty input', () => {
    expect(describeLogError(new Error('x'.repeat(400))).length).toBe(200);
    expect(describeLogError('')).toBe('未知错误');
  });
});
