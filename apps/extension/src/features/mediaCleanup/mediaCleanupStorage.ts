import { evidenceFromDeletionHistory, evidenceFromLibrary, mergeWatchEvidenceStates } from '../media/watchHistory';
import { mergePersistedWatchEvidence } from '../media/mediaWatchEvidence';
import { STORAGE_KEYS } from '../../utils/config';
import { getValue, setValue } from '../../utils/storage';
import type { EmbyLibraryIndexEntry, EmbyLibraryState } from '../embyLibrary/types';
import { getEntryServerIndexKey } from '../embyLibrary/domain/indexReconcile';
import { getCleanupCopyServerKey } from './mediaCleanupOrphan';
import { recordLogCenter } from '../../platform/logging/logCenter';
import {
  EMPTY_MEDIA_CLEANUP_STATE,
  EMPTY_MEDIA_DELETION_HISTORY,
  enqueueWatchedTitle,
  importHistoricalWatched,
  markCleanupCopyResult,
  resetFailedCleanupCopyToPending,
  migrateLegacy115CleanupState,
  migrateLegacy115DeletionHistory,
  type Legacy115CleanupState,
  type MediaCleanupState,
  type MediaDeletionHistoryState,
} from './mediaCleanupModel';
import {
  applyCleanupWatchEvidence,
  attachMatchingCleanupCopies,
  buildEmbyCleanupSnapshots,
  buildDrive115CleanupSnapshots,
  collectEmbyServerKeys,
  mergeCleanupTitleSnapshots,
  processEmbySyncCleanupState,
  type CleanupWatchEvidenceState,
  type Drive115CleanupLibraryState,
} from './mediaCleanupSync';

export async function loadMediaCleanupState(): Promise<MediaCleanupState> {
  const [current, legacy] = await Promise.all([
    getValue(STORAGE_KEYS.MEDIA_CLEANUP_STATE, EMPTY_MEDIA_CLEANUP_STATE),
    getValue<Legacy115CleanupState>(STORAGE_KEYS.MEDIA_115_CLEANUP_LIST, { items: [], updatedAt: 0 }),
  ]);
  const migrated = migrateLegacy115CleanupState(current, legacy);
  if (migrated !== current) await saveMediaCleanupState(migrated);
  return migrated;
}

export async function saveMediaCleanupState(state: MediaCleanupState): Promise<void> {
  await setValue(STORAGE_KEYS.MEDIA_CLEANUP_STATE, state);
}

export async function loadMediaDeletionHistory(): Promise<MediaDeletionHistoryState> {
  const [current, legacy] = await Promise.all([
    getValue(STORAGE_KEYS.MEDIA_DELETION_HISTORY, EMPTY_MEDIA_DELETION_HISTORY),
    getValue<Legacy115CleanupState>(STORAGE_KEYS.MEDIA_115_CLEANUP_LIST, { items: [], updatedAt: 0 }),
  ]);
  const migrated = migrateLegacy115DeletionHistory(current, legacy);
  if (migrated !== current) await saveMediaDeletionHistory(migrated);
  return migrated;
}

export async function saveMediaDeletionHistory(state: MediaDeletionHistoryState): Promise<void> {
  const previous = await getValue(STORAGE_KEYS.MEDIA_DELETION_HISTORY, EMPTY_MEDIA_DELETION_HISTORY);
  await mergePersistedWatchEvidence(mergeWatchEvidenceStates(evidenceFromDeletionHistory(previous), evidenceFromDeletionHistory(state)));
  await setValue(STORAGE_KEYS.MEDIA_DELETION_HISTORY, state);
}

export async function processPersistedEmbySyncCleanup(input: {
  previous: EmbyLibraryState;
  next: EmbyLibraryState;
  successfulServerKeys: ReadonlySet<string>;
  removedServerKeys?: ReadonlySet<string>;
  now: number;
}): Promise<{ enqueuedCount: number; baselineCount: number }> {
  const [cleanup, history, drive115State] = await Promise.all([
    loadMediaCleanupState(),
    loadMediaDeletionHistory(),
    getValue<Drive115CleanupLibraryState>(STORAGE_KEYS.DRIVE115_LIBRARY_STATE, { entries: [], updatedAt: 0 }),
  ]);
  const result = processEmbySyncCleanupState({
    ...input,
    cleanup,
    history,
    additionalTitles: buildDrive115CleanupSnapshots(drive115State),
  });
  await Promise.all([
    saveMediaCleanupState(result.cleanup),
    saveMediaDeletionHistory(result.history),
  ]);
  if (result.enqueuedCount > 0) {
    recordLogCenter('INFO', '[MEDIA] 媒体库同步后加入待清理', {
      enqueuedCount: result.enqueuedCount,
      baselineCount: result.baselineCount,
    });
  }
  return {
    enqueuedCount: result.enqueuedCount,
    baselineCount: result.baselineCount,
  };
}

