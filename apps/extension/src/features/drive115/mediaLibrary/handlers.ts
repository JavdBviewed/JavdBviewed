/**
 * @file handlers.ts
 * @description 115 媒体库索引 background / 消息处理
 * @module features/drive115/mediaLibrary
 */
import { STORAGE_KEYS } from '../../../utils/config';
import { getSettings, getValue, saveSettings, setValue } from '../../../utils/storage';
import { mediaLog } from '../../embyLibrary/mediaLibraryLogger';
import { getDrive115V2Service, type Drive115V2FileListResponse } from '../v2';
import { is115TokenInvalidCode } from '../v2/errorCodes';
import { getDrive115GateService } from '../gate/backgroundGateService';
import {
  DRIVE115_GATE_REASONS,
  resolveDrive115AccountKeyFromSettings,
  type Drive115GateStatusView,
} from '../gate/gateProtocol';
import type { ExtensionSettings } from '../../../types';
import { clampScanDepth, indexDrive115Roots } from './indexer';
import {
  createDrive115GateBlockInfo,
  readDrive115GateBlockResult,
  type Drive115GateBlockInfo,
} from './rateLimit';
import { queueDrive115SourceReports, reconcileDrive115IndexSources } from './cloudIndexReports';
import { NFO_SUMMARY_SCHEMA_VERSION, parseNfoSummary } from './parseEntryMeta';
import {
  clearDrive115IndexCheckpoint,
  isDrive115IndexDirManifestUsable,
  loadDrive115IndexCheckpoint,
  loadDrive115IndexDirManifest,
  loadDrive115LibraryState,
  saveDrive115IndexCheckpoint,
  saveDrive115IndexDirManifest,
  saveDrive115LibraryState,
} from './store';
import { createLatestValueWriter, type LatestValueWriter } from './latestValueWriter';
import {
  DEFAULT_DRIVE115_LIBRARY_STATS,
  type Drive115IndexCheckpoint,
  type Drive115IndexDirManifest,
  type Drive115IndexReport,
  type Drive115IndexProgressSnapshot,
  type Drive115IndexResult,
  type Drive115LibraryIndexState,
  type Drive115MediaLibraryRoot,
} from './types';

type SendResponse = (response: unknown) => void;

type Drive115SettingsRecord = Record<string, unknown> & {
  mediaLibraryRoots?: unknown;
  mediaLibraryScanDepth?: unknown;
};

type Drive115IndexOptions = {
  rootCids?: string[];
  /** 勾选「本次重新扫描目录结构」时忽略 24 小时目录清单缓存，全量重新发现。 */
  rescanDirectoryStructure?: boolean;
};

export const DRIVE115_LIBRARY_INDEX_RESUME_ALARM = 'drive115-library-index-resume';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

function readRawCode(raw: Drive115V2FileListResponse | undefined): number | undefined {
  const code = Number(raw?.code);
  return Number.isFinite(code) && code > 0 ? code : undefined;
}

/** 下一个 UTC 日 00:00 的 Unix 毫秒（日预算耗尽后的重试时间） */
function nextUtcDayStart(ms: number): number {
  return (Math.floor(ms / 86_400_000) + 1) * 86_400_000;
}

/**
 * 把闸门 status 快照折算成「当前是否被闸门拒绝」。
 * 只看账号冷却/探测租约/桶退避/（可选）桶间距/日预算，与 gate reserve 的判定口径一致。
 */
function readGateBlockFromStatus(
  status: Drive115GateStatusView,
  bucket: 'media-scan' | 'auth-refresh',
  includeSpacing: boolean,
): Drive115GateBlockInfo | null {
  const nowMs = typeof status.now === 'number' && Number.isFinite(status.now) ? status.now : Date.now();
  if (status.isCoolingDown) {
    return createDrive115GateBlockInfo(DRIVE115_GATE_REASONS.COOLDOWN_770004, {
      retryAt: status.cooldownUntil,
      cooldownUntil: status.cooldownUntil,
      cooldownStreak: status.cooldownStreak,
    });
  }
  if (status.probeInFlightUntil > nowMs) {
    return createDrive115GateBlockInfo(DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT, {
      retryAt: status.probeInFlightUntil,
    });
  }
  const bucketStatus = status.buckets?.[bucket];
  if (!bucketStatus) return null;
  if (bucketStatus.retryAt > nowMs) {
    return createDrive115GateBlockInfo(DRIVE115_GATE_REASONS.BUCKET_BACKOFF, {
      retryAt: bucketStatus.retryAt,
    });
  }
  if (includeSpacing && bucketStatus.nextAllowedAt > nowMs) {
    return createDrive115GateBlockInfo(DRIVE115_GATE_REASONS.REQUEST_SPACING, {
      retryAt: bucketStatus.nextAllowedAt,
    });
  }
  if (bucketStatus.dayRemaining <= 0) {
    return createDrive115GateBlockInfo(DRIVE115_GATE_REASONS.DAILY_BUDGET, {
      retryAt: nextUtcDayStart(nowMs),
    });
  }
  return null;
}

/** 读取后台闸门单例的当前状态；读取失败不阻断（真正发请求时由闸门 fail-closed 兜底）。 */
async function readGateBlockFromService(
  accountKey: string,
  bucket: 'media-scan' | 'auth-refresh',
  includeSpacing: boolean,
): Promise<Drive115GateBlockInfo | null> {
  try {
    const response = await getDrive115GateService().status({ accountKey });
    if (!response.success) return null;
    return readGateBlockFromStatus(response.status, bucket, includeSpacing);
  } catch {
    return null;
  }
}

