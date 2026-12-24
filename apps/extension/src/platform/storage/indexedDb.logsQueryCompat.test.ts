/**
 * @file indexedDb.logsQueryCompat.test.ts
 * @description 日志类别/来源筛选兼容历史条目（旧 category/source 为 GENERAL 时按消息重新归类）
 * @module platform/storage
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const initDB = vi.fn();

vi.mock('./indexedDbConnection', () => ({
  initDB,
  resetDBConnection: vi.fn(),
}));

vi.mock('../../utils/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/storage')>();
  return { ...actual, getSettings: vi.fn(async () => ({ logging: {} })) };
});

vi.mock('../../features/cloudSync/enqueueLocalChange', () => ({
  enqueueVideoChange: vi.fn(),
  scheduleEnqueue: vi.fn(),
}));

interface StoredLog {
  level: string;
  message: string;
  category: string;
  source: string;
  timestampMs: number;
}

function createFakeDb(records: StoredLog[]) {
  const openCursor = async (_range: unknown, dir: string) => {
    const sorted = [...records].sort((a, b) => (dir === 'prev' ? b.timestampMs - a.timestampMs : a.timestampMs - b.timestampMs));
    let index = 0;
    const next = (): { value: StoredLog; continue: () => Promise<unknown> } | null => {
      if (index >= sorted.length) return null;
      const value = sorted[index];
      index += 1;
      return { value, continue: async () => next() };
    };
    return next();
  };
  const store = {
    index: vi.fn(() => ({ openCursor })),
  };
  return {
    transaction: vi.fn(() => ({ store })),
  };
}

const records: StoredLog[] = [
  { level: 'ERROR', message: '[cloudSync] 旧同步失败', category: 'GENERAL', source: 'GENERAL', timestampMs: 300 },
  { level: 'ERROR', message: '[115Trace] 离线推送失败', category: 'GENERAL', source: 'GENERAL', timestampMs: 200 },
  { level: 'INFO', message: '普通日志', category: 'GENERAL', source: 'GENERAL', timestampMs: 100 },
];

describe('logsQuery 历史兼容筛选', () => {
  beforeEach(() => {
    initDB.mockReset();
    initDB.mockResolvedValue(createFakeDb(records));
  });

  it('类别筛选按消息重新归类，命中旧 GENERAL 条目', async () => {
    const { logsQuery } = await import('./indexedDb');
    const result = await logsQuery({ category: 'SYNC' });
    expect(result.total).toBe(1);
    expect(result.items[0]?.message).toContain('cloudSync');
  });

  it('来源筛选按消息重新归类，命中旧 GENERAL 条目', async () => {
    const { logsQuery } = await import('./indexedDb');
    const result = await logsQuery({ source: 'DRIVE115' });
    expect(result.total).toBe(1);
    expect(result.items[0]?.message).toContain('115Trace');
  });

  it('GENERAL 筛选不包含可归入其他类别的旧条目', async () => {
    const { logsQuery } = await import('./indexedDb');
    const result = await logsQuery({ category: 'GENERAL' });
    expect(result.total).toBe(1);
    expect(result.items[0]?.message).toBe('普通日志');
  });
});