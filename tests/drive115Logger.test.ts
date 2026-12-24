/**
 * @file drive115Logger.test.ts
 * @description Drive115AppLogger 测试：本地池 + 全局日志中心（脱敏、白名单字段）
 * @module tests/tests
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

interface PersistentEntry {
  level: string;
  message: string;
  data?: Record<string, unknown>;
}

const persistentMock = vi.hoisted(() => ({ entries: [] as PersistentEntry[] }));

vi.mock('../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: PersistentEntry) => {
    persistentMock.entries.push(entry);
  },
}));

function installChromeStub(sentMessages: Array<{ type: string; payload?: any }>): () => void {
  const originalChrome = (globalThis as any).chrome;
  (globalThis as any).chrome = {
    runtime: {
      id: 'test-runtime',
      lastError: null,
      sendMessage: (message: { type: string; payload?: any }, callback?: (response: any) => void) => {
        sentMessages.push(message);
        callback?.({ success: true });
      },
    },
    storage: {
      local: {
        get: (_keys: any, callback: (result: Record<string, any>) => void) => callback({}),
        set: (_value: any, callback?: () => void) => callback?.(),
      },
    },
  };
  return () => {
    (globalThis as any).chrome = originalChrome;
  };
}

describe('Drive115AppLogger', () => {
  afterEach(() => {
    persistentMock.entries.length = 0;
  });

  it('writes push logs to the dedicated magnet log pool and global log center', async () => {
    const sentMessages: Array<{ type: string; payload?: any }> = [];
    const restoreChrome = installChromeStub(sentMessages);
    try {
      const { Drive115AppLogger } = await import('../apps/extension/src/features/drive115/app/logger.ts');
      const logger = new Drive115AppLogger();

      await logger.logPushSuccess({
        source: 'test',
        videoId: 'ABC-115',
        magnetName: 'ABC-115 sample',
        magnetUrl: 'magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678',
        pageUrl: 'https://javdb.com/v/test',
        wpPathId: '0',
      });

      const magnetLogMessage = sentMessages.find((message) => message.type === 'DB:MAGNET_PUSH_LOGS_ADD');
      expect(magnetLogMessage).toBeTruthy();
      expect(magnetLogMessage?.payload.entry.type).toBe('push_success');
      expect(magnetLogMessage?.payload.entry.videoId).toBe('ABC-115');
      expect(magnetLogMessage?.payload.entry.data.magnetName).toBe('ABC-115 sample');
      expect(sentMessages.some((message) => message.type === 'log-message')).toBe(false);

      const globalEntry = persistentMock.entries.find((entry) => entry.message.includes('115 推送成功'));
      expect(globalEntry).toBeTruthy();
      expect(globalEntry?.level).toBe('INFO');
      expect(globalEntry?.message).toContain('[115] ');
      expect(globalEntry?.message).not.toContain('ABC-115');
      expect(globalEntry?.message).toMatch(/推送成功: 番号/);
      expect(JSON.stringify(globalEntry?.data ?? {})).not.toContain('magnet:');
      expect(JSON.stringify(globalEntry?.data ?? {})).not.toContain('javdb.com');
    } finally {
      restoreChrome();
    }
  });

  it('writes failure summaries through the global log center without sensitive payload', async () => {
    const sentMessages: Array<{ type: string; payload?: any }> = [];
    const restoreChrome = installChromeStub(sentMessages);
    try {
      const { Drive115AppLogger } = await import('../apps/extension/src/features/drive115/app/logger.ts');
      await new Drive115AppLogger().logPushFailed({
        source: 'test',
        videoId: 'ABC-115',
        magnetName: 'ABC-115 sample',
        magnetUrl: 'magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678',
        pageUrl: 'https://javdb.com/v/test',
        error: 'push failed for ABP-999',
        response: { secret: 'must-not-be-logged' },
      });

      const entry = persistentMock.entries.find((candidate) => candidate.message.includes('115 推送失败'));
      expect(entry?.level).toBe('ERROR');
      expect(entry?.message).not.toContain('ABC-115');
      expect(entry?.data?.error).toBe('push failed for 番号');
      expect(JSON.stringify(entry?.data ?? {})).not.toContain('must-not-be-logged');
      expect(JSON.stringify(entry?.data ?? {})).not.toContain('magnet:');
    } finally {
      restoreChrome();
    }
  });
});