/** listFiles 结果的闸门拒绝形状（indexer 据此立即停止、保留断点，不记普通 list_failed）。 */
function toGateBlockedListResult(block: Drive115GateBlockInfo) {
  return {
    success: false,
    message: block.message,
    gateBlocked: true,
    reason: block.reason,
    code: block.code,
    retryAt: block.retryAt,
    ...(typeof block.cooldownUntil === 'number' && block.cooldownUntil > 0
      ? { cooldownUntil: block.cooldownUntil }
      : {}),
    ...(typeof block.cooldownStreak === 'number' && block.cooldownStreak > 0
      ? { cooldownStreak: block.cooldownStreak }
      : {}),
    ...(block.probe ? { probe: true } : {}),
  };
}

/** 下载/解析类接口的闸门拒绝响应字段（与 listFiles 同口径，调用方不重试）。 */
function gateBlockedResponseFields(block: Drive115GateBlockInfo): Record<string, unknown> {
  return {
    gateBlocked: true,
    reason: block.reason,
    code: block.code,
    retryAt: block.retryAt,
    ...(typeof block.cooldownUntil === 'number' && block.cooldownUntil > 0
      ? { cooldownUntil: block.cooldownUntil }
      : {}),
    ...(typeof block.cooldownStreak === 'number' && block.cooldownStreak > 0
      ? { cooldownStreak: block.cooldownStreak }
      : {}),
  };
}

let indexingPromise: Promise<Drive115IndexResult> | null = null;
let cancelIndexRequested = false;
let indexAbortController: AbortController | null = null;
const INDEX_HISTORY_LIMIT = 20;
const PARTIAL_STATE_PERSIST_INTERVAL_MS = 2_000;
const INDEX_PROGRESS_PERSIST_INTERVAL_MS = 500;
const INDEX_TOKEN_RECHECK_INTERVAL_MS = 30_000;

function log115(level: 'info' | 'warn' | 'error' | 'debug', message: string, data?: unknown): void {
  const text = `[115] ${message}`;
  if (level === 'error') mediaLog.error(text, data);
  else if (level === 'warn') mediaLog.warn(text, data);
  else if (level === 'debug') mediaLog.debug(text, data);
  else mediaLog.info(text, data);
}

const indexProgressWriter = createLatestValueWriter<Drive115IndexProgressSnapshot | null>(
  (snapshot) => setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS, snapshot),
  (error) => log115('debug', '写入索引进度失败', error),
);
let lastIndexProgressPersistAt = 0;

function enqueueIndexProgress(
  snapshot: Drive115IndexProgressSnapshot | null,
  options: { force?: boolean } = {},
): void {
  const now = Date.now();
  if (!options.force
    && lastIndexProgressPersistAt > 0
    && now - lastIndexProgressPersistAt < INDEX_PROGRESS_PERSIST_INTERVAL_MS) {
    return;
  }
  lastIndexProgressPersistAt = now;
  indexProgressWriter.enqueue(snapshot);
}

async function flushIndexProgress(): Promise<void> {
  await indexProgressWriter.flush();
}

async function stopPersistedIndexProgress(message: string): Promise<void> {
  const previous = await getValue<Drive115IndexProgressSnapshot | null>(
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS,
    null,
  );
  const base = previous && typeof previous === 'object' ? previous : null;
  enqueueIndexProgress({
    phase: 'error',
    rootsTotal: base?.rootsTotal,
    rootsDone: base?.rootsDone,
    foldersSeen: base?.foldersSeen,
    indexed: base?.indexed,
    skipped: base?.skipped,
    apiCalls: base?.apiCalls,
    message,
    running: false,
    updatedAt: Date.now(),
  }, { force: true });
  await flushIndexProgress();
}

/** 规范化片库根目录（不依赖 dashboard model，避免 features→apps） */
function normalizeRoots(raw: unknown): Drive115MediaLibraryRoot[] {
  if (!Array.isArray(raw)) return [];
  const byCid = new Map<string, Drive115MediaLibraryRoot>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const cid = String(row.cid ?? '').trim();
    if (!cid) continue;
    byCid.set(cid, {
      cid,
      name: typeof row.name === 'string' ? row.name : undefined,
      path: typeof row.path === 'string' ? row.path : undefined,
      enabled: row.enabled !== false,
    });
  }
  return Array.from(byCid.values());
}

function readRootsFromSettings(settings: ExtensionSettings): Drive115MediaLibraryRoot[] {
  const drive115 = asRecord(settings.drive115) as Drive115SettingsRecord;
  return normalizeRoots(drive115.mediaLibraryRoots);
}

function readScanDepthFromSettings(settings: ExtensionSettings): number | undefined {
  const drive115 = asRecord(settings.drive115) as Drive115SettingsRecord;
  const depth = Number(drive115.mediaLibraryScanDepth);
  return Number.isFinite(depth) ? depth : undefined;
}

function normalizeRequestedRootCids(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return Array.from(new Set(value.map((cid) => String(cid || '').trim()).filter(Boolean)));
}

