/**
 * @file indexer.ts
 * @description 115 media library rate-limited indexer
 * @module features/drive115/mediaLibrary
 */
import {
  classifyFolderEntries,
  pickPrimaryCover,
  pickPrimaryNfo,
  pickPrimaryVideo,
  rankNfoCandidates,
} from './classifyFolderEntries';
import { resolveEntryCode, resolveEntryTitle } from './parseEntryMeta';
import {
  createRateLimitController,
  isDrive115AccountLimitError,
  isLikelyRateLimitError,
  readDrive115GateBlockResult,
} from './rateLimit';
import type { Drive115GateConfigInput } from '../gate/gateProtocol';
import { is115TokenInvalidCode } from '../v2/errorCodes';
import {
  DEFAULT_DRIVE115_LIBRARY_STATS,
  DRIVE115_INDEX_DIR_MANIFEST_TTL_MS,
  DRIVE115_INDEX_LIMITS,
  DRIVE115_INDEX_RESUME_BACKOFF_STEPS_MS,
  type Drive115IndexProgress,
  type Drive115IndexReport,
  type Drive115IndexResult,
  type Drive115SourceReport,
  type Drive115IndexCheckpoint,
  type Drive115IndexDirManifest,
  type Drive115IndexDirManifestItem,
  type Drive115IndexQueueItem,
  type Drive115IndexSkipReason,
  type Drive115LibraryEntry,
  type Drive115LibraryIndexState,
  type Drive115MediaLibraryRoot,
} from './types';

export type ListFilesFn = (params: {
  cid: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}) => Promise<{
  success: boolean;
  message?: string;
  data?: Array<Record<string, unknown>>;
  code?: number | string;
  /** 账号闸门拒绝字段（E2 代理/直连返回；gate 拒绝时不得重试或记普通 list_failed） */
  gateBlocked?: boolean;
  reason?: string;
  gateReason?: string;
  retryAt?: number;
  cooldownUntil?: number;
  cooldownStreak?: number;
  probe?: boolean;
}>;

export type IndexDrive115RootsDeps = {
  listFiles: ListFilesFn;
  roots: Drive115MediaLibraryRoot[];
  previous?: Drive115LibraryIndexState | null;
  /** @deprecated 保留调用兼容；索引不再按影片数量截断。 */
  maxFolders?: number;
  /** @deprecated 保留调用兼容；索引不再按分类目录数量截断。 */
  maxContainerFolders?: number;
  scanDepth?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (p: Drive115IndexProgress) => void;
  /** 进行中推送结果报告快照（分原因跳过、入库/跳过明细），供设置页实时下钻。 */
  onReport?: (report: Drive115IndexReport) => void;
  /** Check between API calls so a user cancel can stop the run quickly. */
  shouldCancel?: () => boolean;
  /** Abort signal used to cancel in-flight fetches where the Drive115 adapter supports it. */
  signal?: AbortSignal;
  /** 每入库多少条触发一次增量落盘（默认 5）。 */
  flushEveryN?: number;
  /**
   * 增量落盘回调：每 flushEveryN 条入库时收到「本轮已入库合并进旧索引」的完整快照。
   * 调用方（background）负责串行/防抖写盘；不传则退回「仅收尾落盘」旧行为。
   */
  onPartialState?: (state: Drive115LibraryIndexState) => void | Promise<void>;
  /** 单次 listFiles 遇到疑似限流时的重试次数（默认 2 次）。 */
  maxListRetries?: number;
  /** 限流重试基础等待毫秒数，按 1x/2x 指数退避（默认 1200ms）。 */
  retryBaseMs?: number;
  /** Test-only rate limit overrides（不传时按 gate media-scan 桶配置节拍）。 */
  rootIntervalMs?: number;
  folderIntervalMs?: number;
  circuitBreakerThreshold?: number;
  /** 闸门配置（桶间隔/预算）；缺省使用 gate 默认配置（media-scan 5000ms / 2000 次/天）。 */
  gateConfig?: Drive115GateConfigInput | null;
  /** 上一轮被限流暂停后恢复的扫描位置。 */
  checkpoint?: Drive115IndexCheckpoint | null;
  /** 24 小时目录清单缓存：无检查点时复用已发现目录结构（已完成目录零请求）；与 checkpoint 互斥。 */
  manifest?: Drive115IndexDirManifest | null;
};

const CANCELLED_MESSAGE = '索引已取消';
const DEFAULT_FLUSH_EVERY_N = 5;
const DEFAULT_LIST_RETRIES = 2;
const DEFAULT_RETRY_BASE_MS = 1200;
const DEFAULT_SCAN_DEPTH = 2;
const MIN_SCAN_DEPTH = 1;
const MAX_SCAN_DEPTH = 8;