export async function enqueueCompletedPlayback(input: {
  code: string;
  title?: string;
  source: 'emby' | 'jellyfin' | 'drive115';
  copyId: string;
  serverName?: string;
  serverUrl?: string;
  serverId?: string;
  itemId?: string;
  fileId?: string;
  pickCode?: string;
  fileName?: string;
  folderPath?: string;
  watchedAt?: number;
}): Promise<{ added: boolean; state: MediaCleanupState }> {
  const code = String(input.code || '').trim().toUpperCase();
  const copyId = String(input.copyId || '').trim();
  if (!code || !copyId) throw new Error('缺少影片或来源副本标识');
  const now = input.watchedAt || Date.now();
  const state = await loadMediaCleanupState();
  const nowMs = Date.now();
  const result = enqueueWatchedTitle(state, {
    titleId: code,
    code,
    title: String(input.title || code).trim() || code,
    copies: [{
      copyId,
      source: input.source === 'drive115' ? '115' : input.source,
      serverName: input.serverName,
      serverUrl: input.serverUrl,
      serverId: input.serverId,
      itemId: input.itemId,
      fileId: input.fileId,
      pickCode: input.pickCode,
      fileName: input.fileName,
      folderPath: input.folderPath,
      watchedAt: now,
      lastFoundAt: now,
    }],
  }, nowMs);
  await saveMediaCleanupState(result.state);
  return result;
}

/**
 * 操作记录里「失败」副本的重试入口：重置状态后立即执行删除，返回真实删除结果。
 * 用户无需再回到待处理手动确认一次；只有 failed 状态的副本可重试（幂等）。
 */
export async function retryFailedCleanupCopy(input: {
  titleId: string;
  copyId: string;
  deleteCopy: (copy: MediaCleanupState['items'][string]['copies'][string]) => Promise<{
    ok: boolean;
    message: string;
  }>;
}): Promise<{ ok: boolean; changed: boolean; message: string }> {
  const cleanup = await loadMediaCleanupState();
  const next = resetFailedCleanupCopyToPending({
    cleanup,
    titleId: input.titleId,
    copyId: input.copyId,
  });
  if (!next.changed) {
    recordLogCenter('INFO', '[MEDIA] 重试媒体清理跳过：该副本当前不是失败状态');
    return { ok: true, changed: false, message: '该副本当前不是失败状态，无需重试' };
  }
  await saveMediaCleanupState(next.cleanup);
  const executed = await executeQueuedCleanupCopy({
    titleId: input.titleId,
    copyId: input.copyId,
    deleteCopy: input.deleteCopy,
  });
  return { ok: executed.ok, changed: true, message: executed.message };
}

export async function executeQueuedCleanupCopy(input: {
  titleId: string;
  copyId: string;
  deleteCopy: (copy: MediaCleanupState['items'][string]['copies'][string]) => Promise<{
    ok: boolean;
    message: string;
  }>;
}): Promise<{ ok: boolean; message: string; cleanup: MediaCleanupState }> {
  const [cleanup, history] = await Promise.all([
    loadMediaCleanupState(),
    loadMediaDeletionHistory(),
  ]);
  const copy = cleanup.items[input.titleId]?.copies[input.copyId];
  if (!copy) {
    recordLogCenter('WARN', '[MEDIA] 媒体清理跳过：待清理副本不存在或已移除');
    return { ok: false, message: '待清理副本不存在或已移除', cleanup };
  }
  // Preserve facts before an irreversible provider deletion, including deletion failure/retry.
  await mergePersistedWatchEvidence(evidenceFromDeletionHistory({ records: { retained: { code: input.titleId, copies: [copy] } } }));
  const result = await input.deleteCopy(copy);
  const next = markCleanupCopyResult({
    cleanup,
    history,
    titleId: input.titleId,
    copyId: input.copyId,
    success: result.ok,
    error: result.ok ? undefined : result.message,
    message: result.ok ? result.message : undefined,
  });
  await Promise.all([
    saveMediaCleanupState(next.cleanup),
    saveMediaDeletionHistory(next.history),
  ]);
  recordLogCenter(
    result.ok ? 'INFO' : 'ERROR',
    `[MEDIA] 媒体清理${result.ok ? '完成' : '失败'}：${result.message || '无返回信息'}`,
  );
  return { ok: result.ok, message: result.message, cleanup: next.cleanup };
}

/** 清除失效条目（B：清理面板孤儿副本）的操作记录文案 */
export const CLEAR_INVALID_SOURCE_MESSAGE = '来源已失效，清除失效条目';