function matchesIndexCheckpoint(
  checkpoint: Drive115IndexCheckpoint | null,
  roots: Drive115MediaLibraryRoot[],
  scanDepth: number | undefined,
): checkpoint is Drive115IndexCheckpoint {
  if (!checkpoint || checkpoint.scanDepth !== clampScanDepth(scanDepth)) return false;
  const configured = roots.map((root) => root.cid).sort();
  const saved = [...checkpoint.rootCids].sort();
  return configured.length === saved.length && configured.every((cid, index) => cid === saved[index]);
}

function scheduleIndexResume(checkpoint: Drive115IndexCheckpoint): void {
  try {
    if (!chrome?.alarms?.create) return;
    chrome.alarms.create(DRIVE115_LIBRARY_INDEX_RESUME_ALARM, {
      when: Math.max(Date.now() + 60_000, checkpoint.resumeAt),
    });
  } catch (error) {
    log115('warn', '注册索引继续任务失败', error);
  }
}

/** 冷启动或浏览器重启后，根据持久检查点恢复一次性继续闹钟。 */
export async function ensureDrive115MediaLibraryResumeAlarm(): Promise<void> {
  const checkpoint = await loadDrive115IndexCheckpoint();
  if (!checkpoint) return;
  scheduleIndexResume(checkpoint);
}

async function clearScheduledIndexResume(): Promise<void> {
  try {
    await chrome?.alarms?.clear?.(DRIVE115_LIBRARY_INDEX_RESUME_ALARM);
  } catch {
    // alarm 不可用时仅清除持久化检查点
  }
}

/** 仅保留最近 20 次本机索引记录，错误不再长期占据设置主面板。 */
async function appendDrive115IndexHistory(report: Drive115IndexReport): Promise<void> {
  try {
    const previous = await getValue<unknown>(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_HISTORY, []);
    const existing = Array.isArray(previous)
      ? previous.filter((item): item is Drive115IndexReport => !!item && typeof item === 'object')
      : [];
    const history = [report, ...existing.filter((item) => (
      item.startedAt !== report.startedAt || item.finishedAt !== report.finishedAt
    ))].slice(0, INDEX_HISTORY_LIMIT);
    await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_HISTORY, history);
  } catch (error) {
    log115('debug', '写入索引记录失败', error);
  }
}

function mergeUnselectedRootEntries(
  state: Drive115LibraryIndexState,
  preservedEntries: Drive115LibraryIndexState['entries'],
  configuredRootCount: number,
): Drive115LibraryIndexState {
  if (preservedEntries.length === 0) return state;
  const byKey = new Map(preservedEntries.map((entry) => [entry.key, entry]));
  for (const entry of state.entries) byKey.set(entry.key, entry);
  const entries = Array.from(byKey.values());
  return {
    ...state,
    entries,
    stats: {
      ...state.stats,
      roots: configuredRootCount,
      indexed: entries.length,
    },
  };
}

async function patchDrive115IndexMeta(patch: {
  mediaLibraryLastIndexAt?: number | null;
  mediaLibraryLastIndexError?: string | null;
}): Promise<void> {
  try {
    const settings = await getSettings();
    const prev = asRecord(settings.drive115);
    const nextDrive115 = { ...prev };
    if ('mediaLibraryLastIndexAt' in patch) {
      nextDrive115.mediaLibraryLastIndexAt = patch.mediaLibraryLastIndexAt ?? null;
    }
    if ('mediaLibraryLastIndexError' in patch) {
      const err = patch.mediaLibraryLastIndexError;
      if (err == null || err === '') delete nextDrive115.mediaLibraryLastIndexError;
      else nextDrive115.mediaLibraryLastIndexError = err;
    }
    await saveSettings({ ...settings, drive115: nextDrive115 });
  } catch (e) {
    log115('warn', '写入索引元数据失败', e);
  }
}

/**
 * 执行一次手动索引（串行；并发请求复用同一 promise）
 */