export function clampScanDepth(raw: number | undefined): number {
  const parsed = Math.floor(Number(raw ?? DEFAULT_SCAN_DEPTH));
  if (!Number.isFinite(parsed)) return DEFAULT_SCAN_DEPTH;
  return Math.min(MAX_SCAN_DEPTH, Math.max(MIN_SCAN_DEPTH, parsed));
}

/** 取第 n 步递增冷却（毫秒）：1/5/10/30/60/120min，超出表长取末步封顶。 */
export function drive115ResumeBackoffMs(step?: number): number {
  const n = Math.max(1, Math.floor(Number(step) || 1));
  return DRIVE115_INDEX_RESUME_BACKOFF_STEPS_MS[Math.min(n - 1, DRIVE115_INDEX_RESUME_BACKOFF_STEPS_MS.length - 1)];
}

function readNumericCode(code: number | string | undefined): number | undefined {
  if (typeof code === 'number' && Number.isFinite(code)) return code;
  if (typeof code === 'string' && /^\d+$/.test(code.trim())) return Number(code.trim());
  return undefined;
}

function isTransientDirectoryListError(
  message: string | null | undefined,
  rawCode?: number | string,
): boolean {
  const code = readNumericCode(rawCode);
  if (typeof code === 'number' && (code === 408 || code === 425 || code === 429 || code >= 500 || is115TokenInvalidCode(code))) {
    return true;
  }
  const text = String(message || '').toLowerCase();
  return text.includes('timeout')
    || text.includes('timed out')
    || text.includes('network')
    || text.includes('failed to fetch')
    || text.includes('gateway')
    || text.includes('service unavailable')
    || text.includes('access_token')
    || text.includes('refresh_token');
}

function isTruthyFolderFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  const text = String(value ?? '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'folder' || text === 'dir' || text === 'directory';
}

function isFolderItem(raw: Record<string, unknown>): boolean {
  const fc = String(raw.fc ?? raw.file_category ?? '').trim();
  if (fc === '0') return true;
  return isTruthyFolderFlag(raw.is_dir)
    || isTruthyFolderFlag(raw.isDir)
    || isTruthyFolderFlag(raw.is_directory)
    || isTruthyFolderFlag(raw.isDirectory)
    || isTruthyFolderFlag(raw.type);
}

function folderId(raw: Record<string, unknown>): string {
  return String(raw.cid ?? raw.fid ?? raw.file_id ?? '').trim();
}

function folderName(raw: Record<string, unknown>): string {
  return String(raw.fn ?? raw.file_name ?? raw.n ?? raw.name ?? '').trim();
}

function splitFolders(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return items.filter((item) => item && typeof item === 'object' && isFolderItem(item));
}

function splitFiles(items: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return items.filter((item) => item && typeof item === 'object' && !isFolderItem(item));
}

function buildEntry(params: {
  rootCid: string;
  folderCid: string;
  folderName: string;
  files: Array<Record<string, unknown>>;
  now: number;
}): { entry: Drive115LibraryEntry | null; skipReason?: 'no_video' | 'no_pickcode' } {
  const classified = classifyFolderEntries(params.files);
  const video = pickPrimaryVideo(classified.videos);
  if (!video) {
    return { entry: null, skipReason: 'no_video' };
  }
  if (!video.pickCode) {
    return { entry: null, skipReason: 'no_pickcode' };
  }
  const initialNfo = pickPrimaryNfo(classified.nfos, video.fileName);
  const codeInfo = resolveEntryCode({
    folderName: params.folderName,
    videoFileName: video.fileName,
    nfoFileName: initialNfo?.fileName,
  });
  const nfoCandidates = rankNfoCandidates(classified.nfos, codeInfo.code, video.fileName);
  const nfo = nfoCandidates[0] || null;
  const cover = pickPrimaryCover(classified.covers, codeInfo.code);
  const title = resolveEntryTitle({
    code: codeInfo.code,
    folderName: params.folderName,
    videoFileName: video.fileName,
  });

  return {
    entry: {
      key: `${params.folderCid}:${video.fileId}`,
      code: codeInfo.code,
      title,
      folderCid: params.folderCid,
      folderName: params.folderName,
      rootCid: params.rootCid,
      videoFileId: video.fileId,
      pickCode: video.pickCode,
      fileName: video.fileName,
      fileSize: video.fileSize,
      coverFileId: cover?.fileId,
      coverFileName: cover?.fileName,
      coverPickCode: cover?.pickCode,
      nfoFileId: nfo?.fileId,
      nfoFileName: nfo?.fileName,
      nfoPickCode: nfo?.pickCode,
      nfoCandidates: nfoCandidates.map((candidate) => ({
        fileId: candidate.fileId,
        fileName: candidate.fileName,
        ...(candidate.pickCode ? { pickCode: candidate.pickCode } : {}),
      })),
      updatedAt: params.now,
    },
  };
}

type ListedFolder = {
  cid: string;
  name: string;
  data: Array<Record<string, unknown>>;
};

