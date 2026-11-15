/**
 * @file siteMovieScan.test.ts
 * @description W5b-WP1 读侧消息型 SITE_MOVIE:SCAN 的守卫、游标循环与截断边界 @module tests/extension
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';

const storeMock = vi.hoisted(() => ({ scanSiteMovieRecords: vi.fn() }));
const senderMock = vi.hoisted(() => ({ isDashboardSenderAllowed: vi.fn(() => true) }));

vi.mock('../../apps/extension/src/platform/storage/siteMovieStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/siteMovieStore')>();
  return { ...actual, scanSiteMovieRecords: storeMock.scanSiteMovieRecords };
});
vi.mock('../../apps/extension/src/platform/browser/dashboardSender', () => ({
  isDashboardSenderAllowed: senderMock.isDashboardSenderAllowed,
}));

function row(key: string, externalId: string): SiteMovieRecord {
  return {
    key,
    schemaVersion: 1,
    ref: { siteId: 'javbus', kind: 'movie', externalId },
    status: 'browsed',
    updatedAt: 1,
    bindingRevision: 0,
  } as SiteMovieRecord;
}

describe('SITE_MOVIE:SCAN route', () => {
  beforeEach(() => {
    storeMock.scanSiteMovieRecords.mockReset();
    senderMock.isDashboardSenderAllowed.mockReturnValue(true);
  });

  afterEach(() => {
    vi.resetModules();
  });

  async function dispatchScan(): Promise<any> {
    const { registerSiteMovieMessageRouter } = await import('../../apps/extension/src/apps/background/siteMovieMessageRouter');
    registerSiteMovieMessageRouter();
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
    if (!listener) throw new Error('site movie listener was not registered');
    return new Promise((resolve) => {
      const result = listener({ type: 'SITE_MOVIE:SCAN' }, {} as chrome.runtime.MessageSender, resolve);
      expect(result).toBe(true);
    });
  }

  it('merges cursor pages in order and advances by the last key', async () => {
    const first = [row('k1', 'BBTU-123'), row('k2', 'BBTU-456')];
    const second = [row('k3', 'SSIS-001')];
    storeMock.scanSiteMovieRecords
      .mockResolvedValueOnce({ records: first, hasMore: true })
      .mockResolvedValueOnce({ records: second, hasMore: false });
    const response = await dispatchScan();
    expect(response).toEqual({ success: true, records: [...first, ...second], truncated: false });
    expect(storeMock.scanSiteMovieRecords).toHaveBeenNthCalledWith(1, undefined);
    expect(storeMock.scanSiteMovieRecords).toHaveBeenNthCalledWith(2, 'k2');
  });

  it('truncates at the 20000-record scan cap and stops paging', async () => {
    let emitted = 0;
    storeMock.scanSiteMovieRecords.mockImplementation(async () => {
      const records = Array.from({ length: 500 }, (_, i) => row(`k${emitted * 500 + i}`, `CODE-${emitted * 500 + i}`));
      emitted += 1;
      return { records, hasMore: true };
    });
    const response = await dispatchScan();
    expect(response.success).toBe(true);
    expect(response.records).toHaveLength(20000);
    expect(response.truncated).toBe(true);
    expect(storeMock.scanSiteMovieRecords).toHaveBeenCalledTimes(40);
  });

  it('rejects non-dashboard senders with a records-page hint', async () => {
    senderMock.isDashboardSenderAllowed.mockReturnValue(false);
    const response = await dispatchScan();
    expect(response.success).toBe(false);
    expect(response.error).toContain('番号库');
    expect(storeMock.scanSiteMovieRecords).not.toHaveBeenCalled();
  });

  it('reports read failure instead of throwing', async () => {
    storeMock.scanSiteMovieRecords.mockRejectedValue(new Error('idb down'));
    const response = await dispatchScan();
    expect(response).toEqual({ success: false, error: '站点记录读取失败，请重试' });
  });
});