export async function runDrive115MediaLibraryIndex(
  options: Drive115IndexOptions = {},
): Promise<Drive115IndexResult> {
  if (indexingPromise) return indexingPromise;

  cancelIndexRequested = false;
  indexAbortController = new AbortController();
  let stateSaveQueue: LatestValueWriter<Drive115LibraryIndexState> | undefined;
  indexingPromise = (async () => {
    const previous = await loadDrive115LibraryState();
    try {
      const settings = await getSettings();
      const accountKey = resolveDrive115AccountKeyFromSettings(settings).accountKey;
      const roots = readRootsFromSettings(settings);
      try {
        await reconcileDrive115IndexSources(settings, roots);
      } catch {
        log115('warn', '媒体索引来源变更尚未保存，将在下次同步重试');
      }
      const scanDepth = readScanDepthFromSettings(settings);
      const allEnabled = roots.filter((r) => r.enabled !== false);
      const requestedRootCids = normalizeRequestedRootCids(options.rootCids);
      const requestedSet = requestedRootCids ? new Set(requestedRootCids) : null;
      const enabled = requestedSet
        ? allEnabled.filter((root) => requestedSet.has(root.cid))
        : allEnabled;
      if (!enabled.length) {
        const message = requestedSet
          ? '所选 115 片库目录不存在或已停用'
          : '未配置启用的片库根目录';
        const result: Drive115IndexResult = {
          success: false,
          keptPrevious: previous.entries.length > 0,
          state: { ...previous, lastError: message },
          message,
        };
        await patchDrive115IndexMeta({
          mediaLibraryLastIndexError: result.message || null,
        });
        enqueueIndexProgress({
          phase: 'error',
          message: result.message || message,
          running: false,
          updatedAt: Date.now(),
        }, { force: true });
        await flushIndexProgress();
        return result;
      }

      const isPartial = requestedSet !== null && enabled.length < allEnabled.length;
      const selectedSet = new Set(enabled.map((root) => root.cid));
      const selectedPrevious: Drive115LibraryIndexState = isPartial
        ? {
          ...previous,
          entries: previous.entries.filter((entry) => selectedSet.has(entry.rootCid)),
        }
        : previous;
      const preservedEntries = isPartial
        ? previous.entries.filter((entry) => !selectedSet.has(entry.rootCid))
        : [];
      const mergePartialState = (state: Drive115LibraryIndexState): Drive115LibraryIndexState => (
        isPartial
          ? mergeUnselectedRootEntries(state, preservedEntries, allEnabled.length)
          : state
      );
      const storedCheckpoint = await loadDrive115IndexCheckpoint();
      const checkpoint = matchesIndexCheckpoint(storedCheckpoint, enabled, scanDepth)
        ? storedCheckpoint
        : null;
      if (storedCheckpoint && !checkpoint) {
        await clearDrive115IndexCheckpoint();
        await clearScheduledIndexResume();
      }
      // 24 小时目录清单缓存：无检查点且未勾选重扫时默认复用（已完成目录零请求）。
      let manifest: Drive115IndexDirManifest | undefined;
      if (!checkpoint && !options.rescanDirectoryStructure) {
        const storedManifest = await loadDrive115IndexDirManifest();
        if (isDrive115IndexDirManifestUsable(storedManifest, enabled.map((root) => root.cid), scanDepth)) {
          manifest = storedManifest;
        }
      }

      /**
       * 闸门拒绝（账号冷却/日预算/间距/桶退避）时结束本轮：保存/保留断点并按闸门 retryAt 安排续扫，
       * 不发 115 请求、不重试；已有断点或本轮尚无断点时都能在冷却后恢复。
       */
      const respondGateBlocked = async (
        block: Drive115GateBlockInfo,
        currentCheckpoint: Drive115IndexCheckpoint | null,
      ): Promise<Drive115IndexResult> => {
        const blockedAt = Date.now();
        const resumeAt = block.retryAt > 0 ? block.retryAt : blockedAt + 60_000;
        let nextCheckpoint: Drive115IndexCheckpoint;
        if (currentCheckpoint) {
          nextCheckpoint = { ...currentCheckpoint, resumeAt, updatedAt: blockedAt };
        } else {
          nextCheckpoint = {
            version: 1,
            rootCids: enabled.map((root) => String(root.cid).trim()),
            scanDepth: clampScanDepth(scanDepth),
            nextRootIndex: 0,
            rootListingComplete: false,
            nextRootOffset: 0,
            pendingQueue: [],
            stats: { ...DEFAULT_DRIVE115_LIBRARY_STATS, roots: enabled.length },
            containerFoldersSeen: 0,
            report: {
              indexed: [],
              skipped: [],
              indexedTotal: 0,
              skippedTotal: 0,
              skipReasonCounts: {},
              truncatedList: false,
              rootsTotal: enabled.length,
              rootsDone: 0,
              apiCalls: 0,
              truncatedFolders: 0,
              startedAt: blockedAt,
              finishedAt: 0,
            },
            resumeAt,
            createdAt: blockedAt,
            updatedAt: blockedAt,
          };
        }
        const message = `索引已暂停：${block.message}`;
        await saveDrive115IndexCheckpoint(nextCheckpoint);
        scheduleIndexResume(nextCheckpoint);
        const result: Drive115IndexResult = {
          success: false,
          keptPrevious: previous.entries.length > 0,
          state: { ...previous, lastError: message },
          message,
          checkpoint: nextCheckpoint,
          resumable: true,
          gateBlocked: true,
          gateReason: block.reason,
          retryAt: resumeAt,
        };
        await patchDrive115IndexMeta({ mediaLibraryLastIndexError: message });
        enqueueIndexProgress({
          phase: 'error',
          message,
          running: false,
          updatedAt: blockedAt,
        }, { force: true });
        await flushIndexProgress();
        return result;
      };

      // 发起任何 115 请求（含 token 刷新）之前先看账号闸门状态：冷却/桶退避/日预算下零请求。
      const preflightGateBlock = await readGateBlockFromService(accountKey, 'media-scan', false);
      if (preflightGateBlock) return respondGateBlocked(preflightGateBlock, checkpoint);

      const svc = getDrive115V2Service();
      const tokenRet = await svc.getValidAccessToken({ forceAutoRefresh: true });
      if (!tokenRet.success) {
        // token 刷新被闸门拒绝（账号冷却/桶间距/日预算）时同样停止本轮并保留断点
        const tokenGateBlock = await readGateBlockFromService(accountKey, 'auth-refresh', true);
        if (tokenGateBlock) return respondGateBlocked(tokenGateBlock, checkpoint);
        const msg = tokenRet.message || '无法获取 115 授权';
        const result: Drive115IndexResult = {
          success: false,
          keptPrevious: previous.entries.length > 0,
          state: { ...previous, lastError: msg },
          message: msg,
        };
        await patchDrive115IndexMeta({ mediaLibraryLastIndexError: msg });
        enqueueIndexProgress({
          phase: 'error',
          message: msg,
          running: false,
          updatedAt: Date.now(),
        }, { force: true });
        await flushIndexProgress();
        return result;
      }
      if (!tokenRet.accessToken) {
        const msg = '无法获取 115 授权';
        const result: Drive115IndexResult = {
          success: false,
          keptPrevious: previous.entries.length > 0,
          state: { ...previous, lastError: msg },
          message: msg,
        };
        await patchDrive115IndexMeta({ mediaLibraryLastIndexError: msg });
        enqueueIndexProgress({
          phase: 'error',
          message: msg,
          running: false,
          updatedAt: Date.now(),
        }, { force: true });
        await flushIndexProgress();
        return result;
      }
      let accessToken = tokenRet.accessToken;
      let lastAccessTokenCheckAt = Date.now();
      let tokenRecoveryFailed = false;

      log115('info', `开始索引，根目录 ${enabled.length} 个`, {
        roots: enabled.map((r) => r.cid),
        scanDepth,
        checkpoint,
      });
      enqueueIndexProgress({
        phase: 'start',
        message: `开始索引 ${enabled.length} 个片库根目录${scanDepth ? `，深度 ${scanDepth} 层` : ''}`,
        rootsTotal: enabled.length,
        rootsDone: 0,
        foldersSeen: 0,
        indexed: 0,
        skipped: 0,
        apiCalls: 0,
        running: true,
        updatedAt: Date.now(),
      }, { force: true });
      await flushIndexProgress();

      // 只保留正在写入的快照和最新待写快照，避免 storage 慢时积压完整索引副本。
      stateSaveQueue = createLatestValueWriter(
        saveDrive115LibraryState,
        (error) => log115('debug', '媒体库索引增量落盘失败', error),
      );
      const enqueueSave = (state: Drive115LibraryIndexState): void => {
        stateSaveQueue?.enqueue(state);
      };
      const flushSave = async (): Promise<void> => {
        await stateSaveQueue?.flush();
      };
      let lastPartialStatePersistAt = 0;
      const enqueuePartialSave = (state: Drive115LibraryIndexState): void => {
        const now = Date.now();
        if (lastPartialStatePersistAt > 0
          && now - lastPartialStatePersistAt < PARTIAL_STATE_PERSIST_INTERVAL_MS) {
          return;
        }
        lastPartialStatePersistAt = now;
        enqueueSave(state);
      };
      // 报告同样只需保留最新快照，避免高频进度报告形成 Promise 长链。
      const reportWriter = createLatestValueWriter(
        (report: unknown) => setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_REPORT, report),
        (error) => log115('debug', '媒体库索引报告落盘失败', error),
      );
      const enqueueReport = (report: unknown): void => {
        reportWriter.enqueue(report);
      };

      const indexedResult = await indexDrive115Roots({
        roots: enabled,
        previous: selectedPrevious,
        scanDepth,
        // 断点续扫：把匹配当前配置的 checkpoint（队列/根目录分页游标）真正交给索引器
        checkpoint,
        manifest,
        shouldCancel: () => cancelIndexRequested || !!indexAbortController?.signal.aborted,
        signal: indexAbortController.signal,
        onPartialState: (state) => {
          enqueuePartialSave(mergePartialState(state));
        },
        onReport: (rep) => {
          enqueueReport(rep);
        },
        listFiles: async ({ cid, limit, offset, signal }) => {
          // 取消不打断在途请求：AbortError 会被请求闸门当作 transient，令 media-scan 桶无谓退避。
          // 这里只在发起新请求前检查取消信号，由 indexer 在两次 listFiles 之间停止。
          if (signal?.aborted) return { success: false, message: '索引已取消' };
          const checkedAt = Date.now();
          if (checkedAt - lastAccessTokenCheckAt >= INDEX_TOKEN_RECHECK_INTERVAL_MS) {
            let refreshedByExpiry = await svc.getValidAccessToken({ forceAutoRefresh: true });
            if (!refreshedByExpiry.success) {
              // 刷新被闸门拒绝：停止本轮等待冷却/桶间距，不绕过闸门继续请求
              const gateBlock = await readGateBlockFromService(accountKey, 'auth-refresh', true);
              if (gateBlock) return toGateBlockedListResult(gateBlock);
              // 旧 token 恰好在最小刷新间隔内过期时，允许仅此处强制续期一次（仍走 auth-refresh 闸门）。
              refreshedByExpiry = await svc.getValidAccessToken({
                forceAutoRefresh: true,
                forceRefresh: true,
              });
            }
            lastAccessTokenCheckAt = checkedAt;
            if (!refreshedByExpiry.success) {
              const gateBlock = await readGateBlockFromService(accountKey, 'auth-refresh', true);
              if (gateBlock) return toGateBlockedListResult(gateBlock);
              return { success: false, message: refreshedByExpiry.message, code: 40140125 };
            }
            accessToken = refreshedByExpiry.accessToken;
          }

          // token 检查/刷新期间用户取消：不再发起新的 115 请求
          if (signal?.aborted) return { success: false, message: '索引已取消' };
          let ret = await svc.listFiles({
            accessToken,
            cid,
            limit,
            offset,
            show_dir: 1,
            stdir: 1,
            cur: 1,
            // 媒体扫描显式使用 media-scan 桶；后台上下文直接复用同一后台 gate 单例（不重复 reserve）。
            skipBackgroundProxy: true,
            gateBucket: 'media-scan',
          });
          let gateBlock = readDrive115GateBlockResult(ret);
          if (gateBlock) return toGateBlockedListResult(gateBlock);
          const responseCode = readRawCode(ret.raw) ?? ret.statusCode;
          if (!ret.success && is115TokenInvalidCode(responseCode) && !tokenRecoveryFailed) {
            const refreshedAfter401 = await svc.getValidAccessToken({
              forceAutoRefresh: true,
              forceRefresh: true,
            });
            if (!refreshedAfter401.success) {
              // 刷新被闸门拒绝：不得跳过冷却/桶间距立即重试 listFiles
              const tokenGateBlock = await readGateBlockFromService(accountKey, 'auth-refresh', true);
              if (tokenGateBlock) return toGateBlockedListResult(tokenGateBlock);
              tokenRecoveryFailed = true;
              return { success: false, message: refreshedAfter401.message, code: responseCode };
            }
            accessToken = refreshedAfter401.accessToken;
            lastAccessTokenCheckAt = Date.now();
            if (signal?.aborted) return { success: false, message: '索引已取消' };
            ret = await svc.listFiles({
              accessToken,
              cid,
              limit,
              offset,
              show_dir: 1,
              stdir: 1,
              cur: 1,
              skipBackgroundProxy: true,
              gateBucket: 'media-scan',
            });
            gateBlock = readDrive115GateBlockResult(ret);
            if (gateBlock) return toGateBlockedListResult(gateBlock);
          }
          const finalResponseCode = readRawCode(ret.raw) ?? ret.statusCode;
          if (ret.success) tokenRecoveryFailed = false;
          else if (is115TokenInvalidCode(finalResponseCode)) tokenRecoveryFailed = true;
          return {
            success: !!ret.success,
            message: ret.message,
            data: (ret.data || []) as Array<Record<string, unknown>>,
            code: readRawCode(ret.raw) ?? ret.statusCode,
          };
        },
        onProgress: (p) => {
          const running = p.phase !== 'done' && p.phase !== 'error';
          enqueueIndexProgress({
            ...p,
            running,
            updatedAt: Date.now(),
          }, { force: p.phase === 'start' || p.phase === 'root' || p.phase === 'done' || p.phase === 'error' });
          if (
            p.phase === 'start' ||
            p.phase === 'root' ||
            p.phase === 'done' ||
            p.phase === 'error' ||
            (p.phase === 'folder' && (p.foldersSeen || 0) % 10 === 0)
          ) {
            log115(p.phase === 'error' ? 'warn' : 'debug', p.message, {
              phase: p.phase,
              indexed: p.indexed,
              foldersSeen: p.foldersSeen,
              apiCalls: p.apiCalls,
            });
          }
        },
      });
      const result: Drive115IndexResult = {
        ...indexedResult,
        state: mergePartialState(indexedResult.state),
      };
      await flushIndexProgress();

      if (result.cancelled) {
        enqueueSave(result.state);
        await flushSave();
        await patchDrive115IndexMeta({
          mediaLibraryLastIndexError: result.message || '索引已取消',
          ...(result.partialMerged
            ? { mediaLibraryLastIndexAt: result.state.updatedAt }
            : {}),
        });
        log115('info', result.message || '索引已取消', {
          keptPrevious: result.keptPrevious,
          partialMerged: result.partialMerged,
          partialIndexed: result.partialIndexed,
          stats: result.state.stats,
        });
      } else if (result.success) {
        enqueueSave(result.state);
        await flushSave();
        await patchDrive115IndexMeta({
          mediaLibraryLastIndexAt: result.state.updatedAt,
          mediaLibraryLastIndexError: null,
        });
        log115('info', result.message || '索引完成', result.state.stats);
      } else {
        enqueueSave(result.state);
        await flushSave();
        await patchDrive115IndexMeta({
          mediaLibraryLastIndexError: result.message || '索引失败',
          // 部分合并时也刷新 lastIndexAt，表示有可用索引更新
          ...(result.partialMerged
            ? { mediaLibraryLastIndexAt: result.state.updatedAt }
            : {}),
        });
        log115('warn', result.message || '索引失败', {
          keptPrevious: result.keptPrevious,
          partialMerged: result.partialMerged,
          partialIndexed: result.partialIndexed,
          stats: result.state.stats,
        });
      }
      if (result.checkpoint && result.resumable && !result.cancelled) {
        await saveDrive115IndexCheckpoint(result.checkpoint);
        scheduleIndexResume(result.checkpoint);
      } else {
        await clearDrive115IndexCheckpoint();
        await clearScheduledIndexResume();
      }
      if (result.manifest) {
        await saveDrive115IndexDirManifest(result.manifest);
      }
      try {
        await queueDrive115SourceReports(settings, result.sourceReports || []);
      } catch {
        log115('warn', '媒体索引报告尚未保存，将在下次扫描重试');
      }
      // 落盘本轮结果明细报告，供设置页详情窗口下钻。
      if (result.report) {
        enqueueReport(result.report);
        await reportWriter.flush();
        await appendDrive115IndexHistory(result.report);
      }
      return result;
    } catch (e: unknown) {
      const msg = getErrorMessage(e);
      log115('error', `索引异常：${msg}`);
      const result: Drive115IndexResult = {
        success: false,
        keptPrevious: previous.entries.length > 0,
        state: { ...previous, lastError: msg },
        message: msg,
      };
      try {
        if (stateSaveQueue) {
          stateSaveQueue.enqueue(result.state);
          await stateSaveQueue.flush();
        } else {
          await saveDrive115LibraryState(result.state);
        }
        await patchDrive115IndexMeta({ mediaLibraryLastIndexError: msg });
        enqueueIndexProgress({
          phase: 'error',
          message: msg,
          running: false,
          updatedAt: Date.now(),
        }, { force: true });
        await flushIndexProgress();
      } catch {
        /* ignore */
      }
      return result;
    } finally {
      indexingPromise = null;
      cancelIndexRequested = false;
      indexAbortController = null;
    }
  })();

  return indexingPromise;
}