type FolderQueueItem = Drive115IndexQueueItem;

function mergePartialEntries(
  previous: Drive115LibraryIndexState | null,
  entries: Drive115LibraryEntry[],
): { mergedEntries: Drive115LibraryEntry[]; partialMerged: boolean; keptPrevious: boolean } {
  const prevEntries = previous && Array.isArray(previous.entries) ? previous.entries : [];
  const partialMerged = entries.length > 0;
  if (!partialMerged) {
    return {
      mergedEntries: prevEntries,
      partialMerged: false,
      keptPrevious: prevEntries.length > 0,
    };
  }
  const byKey = new Map<string, Drive115LibraryEntry>();
  for (const entry of prevEntries) {
    if (entry?.key) byKey.set(entry.key, entry);
  }
  for (const entry of entries) {
    if (entry?.key) byKey.set(entry.key, entry);
  }
  return {
    mergedEntries: Array.from(byKey.values()),
    partialMerged: true,
    keptPrevious: false,
  };
}

export async function indexDrive115Roots(
  deps: IndexDrive115RootsDeps,
): Promise<Drive115IndexResult> {
  const now = deps.now || (() => Date.now());
  const scanDepth = clampScanDepth(deps.scanDepth);
  const enabledRoots = (deps.roots || []).filter((r) => r && r.enabled !== false && String(r.cid || '').trim());
  const previous = deps.previous || null;
  const checkpoint = deps.checkpoint || null;
  // 目录清单缓存仅在无检查点时复用（检查点续跑是权威恢复路径），避免双恢复源互相干扰。
  const reuseManifest = checkpoint
    ? null
    : deps.manifest && Array.isArray(deps.manifest.items) && deps.manifest.items.length > 0
      ? deps.manifest
      : null;
  const manifestItems = new Map<string, Drive115IndexDirManifestItem>();
  const manifestRootListings: Drive115IndexDirManifest['rootListings'] = {};
  if (reuseManifest) {
    for (const item of reuseManifest.items) {
      if (item && item.cid) manifestItems.set(item.cid, { ...item });
    }
    for (const [cid, info] of Object.entries(reuseManifest.rootListings || {})) {
      if (info && typeof info === 'object') {
        manifestRootListings[cid] = {
          listingComplete: info.listingComplete === true,
          offset: Math.max(0, Math.floor(Number(info.offset) || 0)),
        };
      }
    }
  }
  const manifestDiscoveredAt = reuseManifest ? reuseManifest.discoveredAt : now();
  const markManifestProcessed = (cid: string): void => {
    const item = manifestItems.get(cid);
    if (item) item.status = 'processed';
  };
  const recordManifestDiscovery = (item: {
    cid: string;
    name: string;
    parentCid: string;
    depth: number;
    rootCid: string;
  }): void => {
    if (manifestItems.has(item.cid)) return;
    manifestItems.set(item.cid, { ...item, status: 'pending' });
  };
  const buildManifest = (): Drive115IndexDirManifest => ({
    version: 1,
    rootCids: enabledRoots.map((root) => String(root.cid).trim()),
    scanDepth,
    discoveredAt: manifestDiscoveredAt,
    expiresAt: manifestDiscoveredAt + DRIVE115_INDEX_DIR_MANIFEST_TTL_MS,
    rootListings: Object.fromEntries(
      Object.entries(manifestRootListings).map(([cid, info]) => [cid, { ...info }]),
    ),
    items: Array.from(manifestItems.values()).map((item) => ({ ...item })),
  });
  const rate = createRateLimitController({
    rootIntervalMs: deps.rootIntervalMs,
    folderIntervalMs: deps.folderIntervalMs,
    circuitBreakerThreshold: deps.circuitBreakerThreshold,
    gateConfig: deps.gateConfig,
    sleep: deps.sleep,
    now,
  });

  const flushEveryN = Math.max(1, Math.floor(deps.flushEveryN ?? DEFAULT_FLUSH_EVERY_N));
  const maxListRetries = Math.max(0, Math.floor(deps.maxListRetries ?? DEFAULT_LIST_RETRIES));
  const retryBaseMs = Math.max(0, Math.floor(deps.retryBaseMs ?? DEFAULT_RETRY_BASE_MS));
  const retrySleep = deps.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const stats = checkpoint
    ? { ...checkpoint.stats, roots: enabledRoots.length }
    : { ...DEFAULT_DRIVE115_LIBRARY_STATS, roots: enabledRoots.length };
  const entries: Drive115LibraryEntry[] = [];
  const exhaustedRoots = new Set<string>();
  const truncatedRoots = new Set<string>();
  let activeRootCid = "";
  let hardError: string | undefined;
  let cancelled = false;
  let resumable = false;
  let rootsDone = checkpoint?.report.rootsDone || 0;
  let containerFoldersSeen = checkpoint?.containerFoldersSeen || 0;
  let checkpointQueue: FolderQueueItem[] = checkpoint ? [...checkpoint.pendingQueue] : [];
  let checkpointRootIndex = checkpoint?.nextRootIndex || 0;
  let checkpointRootListingComplete = checkpoint?.rootListingComplete ?? Boolean(checkpointQueue.length);
  let checkpointRootOffset = checkpoint?.nextRootOffset || 0;
  // 账号闸门拒绝（770004 冷却/日预算/间距/桶退避）：立即停止本轮，保留断点，不重试。
  let gateBlocked = false;
  let gateReason = '';
  let gateRetryAt = 0;

  // 结果明细报告：入库/跳过明细 + 分原因计数（明细列表有上限，总数不受截断影响）
  const REPORT_LIST_CAP = 500;
  const report: Drive115IndexReport = checkpoint ? {
    ...checkpoint.report,
    indexed: [...checkpoint.report.indexed],
    skipped: [...checkpoint.report.skipped],
    skipReasonCounts: { ...checkpoint.report.skipReasonCounts },
    rootsTotal: enabledRoots.length,
    finishedAt: 0,
    cancelled: undefined,
    error: undefined,
  } : {
    indexed: [],
    skipped: [],
    indexedTotal: 0,
    skippedTotal: 0,
    skipReasonCounts: {},
    truncatedList: false,
    rootsTotal: enabledRoots.length,
    rootsDone: 0,
    apiCalls: 0,
    truncatedFolders: 0,
    startedAt: now(),
    finishedAt: 0,
  };
  const bumpReason = (reason: Drive115IndexSkipReason, by = 1): void => {
    report.skipReasonCounts[reason] = (report.skipReasonCounts[reason] || 0) + by;
  };
  const recordIndexed = (entry: Drive115LibraryEntry): void => {
    report.indexedTotal += 1;
    if (report.indexed.length < REPORT_LIST_CAP) {
      report.indexed.push({
        code: entry.code,
        title: entry.title,
        folderName: entry.folderName,
        coverFileName: entry.coverFileName,
        nfoFileName: entry.nfoFileName,
        hasCoverPickCode: Boolean(entry.coverPickCode),
        hasNfoPickCode: Boolean(entry.nfoPickCode),
      });
    } else {
      report.truncatedList = true;
    }
    if (!entry.code) bumpReason('unrecognized_code');
  };
  const recordSkip = (
    folderName: string,
    folderCid: string,
    reason: Drive115IndexSkipReason,
    failureMessage?: string,
    failureCode?: number,
  ): void => {
    if (reason === 'list_failed' || reason === 'no_pickcode' || reason === 'max_folders' || reason === 'container_cap') truncatedRoots.add(activeRootCid);
    report.skippedTotal += 1;
    bumpReason(reason);
    if (report.skipped.length < REPORT_LIST_CAP) {
      report.skipped.push({ folderName, folderCid, reason, failureMessage, failureCode });
    } else {
      report.truncatedList = true;
    }
  };
  /** 汇总运行态并返回报告快照（数组浅拷贝，避免调用方读到后续 mutate）。final 时标记完成态。 */
  const snapshotReport = (final: boolean): Drive115IndexReport => {
    report.rootsDone = rootsDone;
    report.apiCalls = stats.apiCalls;
    report.truncatedFolders = stats.truncatedFolders;
    if (final) {
      report.finishedAt = now();
      report.cancelled = cancelled;
      report.error = hardError;
    }
    return {
      ...report,
      indexed: [...report.indexed],
      skipped: [...report.skipped],
      skipReasonCounts: { ...report.skipReasonCounts },
    };
  };
  const finalizeReport = (): Drive115IndexReport => snapshotReport(true);
  const sourceReports = (): Drive115SourceReport[] => enabledRoots.map((root) => ({
    rootCid: String(root.cid).trim(),
    entries: entries.filter((entry) => entry.rootCid === String(root.cid).trim()),
    // 缓存和续跑保留本轮新增观察，但不能借用混合快照作删除对账。
    complete: checkpoint === null && reuseManifest === null
      && exhaustedRoots.has(String(root.cid).trim()) && !truncatedRoots.has(String(root.cid).trim()),
  }));
  const buildCheckpoint = (): Drive115IndexCheckpoint => {
    // 连续受限递增冷却：计数随检查点携带，恢复成功后检查点清除、计数归零。
    const consecutiveBackoffs = (checkpoint?.consecutiveBackoffs ?? 0) + 1;
    // 闸门拒绝时以闸门给的 retryAt 为恢复时间（冷却到期后再续扫）；无 retryAt 才退回递增冷却。
    const backoffResumeAt = now() + drive115ResumeBackoffMs(consecutiveBackoffs);
    const resumeAt = gateBlocked && gateRetryAt > 0 ? gateRetryAt : backoffResumeAt;
    return {
      version: 1,
      rootCids: enabledRoots.map((root) => String(root.cid).trim()),
      scanDepth,
      nextRootIndex: checkpointRootIndex,
      rootListingComplete: checkpointRootListingComplete,
      nextRootOffset: checkpointRootOffset,
      pendingQueue: [...checkpointQueue],
      stats: { ...stats },
      containerFoldersSeen,
      report: snapshotReport(false),
      consecutiveBackoffs,
      resumeAt,
      createdAt: checkpoint?.createdAt || now(),
      updatedAt: now(),
    };
  };

  // 进行中每处理若干个文件夹就推一次报告快照，供设置页实时下钻
  const REPORT_FLUSH_EVERY = 10;
  const maybeFlushReport = (): void => {
    if (!deps.onReport) return;
    const processed = stats.indexed + stats.skipped;
    if (processed === 0 || processed % REPORT_FLUSH_EVERY !== 0) return;
    deps.onReport(snapshotReport(false));
  };

  /** 构建「本轮已入库合并进旧索引」的完整快照，供增量落盘。 */
  const buildPartialState = (): Drive115LibraryIndexState => {
    const { mergedEntries } = mergePartialEntries(previous, entries);
    return {
      version: 1,
      updatedAt: now(),
      entries: mergedEntries,
      stats: { ...stats, indexed: mergedEntries.length },
      lastError: undefined,
    };
  };

  /** 记录一条入库条目，并按 flushEveryN 触发增量落盘。 */
  const pushIndexedEntry = (entry: Drive115LibraryEntry): void => {
    entries.push(entry);
    stats.indexed += 1;
    if (!entry.code) stats.unrecognized += 1;
    recordIndexed(entry);
    emitProgress();
    if (deps.onPartialState && stats.indexed % flushEveryN === 0) {
      void deps.onPartialState(buildPartialState());
    }
  };

  const requestCancel = (): boolean => {
    if (!deps.signal?.aborted && !deps.shouldCancel?.()) return false;
    cancelled = true;
    hardError = CANCELLED_MESSAGE;
    return true;
  };

  const emitProgress = (message?: string) => {
    deps.onProgress?.({
      phase: 'folder',
      message: message || `已扫描 ${stats.foldersSeen} 个影片文件夹，入库 ${stats.indexed}`,
      rootsTotal: enabledRoots.length,
      rootsDone,
      foldersSeen: stats.foldersSeen,
      indexed: stats.indexed,
      skipped: stats.skipped,
      apiCalls: stats.apiCalls,
    });
    maybeFlushReport();
  };

  const listFilesWithRetry = async (params: {
    cid: string;
    name: string;
    offset?: number;
    fallbackMessage: string;
    beforeCall: () => Promise<void>;
  }): Promise<Awaited<ReturnType<ListFilesFn>> | null> => {
    for (let attempt = 0; ; attempt += 1) {
      if (requestCancel()) return null;
      await params.beforeCall();
      if (requestCancel()) return null;
      stats.apiCalls += 1;

      let result: Awaited<ReturnType<ListFilesFn>>;
      try {
        result = await deps.listFiles({
          cid: params.cid,
          limit: DRIVE115_INDEX_LIMITS.pageLimit,
          offset: params.offset || 0,
          signal: deps.signal,
        });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        // 770004 账号访问上限：由闸门账号冷却处理，不进入普通临时错误重试/熔断
        if (isDrive115AccountLimitError(msg)) {
          gateBlocked = true;
          gateReason = gateReason || '770004-cooldown';
          resumable = true;
          hardError = `索引已暂停：${msg}`;
          return null;
        }
        const limited = isLikelyRateLimitError(msg);
        const retryable = limited || isTransientDirectoryListError(msg);
        if (rate.markFailure(msg, limited)) {
          resumable = retryable;
          hardError = rate.getTripReason();
          return null;
        }
        if (!retryable) throw e;
        if (attempt >= maxListRetries) {
          resumable = true;
          hardError = `目录访问暂时失败，已保存进度等待继续：${msg}`;
          return null;
        }
        const waitMs = retryBaseMs * (2 ** attempt);
        emitProgress(`115 接口繁忙，${Math.ceil(waitMs / 1000)} 秒后重试：${params.name}`);
        if (requestCancel()) return null;
        if (waitMs > 0) await retrySleep(waitMs);
        continue;
      }

      if (requestCancel()) return null;

      // 闸门拒绝（770004 冷却/日预算/间距/桶退避）：立即停止，不重试、不记 list_failed、不计入熔断。
      const gateBlock = readDrive115GateBlockResult(result);
      if (gateBlock) {
        gateBlocked = true;
        gateReason = gateBlock.reason;
        gateRetryAt = gateBlock.retryAt;
        resumable = true;
        hardError = `索引已暂停：${gateBlock.message}`;
        return null;
      }

      if (result.success) {
        rate.markSuccess();
        return result;
      }

      const msg = result.message || params.fallbackMessage;
      const limited = isLikelyRateLimitError(msg, result.code);
      const retryable = limited || isTransientDirectoryListError(msg, result.code);
      if (rate.markFailure(msg, limited)) {
        resumable = retryable;
        hardError = rate.getTripReason();
        return null;
      }
      if (!retryable) return result;
      if (attempt >= maxListRetries) {
        resumable = true;
        hardError = `目录访问暂时失败，已保存进度等待继续：${msg}`;
        return null;
      }

      const waitMs = retryBaseMs * (2 ** attempt);
      emitProgress(`115 接口繁忙，${Math.ceil(waitMs / 1000)} 秒后重试：${params.name}`);
      if (requestCancel()) return null;
      if (waitMs > 0) await retrySleep(waitMs);
    }
  };

  const listRootPage = async (
    cid: string,
    offset: number,
  ): Promise<Array<Record<string, unknown>> | null> => {
    const rootList = await listFilesWithRetry({
      cid,
      name: `根目录 ${cid}（第 ${Math.floor(offset / DRIVE115_INDEX_LIMITS.pageLimit) + 1} 页）`,
      offset,
      fallbackMessage: '列出根目录失败',
      beforeCall: () => rate.beforeRootCall(),
    });
    if (!rootList || hardError) return null;
    if (!rootList.success) {
      stats.skipped += 1;
      recordSkip(cid, cid, 'list_failed', rootList.message, readNumericCode(rootList.code));
      return null;
    }
    return (rootList.data || []) as Array<Record<string, unknown>>;
  };

  const listFolder = async (cid: string, name: string): Promise<ListedFolder | null> => {
    const fileList = await listFilesWithRetry({
      cid,
      name,
      fallbackMessage: `列出文件夹失败：${name}`,
      beforeCall: () => rate.beforeFolderCall(),
    });
    if (!fileList || hardError) return null;
    if (!fileList.success) {
      stats.skipped += 1;
      recordSkip(name, cid, 'list_failed', fileList.message, readNumericCode(fileList.code));
      return null;
    }
    return {
      cid,
      name,
      data: (fileList.data || []) as Array<Record<string, unknown>>,
    };
  };

  deps.onProgress?.({
    phase: 'start',
    message: `开始索引 ${enabledRoots.length} 个片库根目录，深度 ${scanDepth} 层`,
    rootsTotal: enabledRoots.length,
    rootsDone: 0,
    foldersSeen: 0,
    indexed: 0,
    skipped: 0,
    apiCalls: 0,
  });

  if (!enabledRoots.length) {
    const emptyState: Drive115LibraryIndexState = {
      version: 1,
      updatedAt: now(),
      entries: [],
      stats,
      lastError: undefined,
    };
    deps.onProgress?.({
      phase: 'done',
      message: '未配置启用的片库根目录',
      rootsTotal: 0,
      rootsDone: 0,
      foldersSeen: 0,
      indexed: 0,
      skipped: 0,
      apiCalls: 0,
    });
    return {
      success: true,
      keptPrevious: false,
      state: emptyState,
      report: finalizeReport(),
      sourceReports: sourceReports(),
      message: '未配置启用的片库根目录',
    };
  }

  outer: for (let rootIndex = checkpointRootIndex; rootIndex < enabledRoots.length; rootIndex += 1) {
    const root = enabledRoots[rootIndex];
    if (!root) continue;
    const rootCid = String(root.cid).trim();
    activeRootCid = rootCid;
    try {
      const resumesCurrentRoot = checkpoint && rootIndex === checkpointRootIndex;
      const queue: FolderQueueItem[] = resumesCurrentRoot ? [...checkpointQueue] : [];
      const queuedCids = new Set(queue.map((item) => item.cid));
      let rootListingComplete = resumesCurrentRoot ? checkpointRootListingComplete : false;
      let rootOffset = resumesCurrentRoot ? checkpointRootOffset : 0;
      if (!resumesCurrentRoot && reuseManifest) {
        const cached = manifestRootListings[rootCid];
        if (cached) {
          rootListingComplete = cached.listingComplete;
          rootOffset = cached.listingComplete ? 0 : cached.offset;
          for (const mItem of manifestItems.values()) {
            if (mItem.rootCid !== rootCid || mItem.status !== 'pending') continue;
            if (queuedCids.has(mItem.cid)) continue;
            queuedCids.add(mItem.cid);
            queue.push({ cid: mItem.cid, name: mItem.name, depth: mItem.depth, rootCid });
          }
        }
      }
      checkpointRootIndex = rootIndex;
      checkpointQueue = [...queue];

      // 先完整发现根目录的一级目录。每页最多 1150 项；限流时保存 offset 和已发现队列，
      // 恢复后直接请求未完成页，不会重复读取已完成页。
      while (!rootListingComplete) {
        checkpointRootListingComplete = false;
        checkpointRootOffset = rootOffset;
        const rootData = await listRootPage(rootCid, rootOffset);
        if (hardError) break outer;
        if (!rootData) {
          rootsDone += 1;
          checkpointRootIndex = rootIndex + 1;
          checkpointRootListingComplete = false;
          checkpointRootOffset = 0;
          checkpointQueue = [];
          manifestRootListings[rootCid] = { listingComplete: false, offset: 0 };
          continue outer;
        }
        for (const folder of splitFolders(rootData)) {
          const cid = folderId(folder);
          if (!cid || queuedCids.has(cid)) continue;
          const name = folderName(folder) || cid;
          queuedCids.add(cid);
          queue.push({
            cid,
            name,
            depth: 1,
            rootCid,
          });
          recordManifestDiscovery({ cid, name, parentCid: rootCid, depth: 1, rootCid });
        }
        checkpointQueue = [...queue];
        if (rootData.length < DRIVE115_INDEX_LIMITS.pageLimit) {
          rootListingComplete = true;
          checkpointRootListingComplete = true;
          checkpointRootOffset = 0;
        } else {
          rootOffset += rootData.length;
          checkpointRootOffset = rootOffset;
        }
        manifestRootListings[rootCid] = rootListingComplete
          ? { listingComplete: true, offset: 0 }
          : { listingComplete: false, offset: rootOffset };
      }
      manifestRootListings[rootCid] = {
        listingComplete: rootListingComplete,
        offset: rootListingComplete ? 0 : rootOffset,
      };

      for (let index = 0; index < queue.length; index += 1) {
        if (rate.isTripped()) {
          hardError = rate.getTripReason();
          break outer;
        }
        if (requestCancel()) break outer;
        const item = queue[index];
        if (!item || !item.cid) continue;
        checkpointQueue = queue.slice(index);
        if (reuseManifest && manifestItems.get(item.cid)?.status === 'processed') {
          checkpointQueue = queue.slice(index + 1);
          continue;
        }
        const listed = await listFolder(item.cid, item.name);
        if (hardError) break outer;
        if (!listed) continue;
        markManifestProcessed(item.cid);
        // 旧索引器对子目录只读一页；满页不能证明已耗尽，不参与删除对账。
        if (listed.data.length >= DRIVE115_INDEX_LIMITS.pageLimit) truncatedRoots.add(rootCid);

        const built = buildEntry({
          rootCid: item.rootCid,
          folderCid: listed.cid,
          folderName: listed.name,
          files: listed.data,
          now: now(),
        });
        if (built.skipReason === 'no_pickcode') truncatedRoots.add(rootCid);
        if (built.entry) {
          if (splitFolders(listed.data).length > 0) truncatedRoots.add(rootCid);
          stats.foldersSeen += 1;
          pushIndexedEntry(built.entry);
          checkpointQueue = queue.slice(index + 1);
          continue;
        }

        const childFolders = splitFolders(listed.data);
        const childFiles = splitFiles(listed.data);
        if (item.depth >= scanDepth && childFolders.length > 0) truncatedRoots.add(rootCid);
        if (item.depth < scanDepth && childFolders.length > 0) {
          containerFoldersSeen += 1;
          const nestedItems: FolderQueueItem[] = [];
          for (const child of childFolders) {
            const childCid = folderId(child);
            if (!childCid) continue;
            const childName = folderName(child) || childCid;
            nestedItems.push({
              cid: childCid,
              name: childName,
              depth: item.depth + 1,
              rootCid: item.rootCid,
            });
            recordManifestDiscovery({
              cid: childCid,
              name: childName,
              parentCid: item.cid,
              depth: item.depth + 1,
              rootCid: item.rootCid,
            });
          }
          // Prioritize the current branch so actor/category structures start producing entries
          // before a large root's remaining container folders are exhausted.
          if (nestedItems.length > 0) queue.splice(index + 1, 0, ...nestedItems);
          checkpointQueue = queue.slice(index + 1);
          continue;
        }

        // 叶子目录：没有可入库视频。区分「像影片候选目录」(计入 foldersSeen) 与「纯空目录」
        const reason: Drive115IndexSkipReason = built.skipReason ?? 'no_video';
        if (childFiles.length > 0 || item.depth >= scanDepth) {
          stats.foldersSeen += 1;
        }
        stats.skipped += 1;
        recordSkip(listed.name, listed.cid, reason);
        checkpointQueue = queue.slice(index + 1);
        emitProgress();
      }

      exhaustedRoots.add(rootCid);
      rootsDone += 1;
      checkpointRootIndex = rootIndex + 1;
      checkpointQueue = [];
      checkpointRootListingComplete = false;
      checkpointRootOffset = 0;
      manifestRootListings[rootCid] = { listingComplete: true, offset: 0 };
      deps.onProgress?.({
        phase: 'root',
        message: `根目录完成：${root.path || root.name || rootCid}`,
        rootsTotal: enabledRoots.length,
        rootsDone,
        foldersSeen: stats.foldersSeen,
        indexed: stats.indexed,
        skipped: stats.skipped,
        apiCalls: stats.apiCalls,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (isDrive115AccountLimitError(msg)) {
        gateBlocked = true;
        gateReason = gateReason || '770004-cooldown';
        resumable = true;
        hardError = `索引已暂停：${msg}`;
        break outer;
      }
      if (rate.isTripped() || isLikelyRateLimitError(msg)) {
        resumable = true;
        hardError = rate.getTripReason() || msg;
        break outer;
      }
      hardError = msg;
      break outer;
    }
  }

  if (hardError) {
    const partialIndexed = entries.length;
    const { mergedEntries, partialMerged, keptPrevious } = mergePartialEntries(previous, entries);
    const shouldKeepProgressStats = partialMerged || checkpoint !== null;
    const state: Drive115LibraryIndexState = {
      version: 1,
      updatedAt: shouldKeepProgressStats ? now() : previous?.updatedAt || 0,
      entries: mergedEntries,
      stats: shouldKeepProgressStats
        ? { ...stats, indexed: mergedEntries.length }
        : previous?.stats || { ...stats },
      lastError: hardError,
    };
    const detail = partialMerged
      ? `${hardError}（已合并保存本轮 ${partialIndexed} 条）`
      : hardError;
    deps.onProgress?.({
      phase: 'error',
      message: detail,
      rootsTotal: enabledRoots.length,
      rootsDone,
      foldersSeen: stats.foldersSeen,
      indexed: stats.indexed,
      skipped: stats.skipped,
      apiCalls: stats.apiCalls,
    });
    const savedCheckpoint = resumable && !cancelled && (checkpointQueue.length > 0 || !checkpointRootListingComplete)
      ? buildCheckpoint()
      : undefined;
    return {
      success: false,
      keptPrevious,
      partialMerged,
      partialIndexed,
      cancelled,
      state,
      report: finalizeReport(),
      sourceReports: sourceReports(),
      checkpoint: savedCheckpoint,
      resumable: resumable && !cancelled,
      gateBlocked: gateBlocked ? true : undefined,
      gateReason: gateBlocked ? gateReason : undefined,
      retryAt: savedCheckpoint?.resumeAt,
      manifest: manifestItems.size > 0 ? buildManifest() : undefined,
      manifestReused: reuseManifest ? true : undefined,
      message: detail,
    };
  }

  const previousEntries = previous && Array.isArray(previous.entries) ? previous.entries : [];
  if (entries.length === 0 && previousEntries.length > 0 && previous) {
    const state: Drive115LibraryIndexState = {
      version: previous.version,
      updatedAt: previous.updatedAt,
      entries: previous.entries,
      stats: previous.stats,
      lastError: undefined,
    };
    const keptMessage = reuseManifest
      ? '24 小时内目录清单已复用，未重复请求已完成目录'
      : '未发现可入库影片，已保留上一份索引';
    deps.onProgress?.({
      phase: 'done',
      message: keptMessage,
      rootsTotal: enabledRoots.length,
      rootsDone,
      foldersSeen: stats.foldersSeen,
      indexed: 0,
      skipped: stats.skipped,
      apiCalls: stats.apiCalls,
    });
    return {
      success: true,
      keptPrevious: true,
      state,
      report: finalizeReport(),
      sourceReports: sourceReports(),
      manifest: manifestItems.size > 0 ? buildManifest() : undefined,
      manifestReused: reuseManifest ? true : undefined,
      message: keptMessage,
    };
  }

  const needsMerge = checkpoint !== null || reuseManifest !== null;
  const finalEntries = needsMerge
    ? mergePartialEntries(previous, entries).mergedEntries
    : entries;
  const state: Drive115LibraryIndexState = {
    version: 1,
    updatedAt: now(),
    entries: finalEntries,
    stats: needsMerge ? { ...stats, indexed: finalEntries.length } : stats,
    lastError: undefined,
  };
  deps.onProgress?.({
    phase: 'done',
    message: `索引完成：${stats.indexed} 条（跳过 ${stats.skipped}）`,
    rootsTotal: enabledRoots.length,
    rootsDone,
    foldersSeen: stats.foldersSeen,
    indexed: stats.indexed,
    skipped: stats.skipped,
    apiCalls: stats.apiCalls,
  });
  return {
    success: true,
    keptPrevious: false,
    state,
    report: finalizeReport(),
      sourceReports: sourceReports(),
    manifest: manifestItems.size > 0 ? buildManifest() : undefined,
    manifestReused: reuseManifest ? true : undefined,
    message: `索引完成：${stats.indexed} 条`,
  };
}
