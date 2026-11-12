/**
 * @file nativeWriteHandler.test.ts
 * @description 后台原站写守卫：未确认结果先对账、已确认成功不反向toggle、sender不匹配拒发
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import type { NativeWriteJournalEntry, SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/platform/storage/nativeWriteJournalStore', () => ({
  appendNativeWriteJournal: vi.fn(async (entry: NativeWriteJournalEntry) => entry),
  readNativeWriteJournalFor: vi.fn(async () => []),
  readNativeWriteJournal: vi.fn(async () => []),
}));
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn(async () => DEFAULT_SETTINGS) }));
import { handleNativeWriteRequest } from '../../apps/extension/src/apps/background/nativeWriteHandler';
import { appendNativeWriteJournal, readNativeWriteJournalFor } from '../../apps/extension/src/platform/storage/nativeWriteJournalStore';
const ref: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const URL = 'https://www.javbus.com/ABC-001';
const sender = () => ({ id: chrome.runtime.id, url: URL, origin: 'https://www.javbus.com', frameId: 0, tab: { id: 4 } } as chrome.runtime.MessageSender);
function entry(result: 'known-success' | 'known-fail' | 'unknown', at: number): NativeWriteJournalEntry {
  return { id: `h-${result.slice(0, 3)}-000000${at}`, siteId: 'javbus', origin: 'https://www.javbus.com', ref, target: ref.externalId, intent: 'favorite', at, result };
}
const capability = { siteId: 'javbus', origin: 'https://www.javbus.com', ready: true, probedAt: 1 };
function writeRequest(result: 'known-success' | 'known-fail' | 'unknown', at: number) {
  return { type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: entry(result, at) } as const;
}
beforeEach(() => {
  vi.mocked(readNativeWriteJournalFor).mockReset().mockResolvedValue([]);
  vi.mocked(appendNativeWriteJournal).mockReset();
  vi.mocked(appendNativeWriteJournal).mockImplementation(async value => value);
});
describe('handleNativeWriteRequest', () => {
  it('journals a write when no prior result exists', async () => {
    const response = await handleNativeWriteRequest(writeRequest('known-success', 10), sender(), URL);
    expect(response).toMatchObject({ success: true, nativeJournal: expect.arrayContaining([expect.objectContaining({ result: 'known-success' })]) });
    expect(appendNativeWriteJournal).toHaveBeenCalledTimes(1);
  });
  it('allows a retry after a confirmed failure', async () => {
    vi.mocked(readNativeWriteJournalFor).mockResolvedValue([entry('known-fail', 5)]);
    const response = await handleNativeWriteRequest(writeRequest('known-success', 10), sender(), URL);
    expect(response.success).toBe(true);
    expect(appendNativeWriteJournal).toHaveBeenCalledTimes(1);
  });
  it('refuses to resend while the last result is unconfirmed', async () => {
    vi.mocked(readNativeWriteJournalFor).mockResolvedValue([entry('known-fail', 5), entry('unknown', 6)]);
    const response = await handleNativeWriteRequest(writeRequest('known-success', 10), sender(), URL);
    expect(response).toMatchObject({ success: false, error: '上一次原站写结果未确认，请先核对原站再操作' });
    expect(appendNativeWriteJournal).not.toHaveBeenCalled();
  });
  it('never auto-un-favorites a confirmed favorite', async () => {
    vi.mocked(readNativeWriteJournalFor).mockResolvedValue([entry('known-success', 5)]);
    const response = await handleNativeWriteRequest(writeRequest('known-success', 10), sender(), URL);
    expect(response).toMatchObject({ success: false, error: '本片已有确认的原站收藏写入，如需取消请在原站操作' });
    expect(appendNativeWriteJournal).not.toHaveBeenCalled();
  });
  it('reads the target journal without appending', async () => {
    const history = [entry('known-fail', 5), entry('unknown', 6)];
    vi.mocked(readNativeWriteJournalFor).mockResolvedValue(history);
    const response = await handleNativeWriteRequest({ type: 'SITE_MOVIE:READ_NATIVE_JOURNAL', ref } as const, sender(), URL);
    expect(response).toEqual({ success: true, nativeJournal: history });
    expect(appendNativeWriteJournal).not.toHaveBeenCalled();
  });
  it('rejects a sender whose page no longer matches the movie', async () => {
    const response = await handleNativeWriteRequest(writeRequest('known-success', 10), sender(), 'https://www.javbus.com/XYZ-002');
    expect(response).toMatchObject({ success: false, error: '当前页面与影片不匹配，请刷新后重试' });
    expect(appendNativeWriteJournal).not.toHaveBeenCalled();
  });
  it('rejects a non-top-frame or foreign sender', async () => {
    expect((await handleNativeWriteRequest(writeRequest('known-success', 10), { ...sender(), frameId: 1 }, URL)).success).toBe(false);
    expect((await handleNativeWriteRequest(writeRequest('known-success', 10), { ...sender(), id: 'other' } as chrome.runtime.MessageSender, URL)).success).toBe(false);
  });
});