export function handleDrive115MediaLibraryIndex(
  message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      const result = await runDrive115MediaLibraryIndex({
        rootCids: normalizeRequestedRootCids(asRecord(message).rootCids),
        rescanDirectoryStructure: asRecord(message).rescanDirectoryStructure === true,
      });
      sendResponse({
        success: result.success,
        keptPrevious: result.keptPrevious,
        partialMerged: result.partialMerged,
        partialIndexed: result.partialIndexed,
        cancelled: result.cancelled,
        resumable: result.resumable,
        gateBlocked: result.gateBlocked,
        gateReason: result.gateReason,
        retryAt: result.retryAt ?? result.checkpoint?.resumeAt,
        message: result.message,
        state: result.state,
        stats: result.state.stats,
        report: result.report,
        manifestReused: result.manifestReused,
      });
    } catch (e: unknown) {
      sendResponse({ success: false, message: getErrorMessage(e) });
    }
  })();
  return true;
}


export function handleDrive115MediaLibraryCancelIndex(
  _message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      if (!indexingPromise) {
        const message = '当前没有正在运行的索引任务，已清理卡住的索引状态';
        await stopPersistedIndexProgress(message);
        sendResponse({ success: true, running: false, message });
        return;
      }
      cancelIndexRequested = true;
      await clearDrive115IndexCheckpoint();
      await clearScheduledIndexResume();
      try {
        indexAbortController?.abort();
      } catch {
        /* ignore */
      }
      enqueueIndexProgress({
        phase: 'folder',
        message: '正在取消索引…',
        running: true,
        updatedAt: Date.now(),
      }, { force: true });
      sendResponse({ success: true, running: true, message: '正在取消索引…' });
    } catch (e: unknown) {
      sendResponse({ success: false, message: getErrorMessage(e) });
    }
  })();
  return true;
}

