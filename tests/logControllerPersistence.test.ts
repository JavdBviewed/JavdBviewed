/**
 * @file logControllerPersistence.test.ts
 * @description utils/logController 桥接测试：重要日志不依赖 console 分类开关，也不重复入库
 * @module tests
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface PersistentEntry {
  level: string;
  message: string;
}

const persistentMock = vi.hoisted(() => ({ entries: [] as PersistentEntry[] }));

vi.mock('../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: PersistentEntry) => {
    persistentMock.entries.push(entry);
  },
}));

vi.mock('../apps/extension/src/utils/storage', () => ({
  getSettings: vi.fn(async () => ({ logging: {} })),
}));

import { installConsoleProxy, uninstallConsoleProxy } from '../apps/extension/src/platform/logging/consoleProxy';
import { log } from '../apps/extension/src/utils/logController';

describe('utils/logController 持久化桥接', () => {
  afterEach(() => {
    uninstallConsoleProxy();
    delete (globalThis as { chrome?: unknown }).chrome;
    delete (globalThis as { __JDB_CONSOLE__?: unknown }).__JDB_CONSOLE__;
    persistentMock.entries.length = 0;
    vi.restoreAllMocks();
  });

  it('writes important logs to the persistent queue even when console proxy is installed', () => {
    installConsoleProxy({
      level: 'INFO',
      categories: { general: { enabled: false, match: () => true, label: 'BG' } },
    });
    (globalThis as { chrome?: unknown }).chrome = { runtime: { id: 'test-extension' } };
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    log.info('同步完成：写入 3 条');

    expect(persistentMock.entries).toHaveLength(1);
    expect(persistentMock.entries[0]).toMatchObject({
      level: 'INFO',
      message: '同步完成：写入 3 条',
    });
  });

  it('does not let consoleProxy write the same important log a second time', () => {
    installConsoleProxy({
      level: 'INFO',
      categories: { general: { enabled: true, match: () => true, label: 'WG' } },
    });
    (globalThis as { chrome?: unknown }).chrome = { runtime: { id: 'test-extension' } };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    log.warn('导入部分失败');

    expect(persistentMock.entries.filter(entry => entry.message.includes('导入部分失败'))).toHaveLength(1);
  });
});