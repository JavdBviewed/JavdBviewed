/**
 * @file runCloudSyncNow.ts
 * @description 扩展侧一键同步：走服务端权威 session（apply + stats/message）
 * @module features/cloudSync
 */
import { createSyncEngine, type SyncSessionProgress } from '@javdb/sync-client';
import type { SyncEntity, SyncSessionCode, SyncSessionStats } from '@javdb/sync-protocol';
import { createChromeCursorStore, setCloudCursorOwner } from './chromeCursorStore';
import { noteSyncRound } from './syncStarvationWatch';
import { hasSyncCursors, listCloudPending } from './chromePendingStore';
import { createExtensionCloudClient } from './createExtensionCloudClient';
import {
  collectLocalSyncEntities,
  countLocalSyncEntities,
  createExtensionEntityStore,
  preparePushQueueStats,
} from './extensionEntityStore';
import { loadCloudSession } from './chromeTokenStore';
import { CREDENTIALS_INVALID_MESSAGE, recoverCloudAuthSession } from './cloudAuthRecovery';
import { loadCloudSettings } from './cloudSettingsStorage';
import { countByType, fillTypeCounts, type TypeCountMap } from './syncStats';
import { clearCloudAutoSyncFailure } from './autoSyncFailureStore';
import { flushIndexReportOutbox, INDEX_REPORT_FAILURE_MESSAGE, INDEX_REPORT_TERMINATED_MESSAGE } from './indexReportOutbox';
import { prepareLocalMediaIndexReplay } from './localMediaIndexSync';
import { filterOutgoingSyncEntities } from './storageItemPolicy';
import { recordSettingsPushStampFromResults } from './settingsSnapshotReplay';
import {
  clearLocalSettingsChangeAfterPush,
  enqueueUnsyncedLocalSettings,
} from './localSettingsChangeGuard';
import { getValue, setValue } from '../../utils/storage';
import { STORAGE_KEYS } from '../../utils/config';
import { readSettingsFieldStamps } from '../../shared/settingsFieldSync';
import { recordLogCenter } from '../../platform/logging/logCenter';

const CLOUD_LOG_CLEANUP_MARKER = 'cloud_sync_log_cleanup_v2';

export type CloudSyncNowResult = {
  /** Server stats.downloaded */
  pulled: number;
  /** Server stats.uploaded */
  pushed: number;
  localEntityCount: number;
  pendingBefore: number;
  enqueuedNow: number;
  localByType: TypeCountMap;
  pendingByType: TypeCountMap;
  /** 本次下行 per-type 计数（零填充：参与统计的类型 0 也出现） */
  downloadedByType: TypeCountMap;
  /** 本次上行 per-type 计数（零填充；Cloud 未上报 per-type 时为空对象） */
  uploadedByType: TypeCountMap;
  /** Server-authoritative fields */
  stats: SyncSessionStats;
  code: SyncSessionCode;
  message: string;
  totalDurationMs: number;
  /** Actual request body bytes after optional gzip compression. */
  requestBytes: number;
  /** JSON UTF-8 bytes before optional gzip compression. */
  uncompressedRequestBytes: number;
  sessionDurationMs: number;
  averageSessionRateBytesPerSecond: number;
};

export type CloudSyncProgress =
  | {
      stage: 'preparing';
      localEntityCount: number;
      pendingCount: number;
    }
  | SyncSessionProgress
  | {
      stage: 'complete';
      totalDurationMs: number;
      requestBytes: number;
      uncompressedRequestBytes: number;
      sessionDurationMs: number;
      averageSessionRateBytesPerSecond: number;
      uploaded: number;
      downloaded: number;
    };

export type CloudSyncNowOptions = {
  onProgress?: (event: CloudSyncProgress) => void;
  signal?: AbortSignal;
  /**
   * 手动「全量兜底」：跳过 pending 空+有游标的增量短路，采集本地全量实体并强制播种推送队列，
   * 由服务端逐实体 LWW 对账（settings 走服务端字段级合并，不会整 blob 冲掉他端）。
   * 日常自动增量链路禁止设置本标志。
   */
  forceFullSnapshot?: boolean;
};

function reportProgress(options: CloudSyncNowOptions, event: CloudSyncProgress): void {
  try {
    options.onProgress?.(event);
  } catch {
    // UI 进度订阅错误不能中断后台同步。
  }
}