/** 后台冷却完成后续扫；检查点失效或不存在时无操作。 */
export async function handleDrive115MediaLibraryResumeAlarm(alarmName: string): Promise<boolean> {
  if (alarmName !== DRIVE115_LIBRARY_INDEX_RESUME_ALARM) return false;
  const checkpoint = await loadDrive115IndexCheckpoint();
  if (!checkpoint) return true;
  if (checkpoint.resumeAt > Date.now()) {
    scheduleIndexResume(checkpoint);
    return true;
  }
  await runDrive115MediaLibraryIndex({ rootCids: checkpoint.rootCids });
  return true;
}

/**
 * 按 coverPickCode 解析封面下载直链（短时有效，不持久化）。
 * 前端在可视区懒加载时调用，配合内存短 TTL 缓存复用。
 */
export function handleDrive115MediaLibraryResolveCoverUrl(
  message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      const pickCode = String(asRecord(message).pickCode ?? '').trim();
      if (!pickCode) {
        sendResponse({ success: false, message: '缺少 pick_code' });
        return;
      }
      const svc = getDrive115V2Service();
      const tokenRet = await svc.getValidAccessToken({ forceAutoRefresh: true });
      if (!tokenRet.success || !tokenRet.accessToken) {
        sendResponse({ success: false, message: tokenRet.success ? '无法获取 115 授权' : tokenRet.message });
        return;
      }
      const urlRet = await svc.getFileDownloadUrl({ accessToken: tokenRet.accessToken, pickCode });
      if (!urlRet.success || !urlRet.url) {
        const gateBlock = readDrive115GateBlockResult(urlRet);
        if (gateBlock) {
          sendResponse({ success: false, message: gateBlock.message, ...gateBlockedResponseFields(gateBlock) });
          return;
        }
        sendResponse({ success: false, message: urlRet.message || '获取封面地址失败' });
        return;
      }
      sendResponse({ success: true, url: urlRet.url });
    } catch (e: unknown) {
      sendResponse({ success: false, message: getErrorMessage(e) });
    }
  })();
  return true;
}

