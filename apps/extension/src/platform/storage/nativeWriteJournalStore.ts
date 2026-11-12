/**
 * @file nativeWriteJournalStore.ts
 * @description 原站写操作日志的独立存储；unknown 结果由调用侧对账，这里只记录与读取
 * @module platform/storage
 */
import { openMultisiteDatabase as open } from './multisiteDatabase';
import { parseNativeWriteJournalEntry, type NativeWriteJournalEntry, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
const LIMIT = 2000;
/** 同一目标（站点+影片）允许保留的最近日志条数；超出时只裁剪最旧的已确认条。 */
const PER_TARGET = 20;
export async function appendNativeWriteJournal(entry: NativeWriteJournalEntry): Promise<NativeWriteJournalEntry> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readwrite');
  try {
    const store = tx.store;
    await store.put(entry);
    const rows = await store.getAll();
    for (const row of rows) if (!isEntry(row)) throw new Error('原站写记录无效');
    const byTarget = new Map<string, NativeWriteJournalEntry[]>();
    for (const row of rows) {
      const key = siteMovieKey(row.ref);
      byTarget.set(key, [...(byTarget.get(key) ?? []), row]);
    }
    for (const group of byTarget.values()) {
      group.sort((a, b) => a.at - b.at);
      while (group.length > PER_TARGET) {
        const oldest = group.shift()!;
        if (oldest.result === 'unknown') break;
        await store.delete(oldest.id);
      }
    }
    if (rows.length > LIMIT) {
      const ordered = [...rows].sort((a, b) => a.at - b.at);
      for (const row of ordered.slice(0, rows.length - LIMIT + 1)) if (row.result !== 'unknown') await store.delete(row.id);
    }
    await tx.done;
    return entry;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
/** 目标最近的日志（按时间升序），含 unknown 未确认项；UI 与守卫都依赖它。 */
export async function readNativeWriteJournalFor(ref: SiteMovieRef): Promise<NativeWriteJournalEntry[]> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readonly');
  try {
    const rows = await tx.store.getAll();
    await tx.done;
    return rows.filter(row => isEntry(row) && row.ref.siteId === ref.siteId && row.ref.kind === ref.kind && row.ref.externalId === ref.externalId)
      .sort((a, b) => a.at - b.at);
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
/** 全部日志（按时间升序）；仅供Dashboard侧审计，条目不带响应体与token。 */
export async function readNativeWriteJournal(): Promise<NativeWriteJournalEntry[]> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readonly');
  try {
    const rows = await tx.store.getAll();
    await tx.done;
    return rows.filter(isEntry).sort((a, b) => a.at - b.at);
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
function isEntry(row: unknown): row is NativeWriteJournalEntry { try { parseNativeWriteJournalEntry(row); return true; } catch { return false; } }
