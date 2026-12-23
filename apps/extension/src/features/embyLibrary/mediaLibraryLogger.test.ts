/**
 * @file mediaLibraryLogger.test.ts
 * @description 媒体库日志测试：重要级别走日志中心队列，DEBUG 只留在控制台
 * @module features/embyLibrary
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface PersistentEntry {
  level: string;
  message: string;
  data?: unknown;
}

const persistentMock = vi.hoisted(() => ({ entries: [] as PersistentEntry[] }));

vi.mock('../../platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: PersistentEntry) => {
    persistentMock.entries.push(entry);
  },
}));

import { mediaLog } from './mediaLibraryLogger';

describe('mediaLibraryLogger', () => {
  afterEach(() => {
    persistentMock.entries.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writes important media logs to the log center queue', () => {
    vi.stubGlobal('chrome', { runtime: { id: 'test-extension', sendMessage: vi.fn() } });
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    mediaLog.info('媒体库同步完成 ABP-123', { indexed: 1 });

    expect(persistentMock.entries).toHaveLength(1);
    expect(persistentMock.entries[0]).toMatchObject({
      level: 'INFO',
      message: '[MEDIA] 媒体库同步完成 番号',
    });
    expect(infoSpy).toHaveBeenCalledWith('[MEDIA] 媒体库同步完成 番号', { indexed: 1 });
  });

  it('keeps DEBUG media logs console-only', () => {
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    mediaLog.debug('媒体库索引进度', { indexed: 2 });

    expect(persistentMock.entries).toHaveLength(0);
    expect(debugSpy).toHaveBeenCalledWith('[MEDIA] 媒体库索引进度', { indexed: 2 });
  });
});