export function handleDrive115MediaLibraryGetState(
  _message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      const state = await loadDrive115LibraryState();
      sendResponse({ success: true, state });
    } catch (e: unknown) {
      sendResponse({ success: false, message: getErrorMessage(e) });
    }
  })();
  return true;
}

/** NFO 正文最大读取字节数，避免误拉大文件 */
const NFO_MAX_BYTES = 256 * 1024;

function getNfoCandidates(entry: Drive115LibraryIndexState['entries'][number]): Array<{
  fileName: string;
  pickCode: string;
}> {
  const candidates = (entry.nfoCandidates || [])
    .map((candidate) => ({
      fileName: String(candidate.fileName || '').trim(),
      pickCode: String(candidate.pickCode || '').trim(),
    }))
    .filter((candidate) => Boolean(candidate.pickCode));
  if (candidates.length) return candidates;
  if (!entry.nfoPickCode) return [];
  return [{ fileName: entry.nfoFileName || 'NFO', pickCode: entry.nfoPickCode }];
}

function scoreNfoSummary(summary: NonNullable<ReturnType<typeof parseNfoSummary>>): number {
  const scalarFields = [
    summary.title,
    summary.originalTitle,
    summary.tagline,
    summary.plot,
    summary.year,
    summary.num,
    summary.studio,
    summary.publisher,
    summary.countryCode,
    summary.contentRating,
    summary.website,
    summary.coverUrl,
    summary.fanartRef,
    summary.releaseDate,
    summary.rating,
    summary.runtime,
    summary.director,
    summary.series,
    summary.posterRef,
  ];
  return scalarFields.filter(Boolean).length
    + (summary.actors?.length ? 1 : 0)
    + (summary.genres?.length ? 1 : 0);
}

