import { withSourceMovieRelationWrite } from './sourceMovieRelationLock';
/** @file sourceBackupStore.ts @description 来源资料多站点快照与保留当前数据的原子导入 @module platform/storage */
import { openMultisiteDatabase } from './multisiteDatabase';
import { normalizeSourceBackupMovieStates, type SourceLibraryBackup, type SourceBackupImportSummary } from '../../shared/protocols/sourceLibraryBackup';
import type { NativeWriteJournalEntry, SiteMovieRecord } from '../../shared/protocols/siteMovie';
import { actorKey, type SourceDiscoveredWork, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
/* 3b 实体通道钩子：静态 import，同 siteMovieStore 纪律。 */
import { scheduleEnqueue, enqueueNativeWriteJournalChange, enqueueSiteMovieChanges } from '../../features/cloudSync/enqueueLocalChange';
import { noteSourceDiscoveryStateChanges, noteSourceDiscoveryWorks, noteSourceHeadCaptured, noteSourceSubscriptionChange } from '../../features/siteData/siteDataWriteHook';
const stores = ['movieStates', 'sourceHeads', 'sourceObservations', 'sourceSubscriptions', 'sourceWorks', 'nativeWriteJournal'] as const;

export async function readSourceLibraryBackup(): Promise<SourceLibraryBackup> {
  const tx = (await openMultisiteDatabase()).transaction([...stores], 'readonly');
  try {
    const [movieStates, sourceHeads, sourceObservations, sourceSubscriptions, sourceWorks, nativeWriteJournal] = await Promise.all([
      tx.objectStore('movieStates').getAll(), tx.objectStore('sourceHeads').getAll(), tx.objectStore('sourceObservations').getAll(),
      tx.objectStore('sourceSubscriptions').getAll(), tx.objectStore('sourceWorks').getAll(), tx.objectStore('nativeWriteJournal').getAll(),
    ]);
    await tx.done;
    return { format: 'javdb-source-library', version: 6, exportedAt: Date.now(), movieStates: normalizeSourceBackupMovieStates(movieStates), sourceHeads, sourceObservations, sourceSubscriptions, sourceWorks, nativeWriteJournal };
  } catch (error) { await tx.done.catch(() => {}); throw error; }
}
/** 调用者先完整验证；本机已存在的键整条/整链保留，不比较跨设备采集版本。 */
export async function importSourceLibraryBackup(backup: SourceLibraryBackup): Promise<SourceBackupImportSummary> {
  return withSourceMovieRelationWrite(() => importMissingSources(backup));
}

async function importMissingSources(backup: SourceLibraryBackup): Promise<SourceBackupImportSummary> {
  const tx = (await openMultisiteDatabase()).transaction([...stores], 'readwrite');
  const summary: SourceBackupImportSummary = { addedSubscriptions: 0, keptSubscriptions: 0, addedWorks: 0, keptWorks: 0, addedStates: 0, keptStates: 0, addedSources: 0, keptSources: 0, addedObservations: 0, addedJournal: 0, keptJournal: 0 };
  const importedStates: SiteMovieRecord[] = [];
  const importedJournalRows: NativeWriteJournalEntry[] = [];
  const importedHeadRows: SourceLibraryBackup['sourceHeads'] = [];
  try {
    for (const row of backup.movieStates) {
      if (await tx.objectStore('movieStates').getKey(row.key) !== undefined) summary.keptStates++;
      else { await tx.objectStore('movieStates').add(row); summary.addedStates++; importedStates.push(row); }
    }
    const added = new Set<string>();
    for (const row of backup.sourceHeads) {
      if (await tx.objectStore('sourceHeads').getKey(row.key) !== undefined) summary.keptSources++;
      else { await tx.objectStore('sourceHeads').add(row); added.add(row.key); summary.addedSources++; importedHeadRows.push(row); }
    }
    for (const row of backup.sourceObservations) if (added.has(row.headKey)) {
      await tx.objectStore('sourceObservations').add(row); summary.addedObservations++;
    }
    const addedSubscriptionRows: SourceSubscription[] = [];
    const addedWorkRows: SourceDiscoveredWork[] = [];
    for (const row of backup.sourceSubscriptions ?? []) {
      if (await tx.objectStore('sourceSubscriptions').getKey(row.key) !== undefined) summary.keptSubscriptions++;
      else { await tx.objectStore('sourceSubscriptions').add(row);summary.addedSubscriptions++; addedSubscriptionRows.push(row); }
    }
    for (const row of backup.sourceWorks ?? []) {
      if (await tx.objectStore('sourceWorks').getKey(row.key) !== undefined) summary.keptWorks++;
      else { await tx.objectStore('sourceWorks').add(row);summary.addedWorks++; addedWorkRows.push(row); }
    }
    for (const row of backup.nativeWriteJournal ?? []) {
      if (await tx.objectStore('nativeWriteJournal').getKey(row.id) !== undefined) summary.keptJournal = (summary.keptJournal ?? 0) + 1;
      else { await tx.objectStore('nativeWriteJournal').add(row); summary.addedJournal = (summary.addedJournal ?? 0) + 1; importedJournalRows.push(row); }
    }
    await tx.done;
    /* 3b 实体通道钩子：仅新导入行入队（保留的既有行本机早已入过，重放无意义且幂等过滤）。 */
    if (importedStates.length) scheduleEnqueue(() => enqueueSiteMovieChanges(importedStates));
    // 原站写日志跨端守卫：WebDAV 新恢复进来的记录同样补发 Cloud 实体（保留的既有行不重发）。
    if (importedJournalRows.length) {
      scheduleEnqueue(async () => {
        for (const row of importedJournalRows) await enqueueNativeWriteJournalChange(row);
      });
    }
    // 来源资料当前值跨端一致：恢复新增的 sourceHeads 也补发 site-data observe，保留的既有行不重发。
    for (const row of importedHeadRows) void noteSourceHeadCaptured(row).catch(() => {});
    /* site-data 通道：新导入的订阅/发现作品同样补发（保留的既有行不重发）。 */
    for (const row of addedSubscriptionRows) void noteSourceSubscriptionChange({ next: row }).catch(() => {});
    if (addedWorkRows.length) {
      void (async () => {
        const db = await openMultisiteDatabase();
        for (const row of addedWorkRows) {
          await noteSourceDiscoveryStateChanges({ changes: [{ next: row }] });
          for (const source of row.sources) {
            const sub = await db.get('sourceSubscriptions', actorKey(source.ref));
            if (!sub || !Number.isSafeInteger(sub.revision) || sub.revision < 1) continue;
            await noteSourceDiscoveryWorks({ changes: [{ next: row }], subscriptionRef: source.ref, subscriptionRevision: sub.revision });
          }
        }
      })().catch(() => {});
    }
    return summary;
  } catch (error) {
    try { tx.abort(); } catch { /* 事务可能已中止。 */ }
    await tx.done.catch(() => {}); throw error;
  }
}
