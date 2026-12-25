/**
 * @file nativeWriteJournalStore.ts
 * @description 原站写操作日志的独立存储；unknown 结果由调用侧对账，这里只记录与读取
 * @module platform/storage
 */
import { openMultisiteDatabase as open } from './multisiteDatabase';
import { parseNativeWriteJournalEntry, type NativeWriteJournalEntry, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import { enqueueNativeWriteJournalChange, enqueueNativeWriteJournalDeletion, scheduleEnqueue } from '../../features/cloudSync/enqueueLocalChange';
const LIMIT = 2000;
/** 同一目标（站点+影片）允许保留的最近日志条数；超出时只裁剪最旧的已确认条。 */
const PER_TARGET = 20;
/** 下行回声抑制：远端应用写回时跳过实体入队，否则会再推回云端形成回环。 */
export interface NativeWriteJournalWriteOptions {
  skipCloudEnqueue?: boolean;
}
export async function appendNativeWriteJournal(entry: NativeWriteJournalEntry, options: NativeWriteJournalWriteOptions = {}): Promise<NativeWriteJournalEntry> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readwrite');
  try {
    const store = tx.store;
    await store.put(entry);
    const rows = await store.getAll();
    for (const row of rows) if (!isEntry(row)) throw new Error('原站写记录无效');
    const byTarget = new Map<string, NativeWriteJournalEntry[]>();
    const trimmedIds: string[] = [];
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
        trimmedIds.push(oldest.id);
      }
    }
    if (rows.length > LIMIT) {
      const ordered = [...rows].sort((a, b) => a.at - b.at);
      for (const row of ordered.slice(0, rows.length - LIMIT + 1)) if (row.result !== 'unknown') {
        if (!trimmedIds.includes(row.id)) { await store.delete(row.id); trimmedIds.push(row.id); }
      }
    }
    await tx.done;
    // 本机写入成功后入队实体通道（每次写入一条，unknown 未确认项同样跨端可见）。
    if (options.skipCloudEnqueue !== true) {
      scheduleEnqueue(() => enqueueNativeWriteJournalChange(entry));
      if (trimmedIds.length) scheduleEnqueue(async () => {
        for (const id of trimmedIds) await enqueueNativeWriteJournalDeletion(id);
      });
    }
    return entry;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
/** 单条日志（按 id）；下行 LWW 自比对用，不存在返回 undefined。 */
export async function readNativeWriteJournalEntry(id: string): Promise<NativeWriteJournalEntry | undefined> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readonly');
  try {
    const row = await tx.store.get(id);
    await tx.done;
    return row !== undefined && isEntry(row) ? row : undefined;
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
/** 远端实体写回（下行）：只按 id 落一条，不做本机裁剪、不触发上行入队。 */
export async function upsertNativeWriteJournalFromRemote(entry: NativeWriteJournalEntry): Promise<void> {
  const parsed = parseNativeWriteJournalEntry(entry);
  const tx = (await open()).transaction('nativeWriteJournal', 'readwrite');
  try {
    await tx.store.put(parsed);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* 已结束的事务无需再次中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
/** 远端墓碑（下行）：按 id 物理删行，不触发上行入队。 */
export async function deleteNativeWriteJournalFromRemote(id: string): Promise<void> {
  const tx = (await open()).transaction('nativeWriteJournal', 'readwrite');
  try {
    await tx.store.delete(id);
    await tx.done;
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