/**
 * 懒解析单条 115 条目的 NFO：按 key 定位条目 → 取下载直链 → 读文本 → 解析 → 回写 nfoSummary。
 * 失败降级：返回 success:false，不抛错、不动索引主库。
 */
export function handleDrive115MediaLibraryResolveNfo(
  message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      const key = String((asRecord(message).key ?? '')).trim();
      if (!key) {
        sendResponse({ success: false, message: '缺少条目 key' });
        return;
      }
      const state = await loadDrive115LibraryState();
      const entry = state.entries.find((e) => e.key === key);
      if (!entry) {
        sendResponse({ success: false, message: '未找到对应索引条目' });
        return;
      }
      if ((entry.nfoSummary?.schemaVersion || 0) >= NFO_SUMMARY_SCHEMA_VERSION) {
        sendResponse({ success: true, summary: entry.nfoSummary, cached: true });
        return;
      }
      const nfoCandidates = getNfoCandidates(entry);
      if (!nfoCandidates.length) {
        sendResponse({ success: false, message: '该条目没有可解析的 NFO' });
        return;
      }

      const svc = getDrive115V2Service();
      const tokenRet = await svc.getValidAccessToken({ forceAutoRefresh: true });
      if (!tokenRet.success || !tokenRet.accessToken) {
        sendResponse({ success: false, message: tokenRet.success ? '无法获取 115 授权' : tokenRet.message });
        return;
      }
      let summary: NonNullable<ReturnType<typeof parseNfoSummary>> | undefined;
      let bestScore = -1;
      let lastFailure = '';
      let gateBlockedCandidate: Drive115GateBlockInfo | null = null;
      for (const candidate of nfoCandidates) {
        try {
          const urlRet = await svc.getFileDownloadUrl({
            accessToken: tokenRet.accessToken,
            pickCode: candidate.pickCode,
          });
          if (!urlRet.success || !urlRet.url) {
            // 闸门拒绝（冷却/间距/日预算）：停止后续候选，不再请求下载地址（零 115 请求）
            const candidateGateBlock = readDrive115GateBlockResult(urlRet);
            if (candidateGateBlock) {
              gateBlockedCandidate = candidateGateBlock;
              lastFailure = candidateGateBlock.message;
              break;
            }
            lastFailure = urlRet.message || `获取 ${candidate.fileName} 下载地址失败`;
            continue;
          }
          const res = await fetch(urlRet.url);
          if (!res.ok) {
            lastFailure = `下载 ${candidate.fileName} 失败 (${res.status})`;
            continue;
          }
          const buf = await res.arrayBuffer();
          const parsed = parseNfoSummary(new TextDecoder('utf-8').decode(buf.slice(0, NFO_MAX_BYTES)));
          if (!parsed) {
            lastFailure = `${candidate.fileName} 没有可解析信息`;
            continue;
          }
          const score = scoreNfoSummary(parsed);
          if (score > bestScore) {
            summary = parsed;
            bestScore = score;
          }
        } catch (error) {
          lastFailure = `${candidate.fileName} 解析失败：${getErrorMessage(error)}`;
        }
      }
      if (!summary) {
        if (gateBlockedCandidate) {
          sendResponse({
            success: false,
            message: gateBlockedCandidate.message,
            ...gateBlockedResponseFields(gateBlockedCandidate),
          });
          return;
        }
        sendResponse({ success: false, message: lastFailure || '所有 NFO 均无可解析信息' });
        return;
      }

      // 回写 nfoSummary 到索引主库（触发 media 页实时刷新）
      const latest = await loadDrive115LibraryState();
      const idx = latest.entries.findIndex((e) => e.key === key);
      if (idx >= 0) {
        latest.entries[idx] = { ...latest.entries[idx], nfoSummary: summary };
        latest.updatedAt = Date.now();
        await saveDrive115LibraryState(latest);
      }
      sendResponse({ success: true, summary });
    } catch (e: unknown) {
      sendResponse({ success: false, message: getErrorMessage(e) });
    }
  })();
  return true;
}
