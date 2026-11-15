/**
 * @file dbMessageRouterViewedCodeIndex.test.ts
 * @description W5b-WP1 只读消息型 DB:VIEWED_CODE_INDEX 投影（滤软删/空番号，trim 番号） @module tests/extension
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({ viewedGetAll: vi.fn(), initDB: vi.fn(() => Promise.resolve({})) }));

vi.mock('../../apps/extension/src/platform/storage/indexedDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/indexedDb')>();
  return { ...actual, ...dbMock };
});

describe('DB:VIEWED_CODE_INDEX route', () => {
  beforeEach(() => {
    vi.resetModules();
    dbMock.viewedGetAll.mockReset();
  });

  afterEach(() => {
    vi.resetModules();
  });

  async function dispatch(): Promise<any> {
    const { registerDbMessageRouter } = await import('../../apps/extension/src/background/dbRouter');
    registerDbMessageRouter();
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
    if (!listener) throw new Error('DB message listener was not registered');
    return new Promise((resolve) => {
      const result = listener({ type: 'DB:VIEWED_CODE_INDEX', payload: {} }, {} as chrome.runtime.MessageSender, resolve);
      expect(result).toBe(true);
    });
  }

  it('projects only live records with a nonblank trimmed videoCode', async () => {
    dbMock.viewedGetAll.mockResolvedValue([
      { id: 'v1', videoCode: ' BBTU-123 ', status: 'viewed' },
      { id: 'v2', videoCode: '', status: 'want' },
      { id: 'v3', videoCode: 'XX-9', status: 'browsed', deletedAt: 5 },
      { id: 'v4', status: 'untracked' },
      null,
    ]);
    const response = await dispatch();
    expect(response).toEqual({
      success: true,
      entries: [{ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }],
    });
  });

  it('returns empty entries for an empty library', async () => {
    dbMock.viewedGetAll.mockResolvedValue([]);
    expect(await dispatch()).toEqual({ success: true, entries: [] });
  });

  it('fails soft on idb error', async () => {
    dbMock.viewedGetAll.mockRejectedValue(new Error('idb broken'));
    const response = await dispatch();
    expect(response.success).toBe(false);
    expect(response.error).toContain('idb broken');
  });
});