async function cleanupDeprecatedCloudLogs(
  api: Awaited<ReturnType<typeof createExtensionCloudClient>>['api'],
  settings: Awaited<ReturnType<typeof loadCloudSettings>>,
  userId: string,
): Promise<void> {
  if (typeof api.cleanupSyncData !== 'function') return;
  const markerId = `${settings.baseUrl}\0${userId || settings.accountIdentifier}`;
  const markers = await getValue<Record<string, boolean>>(CLOUD_LOG_CLEANUP_MARKER, {});
  if (markers[markerId]) return;
  try {
    await api.cleanupSyncData(['log', 'magnet_push_log']);
    await setValue(CLOUD_LOG_CLEANUP_MARKER, { ...markers, [markerId]: true });
  } catch (error) {
    // 旧版 Cloud 没有清理接口时不阻断正常同步，升级 Cloud 后会自动重试。
    console.warn('[Cloud] 历史日志清理未完成，将在下次同步重试', error);
  }
}

export async function runCloudSyncNow(
  options: CloudSyncNowOptions = {},
): Promise<CloudSyncNowResult> {
  if (options.signal?.aborted) throw new DOMException('同步已取消', 'AbortError');
  const startedAt = Date.now();
  let session = await loadCloudSession();
  if (!session?.accessToken) {
    // 会话丢失（如服务端改密撤销全部设备会话）：先凭已存凭据自动重登，
    // 避免把可自动恢复的情况直接抛给用户。
    const recovery = await recoverCloudAuthSession('sync-now');
    if (recovery.outcome === 'already-authenticated' || recovery.outcome === 'recovered') {
      session = await loadCloudSession();
    } else if (recovery.outcome === 'credentials-invalid') {
      throw new Error(CREDENTIALS_INVALID_MESSAGE);
    }
  }
  if (!session?.accessToken) {
    throw new Error('请先登录 Cloud');
  }
  const settings = await loadCloudSettings();
  const deviceId = session.deviceId || settings.deviceId;
  if (!deviceId) {
    throw new Error('缺少设备 ID，请重新登录');
  }
  // 游标按云端账号归属：同地址同登录名但服务端换库（userId 变了）时旧游标对新库无意义，
  // 按无游标处理，让本轮重新播种全量快照，而不是拿旧 seq 去要求新库。
  setCloudCursorOwner(session.userId || null);

  const { api } = await createExtensionCloudClient();
  const reportFlush = await flushIndexReportOutbox(api, { signal: options.signal });
  if (options.signal?.aborted) throw new DOMException('同步已取消', 'AbortError');

  // 本机手动保存后若在入队 / 推送前重载，pending 为空但有游标会跳过本地快照；
  // 这里按持久标记把未同步的 settings 补入队列，避免本地关闭值丢失。
  await enqueueUnsyncedLocalSettings();

  // 10-24 风险 A：pending 空且游标在位（非首登）时全量本地快照无增量意义
  // （ensureInitialPending 有游标即 no-op，引擎推送走 pending 队列），
  // 改轻量计数保持 UI 统计保真；同步语义零改动。
  const pendingBefore = await filterOutgoingSyncEntities(await listCloudPending());
  const skipFullSnapshot = !options.forceFullSnapshot && pendingBefore.length === 0 && (await hasSyncCursors());
  let snapshotForQueue: SyncEntity[];
  let localEntityCount: number;
  let localByType: TypeCountMap;
  if (skipFullSnapshot) {
    const counts = await countLocalSyncEntities();
    snapshotForQueue = [];
    localEntityCount = counts.total;
    localByType = counts.byType;
  } else {
    const snapshot = await collectLocalSyncEntities();
    snapshotForQueue = snapshot;
    localEntityCount = snapshot.length;
    localByType = countByType(snapshot);
  }
  if (options.signal?.aborted) throw new DOMException('同步已取消', 'AbortError');
  // 非跳过路径复用已采快照传入，消除二次全量采集（零语义变化）
  const prep = await preparePushQueueStats(snapshotForQueue, { forceFullSeed: options.forceFullSnapshot });
  const pending = await filterOutgoingSyncEntities(await listCloudPending());
  const pendingByType = countByType(pending as SyncEntity[]);
  const pendingSettingsUpdatedAt = Number(
    pending.find(
      (entity) => entity.type === 'storage_item' && entity.id === 'settings',
    )?.updatedAt,
  ) || 0;
  reportProgress(options, {
    stage: 'preparing',
    localEntityCount,
    pendingCount: pending.length,
  });

  await cleanupDeprecatedCloudLogs(api, settings, session.userId);
  // 本地种子队列已准备完毕；补拉只改变storage_item游标，不触碰pending。
  await prepareLocalMediaIndexReplay();
  const engine = createSyncEngine({
    api,
    local: createExtensionEntityStore(),
    cursors: createChromeCursorStore(),
  });
  const result = await engine.syncSession(deviceId, {
    onProgress: (event) => reportProgress(options, event),
    signal: options.signal,
  });
  const { response } = result;
  // openlist-bidir 增量A：本次会话若成功推送/合并了 settings，落重播参照戳（无 results 或 chrome 不可用时静默）
  await recordSettingsPushStampFromResults(response.results);
  await clearLocalSettingsChangeAfterPush(response.results, pendingSettingsUpdatedAt);
  const settingsResult = (response.results ?? []).find(
    (item) => item.type === 'storage_item' && item.id === STORAGE_KEYS.SETTINGS,
  );
  if (settingsResult || pendingSettingsUpdatedAt > 0) {
    let returnedFieldStamps: Record<string, number> | undefined;
    if (settingsResult?.status === 'merged') {
      const payload = settingsResult.entity.payload && typeof settingsResult.entity.payload === 'object'
        ? settingsResult.entity.payload as Record<string, unknown>
        : {};
      returnedFieldStamps = readSettingsFieldStamps(payload.value);
    }
    recordLogCenter('INFO', '[SYNC] 设置上行回执', {
      status: settingsResult?.status ?? 'not-in-response',
      revision: settingsResult && 'revision' in settingsResult ? Number(settingsResult.revision) || 0 : 0,
      pushedUpdatedAt: pendingSettingsUpdatedAt,
      returnedFieldStamps,
    });
  }
  const totalDurationMs = Date.now() - startedAt;
  const { requestBytes, uncompressedRequestBytes, sessionDurationMs } = result.metrics;
  const averageSessionRateBytesPerSecond =
    sessionDurationMs > 0 ? Math.round((requestBytes * 1_000) / sessionDurationMs) : 0;
  const output: CloudSyncNowResult = {
    pulled: response.stats.downloaded,
    pushed: response.stats.uploaded,
    localEntityCount,
    pendingBefore: prep.pendingCount,
    enqueuedNow: prep.enqueuedNow,
    localByType,
    pendingByType,
    downloadedByType: fillTypeCounts(response.stats.downloadedByType, [
      response.stats.uploadedByType,
      response.stats.rejectedByType,
    ]),
    uploadedByType: fillTypeCounts(response.stats.uploadedByType, [
      response.stats.downloadedByType,
      response.stats.rejectedByType,
    ]),
    stats: response.stats,
    code: response.code,
    message: reportFlush.failed ? `${response.message}；${reportFlush.terminated ? INDEX_REPORT_TERMINATED_MESSAGE : INDEX_REPORT_FAILURE_MESSAGE}` : response.message,
    totalDurationMs,
    requestBytes,
    uncompressedRequestBytes,
    sessionDurationMs,
    averageSessionRateBytesPerSecond,
  };
  reportProgress(options, {
    stage: 'complete',
    totalDurationMs,
    requestBytes,
    uncompressedRequestBytes,
    sessionDurationMs,
    averageSessionRateBytesPerSecond,
    uploaded: response.stats.uploaded,
    downloaded: response.stats.downloaded,
  });
  // 同步成功（含手动/排空链路）统一在此清除最近失败留痕；失败路径不落此步
  await clearCloudAutoSyncFailure();
  // 停摆看护：链路本身成功，但「零下载 + 游标不动 + 无上行积压」连续多轮
  // 说明本机与云端历史条目已脱节（本地删除不入队墓碑的后遗症），需要用户显式重拉。
  try {
    await noteSyncRound({
      cursors: await createChromeCursorStore().get(),
      downloaded: response.stats.downloaded,
      pendingCount: Object.values(pendingByType).reduce((a, b) => a + b, 0),
      now: Date.now(),
    });
  } catch (e) {
    console.warn('[CloudSync] starvation watch failed', e);
  }
  return output;
}
