/**
 * @file nativeWriteJournal.test.ts
 * @description 原站写日志存储：记录、按目标读取、裁剪时永不丢弃未确认项
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeWriteJournalEntry, SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
const h = vi.hoisted(() => {
  const rows = new Map<string, Record<string, unknown>>();
  const storeApi = {
    put: async (row: Record<string, unknown>) => { rows.set(row.id as string, { ...row }); },
    add: async (row: Record<string, unknown>) => { rows.set(row.id as string, { ...row }); },
    getAll: async () => [...rows.values()],
    delete: async (id: string) => { rows.delete(id); },
    getKey: async (id: string) => (rows.has(id) ? id : undefined),
  };
  const fakeDb = {
    transaction: () => ({ store: storeApi, done: Promise.resolve(), abort: () => {} }),
  };
  return { rows, fakeDb };
});
vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({ openMultisiteDatabase: async () => h.fakeDb }));
const { appendNativeWriteJournal, readNativeWriteJournal, readNativeWriteJournalFor } = await import('../../apps/extension/src/platform/storage/nativeWriteJournalStore');
const refA: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const refB: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'DEF-002' };
function entry(id: string, result: 'known-success' | 'known-fail' | 'unknown', at: number, ref: SiteMovieRef = refA): NativeWriteJournalEntry {
  return { id, siteId: 'javbus', origin: 'https://www.javbus.com', ref, target: ref.externalId, intent: 'favorite', at, result };
}
beforeEach(() => { h.rows.clear(); });
describe('appendNativeWriteJournal + readNativeWriteJournalFor', () => {
  it('stores entries and returns the target history in ascending time order', async () => {
    await appendNativeWriteJournal(entry('a-1-00000001', 'known-fail', 200, refA));
    await appendNativeWriteJournal(entry('a-2-00000002', 'unknown', 100, refA));
    await appendNativeWriteJournal(entry('b-1-00000003', 'known-success', 150, refB));
    const mine = await readNativeWriteJournalFor(refA);
    expect(mine.map(e => e.id)).toEqual(['a-2-00000002', 'a-1-00000001']);
    expect((await readNativeWriteJournalFor(refB)).map(e => e.id)).toEqual(['b-1-00000003']);
  });
  it('trims the oldest confirmed entries per target but never drops an unknown', async () => {
    for (let i = 0; i < 19; i++) await appendNativeWriteJournal(entry(`a-${i}-000000${i.toString().padStart(2, '0')}`, 'known-success', i, refA));
    await appendNativeWriteJournal(entry('a-ff-000000aa', 'unknown', 900, refA));
    await appendNativeWriteJournal(entry('a-20-00000020', 'known-success', 20, refA));
    const mine = await readNativeWriteJournalFor(refA);
    expect(mine.some(e => e.id === 'a-ff-000000aa')).toBe(true);
    expect(mine.filter(e => e.id.startsWith('a-') && e.id !== 'a-ff-000000aa' && e.id !== 'a-20-00000020').length).toBeLessThanOrEqual(18);
    expect(mine.length).toBeLessThanOrEqual(20);
  });
  it('trims the oldest confirmed entries but keeps a mid-window unknown', async () => {
    await appendNativeWriteJournal(entry('a-0-00000000', 'known-success', 0, refA));
    await appendNativeWriteJournal(entry('a-1-00000001', 'known-success', 1, refA));
    await appendNativeWriteJournal(entry('a-ff-000000bb', 'unknown', 2, refA));
    for (let i = 3; i <= 20; i++) await appendNativeWriteJournal(entry(`a-${i}-000000${i.toString().padStart(2, '0')}`, 'known-success', i, refA));
    const mine = await readNativeWriteJournalFor(refA);
    // 最旧的已确认条（a-0）被裁掉，未确认条始终保留。
    expect(mine.some(e => e.id === 'a-ff-000000bb')).toBe(true);
    expect(mine.some(e => e.id === 'a-0-00000000')).toBe(false);
    expect(mine).toHaveLength(20);
  });
});