/**
 * 清除来源已失效的副本（10-26-emby-index-reconcile）：
 * - 删 emby_library_state 中对应索引条目（同 code + 来源键 + itemId），空 code 键整体移除；
 * - 副本置 skipped 并写操作记录「来源已失效，清除失效条目」（经「操作记录」tab 展示）；
 * - 不动来源、不联网；仅状态有变化才写回。
 * 缺失 / 已终态（deleted/skipped）/ 115 或无地址副本 → 计入 skippedCount。
 */
export async function clearInvalidSourceCopies(input: {
  targets: Array<{ titleId: string; copyId: string }>;
}): Promise<{ clearedCount: number; removedEntryCount: number; skippedCount: number }> {
  const [state, libraryState] = await Promise.all([
    loadMediaCleanupState(),
    getValue<EmbyLibraryState>(STORAGE_KEYS.EMBY_LIBRARY_STATE, { entries: {}, updatedAt: 0 }),
  ]);
  const now = Date.now();
  const entries: Record<string, EmbyLibraryIndexEntry[]> = { ...(libraryState.entries || {}) };
  const items = { ...state.items };
  const catalog = { ...libraryState.catalog };
  let clearedCount = 0;
  let removedEntryCount = 0;
  let skippedCount = 0;
  let libraryChanged = false;

  for (const target of input.targets) {
    const item = items[target.titleId];
    const copy = item?.copies[target.copyId];
    if (!copy) {
      skippedCount += 1;
      continue;
    }
    if (copy.status === 'deleted' || copy.status === 'skipped') {
      skippedCount += 1;
      continue;
    }
    const serverKey = getCleanupCopyServerKey(copy);
    if (!serverKey) {
      skippedCount += 1;
      continue;
    }

    const codeEntries = entries[item.code];
    if (codeEntries && codeEntries.length > 0) {
      const kept = codeEntries.filter((entry) => {
        if (getEntryServerIndexKey(entry) !== serverKey) return true;
        if (copy.itemId && entry.itemId !== copy.itemId) return true;
        return false;
      });
      if (kept.length < codeEntries.length) {
        removedEntryCount += codeEntries.length - kept.length;
        if (kept.length === 0) delete entries[item.code];
        else entries[item.code] = kept;
        libraryChanged = true;
      }
    }

    for (const [id, entry] of Object.entries(catalog)) {
      if (getEntryServerIndexKey(entry) === serverKey && (!copy.itemId || entry.itemId === copy.itemId)) {
        delete catalog[id];
        libraryChanged = true;
      }
    }
    items[target.titleId] = {
      ...item,
      updatedAt: now,
      copies: {
        ...item.copies,
        [target.copyId]: {
          ...copy,
          status: 'skipped',
          message: CLEAR_INVALID_SOURCE_MESSAGE,
          error: undefined,
          updatedAt: now,
        },
      },
    };
    clearedCount += 1;
  }

  if (clearedCount > 0 || libraryChanged) {
    const next: MediaCleanupState = { ...state, items, updatedAt: now };
    await mergePersistedWatchEvidence(evidenceFromLibrary(libraryState));
    await Promise.all([
      saveMediaCleanupState(next),
      ...(libraryChanged ? [setValue(STORAGE_KEYS.EMBY_LIBRARY_STATE, { ...libraryState, ...(libraryState.catalog ? { catalog } : {}), entries })] : []),
    ]);
  }
  recordLogCenter('INFO', '[MEDIA] 清理来源已失效副本', {
    clearedCount,
    removedEntryCount,
    skippedCount,
  });
  return { clearedCount, removedEntryCount, skippedCount };
}

export async function importHistoricalWatchedFromCurrentLibrary(): Promise<{
  enqueuedCount: number;
  convergedCount: number;
  state: MediaCleanupState;
}> {
  const [cleanup, libraryState, drive115State, watchEvidence] = await Promise.all([
    loadMediaCleanupState(),
    getValue<EmbyLibraryState>(STORAGE_KEYS.EMBY_LIBRARY_STATE, { entries: {}, updatedAt: 0 }),
    getValue<Drive115CleanupLibraryState>(STORAGE_KEYS.DRIVE115_LIBRARY_STATE, { entries: [], updatedAt: 0 }),
    getValue<CleanupWatchEvidenceState>(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, { version: 2, titles: {} }),
  ]);
  const snapshots = applyCleanupWatchEvidence(
    mergeCleanupTitleSnapshots([
      buildEmbyCleanupSnapshots(
      libraryState,
      collectEmbyServerKeys(libraryState),
      ),
      buildDrive115CleanupSnapshots(drive115State),
    ]),
    watchEvidence,
  );
  const result = importHistoricalWatched(cleanup, snapshots);
  await saveMediaCleanupState(result.state);
  recordLogCenter('INFO', '[MEDIA] 导入历史已观看到待清理', {
    enqueuedCount: result.enqueuedCount,
    convergedCount: result.convergedCount,
  });
  return {
    enqueuedCount: result.enqueuedCount,
    convergedCount: result.convergedCount,
    state: result.state,
  };
}
