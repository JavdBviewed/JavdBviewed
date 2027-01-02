/**
 * @file types.ts
 * @description 115 媒体库轻量索引类型
 * @module features/drive115/mediaLibrary
 */
import type { ParsedNfoSummary } from './parseEntryMeta';
import { DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS } from '../gate/gateProtocol';

/** 片库根目录（与设置 mediaLibraryRoots 对齐） */
export type Drive115MediaLibraryRoot = {
  cid: string;
  name?: string;
  path?: string;
  enabled: boolean;
};

/** 同一影片目录中的 NFO 候选，按详情解析优先级稳定排序。 */
export type Drive115NfoCandidate = {
  fileId: string;
  fileName: string;
  pickCode?: string;
};

/** 单条本地索引条目 */
export type Drive115LibraryEntry = {
  /** 稳定键：folderCid:videoFileId */
  key: string;
  /** 规范化番号；未识别时为空串 */
  code: string;
  title: string;
  folderCid: string;
  folderName: string;
  rootCid: string;
  videoFileId: string;
  pickCode: string;
  fileName: string;
  fileSize: number;
  coverFileId?: string;
  coverFileName?: string;
  nfoFileId?: string;
  nfoFileName?: string;
  /** NFO 文件 pick_code，供懒下载解析正文 */
  nfoPickCode?: string;
  /** 目录中的全部 NFO 候选；旧索引未提供时由 nfoFile* 兼容生成单候选。 */
  nfoCandidates?: Drive115NfoCandidate[];
  /** 封面文件 pick_code，供按需取封面直链 */
  coverPickCode?: string;
  /** NFO 解析摘要（标题/简介/年份 + 番号/演员/制作商/日期/类别/评分/时长/系列） */
  nfoSummary?: ParsedNfoSummary;
  updatedAt: number;
};

export type Drive115LibraryIndexStats = {
  roots: number;
  foldersSeen: number;
  indexed: number;
  skipped: number;
  unrecognized: number;
  apiCalls: number;
  /** 因 maxFolders 截断的文件夹数 */
  truncatedFolders: number;
};

export type Drive115LibraryIndexState = {
  version: 1;
  updatedAt: number;
  entries: Drive115LibraryEntry[];
  stats: Drive115LibraryIndexStats;
  lastError?: string;
};

/** 索引进度（可选回调） */
export type Drive115IndexProgress = {
  phase: 'start' | 'root' | 'folder' | 'done' | 'error';
  message: string;
  rootsTotal?: number;
  rootsDone?: number;
  foldersSeen?: number;
  indexed?: number;
  skipped?: number;
  apiCalls?: number;
};

/** 跳过原因（供索引结果详情窗口分类展示） */
export type Drive115IndexSkipReason =
  | 'no_video' // 文件夹内无视频文件
  | 'no_pickcode' // 有视频但缺少 pick_code，无法定位/播放
  | 'unrecognized_code' // 已入库但番号未识别（记为入库+未识别，不计入 skipped）
  | 'list_failed' // 列目录失败（非限流），跳过该目录
  | 'max_folders' // 达到单轮影片文件夹上限，截断
  | 'container_cap'; // 达到容器/分类目录上限，截断

/** 单条跳过明细 */
export type Drive115IndexSkip = {
  folderName: string;
  folderCid: string;
  reason: Drive115IndexSkipReason;
  /** 列目录失败时保留已脱敏的服务端/网络错误，供用户排查。 */
  failureMessage?: string;
  /** HTTP 或 115 原始错误码；仅用于分类与诊断。 */
  failureCode?: number;
};

/** 等待继续扫描的目录，成功处理过的目录不会再次请求。 */
export type Drive115IndexQueueItem = {
  cid: string;
  name: string;
  depth: number;
  rootCid: string;
};

/** 单条入库明细（详情窗口用，轻量） */
export type Drive115IndexIndexedItem = {
  code: string;
  title: string;
  folderName: string;
  /** 索引时识别到的封面文件名；为空表示该目录未发现图片元数据 */
  coverFileName?: string;
  /** 索引时识别到的 NFO 文件名；为空表示该目录未发现 NFO */
  nfoFileName?: string;
  /** 封面文件是否带可下载 pick_code */
  hasCoverPickCode?: boolean;
  /** NFO 文件是否带可下载 pick_code */
  hasNfoPickCode?: boolean;
};

/** 本轮索引结果明细报告（写入独立 storage，供设置页详情窗口下钻） */
export type Drive115IndexReport = {
  indexed: Drive115IndexIndexedItem[];
  skipped: Drive115IndexSkip[];
  /** 总计数（明细列表可能因上限被截断，总数不受截断影响） */
  indexedTotal: number;
  skippedTotal: number;
  /** 分原因跳过计数 */
  skipReasonCounts: Partial<Record<Drive115IndexSkipReason, number>>;
  /** 明细列表是否被上限截断 */
  truncatedList: boolean;
  rootsTotal: number;
  rootsDone: number;
  apiCalls: number;
  truncatedFolders: number;
  startedAt: number;
  finishedAt: number;
  cancelled?: boolean;
  error?: string;
};

export type Drive115SourceReport = {
  rootCid: string;
  entries: Drive115LibraryEntry[];
  complete: boolean;
};

export type Drive115IndexResult = {
  /** 只包含本轮实际访问所得，不能从与云索引合并后的 state 反推。 */
  sourceReports?: Drive115SourceReport[];
  success: boolean;
  /** 是否完全沿用旧索引（失败且本轮 0 条新入库时） */
  keptPrevious: boolean;
  /** 中断/失败时是否已将本轮已扫描条目合并进旧索引并落盘 */
  partialMerged?: boolean;
  /** 本轮中断前新入库条数（合并前） */
  partialIndexed?: number;
  /** True when the run was cancelled by the user. */
  cancelled?: boolean;
  state: Drive115LibraryIndexState;
  /** 本轮结果明细报告 */
  report?: Drive115IndexReport;
  /** 本轮构建/复用的目录清单；handlers 收尾时持久化（空清单不返回，避免覆盖有效缓存）。 */
  manifest?: Drive115IndexDirManifest;
  /** 本轮是否复用了 24 小时目录清单。 */
  manifestReused?: boolean;
  /** 限流或临时访问错误时保留，供后台冷却后续扫。 */
  checkpoint?: Drive115IndexCheckpoint;
  /** 本轮已暂停且可继续，而非永久失败。 */
  resumable?: boolean;
  /** 本轮是否因账号闸门拒绝（冷却/日预算/间距/桶退避）停止；停止时未发出 115 请求。 */
  gateBlocked?: boolean;
  /** 闸门拒绝原因（如 770004-cooldown / daily-budget / request-spacing / bucket-backoff）。 */
  gateReason?: string;
  /** 闸门/断点给出的下一次可继续时间（Unix 毫秒）。 */
  retryAt?: number;
  message?: string;
};

/** 115 分层扫描的短期恢复点，不包含授权信息。 */
export type Drive115IndexCheckpoint = {
  version: 1;
  rootCids: string[];
  scanDepth: number;
  nextRootIndex: number;
  /** 当前根目录的一级目录是否已全部按页发现。旧检查点默认为已完成，保持向后兼容。 */
  rootListingComplete?: boolean;
  /** 一级目录发现尚未读取的下一页 offset；只在 rootListingComplete=false 时有效。 */
  nextRootOffset?: number;
  pendingQueue: Drive115IndexQueueItem[];
  stats: Drive115LibraryIndexStats;
  containerFoldersSeen: number;
  report: Drive115IndexReport;
  /** 连续受限冷却次数；恢复成功后检查点清除，计数归零，下次从第 1 步重起。 */
  consecutiveBackoffs?: number;
  resumeAt: number;
  createdAt: number;
  updatedAt: number;
};

/** 递增冷却步长（毫秒）：第 n 次连续受限取第 n 步，超出表长取末步封顶。 */
export const DRIVE115_INDEX_RESUME_BACKOFF_STEPS_MS: readonly number[] = [
  1 * 60_000,
  5 * 60_000,
  10 * 60_000,
  30 * 60_000,
  60 * 60_000,
  120 * 60_000,
];

/** 目录清单内单个已发现目录项。 */
export type Drive115IndexDirManifestItem = {
  cid: string;
  name: string;
  parentCid: string;
  depth: number;
  rootCid: string;
  /** pending=已发现未列目录；processed=已完成列目录。 */
  status: 'pending' | 'processed';
};

/**
 * 24 小时目录清单缓存：一次发现（完整或中断）后的目录结构快照。
 * 未过期且根目录/深度与当前配置一致时，重索引默认复用（已完成目录零请求）。
 */
export type Drive115IndexDirManifest = {
  version: 1;
  rootCids: string[];
  scanDepth: number;
  discoveredAt: number;
  expiresAt: number;
  /** 每个根目录的发现分页游标（完成态 + 未读完 offset）。 */
  rootListings: Record<string, { listingComplete: boolean; offset: number }>;
  items: Drive115IndexDirManifestItem[];
};

/** 目录清单缓存有效期（24 小时）。 */
export const DRIVE115_INDEX_DIR_MANIFEST_TTL_MS = 24 * 60 * 60_000;

/** 写入 storage 的索引进度快照，供设置页实时展示 */
export type Drive115IndexProgressSnapshot = Drive115IndexProgress & {
  running: boolean;
  updatedAt: number;
};

export const DEFAULT_DRIVE115_LIBRARY_STATS: Drive115LibraryIndexStats = {
  roots: 0,
  foldersSeen: 0,
  indexed: 0,
  skipped: 0,
  unrecognized: 0,
  apiCalls: 0,
  truncatedFolders: 0,
};

export const DEFAULT_DRIVE115_LIBRARY_STATE: Drive115LibraryIndexState = {
  version: 1,
  updatedAt: 0,
  entries: [],
  stats: { ...DEFAULT_DRIVE115_LIBRARY_STATS },
};

/**
 * 扫描限频与保护参数。
 * 根目录/子目录的请求节拍统一取自账号闸门 media-scan 桶配置（standalone 默认 5000ms / 2000 次/天），
 * 不再使用 250/400ms 的裸节奏；实际请求仍由闸门 reserve 把关，不能靠本地参数绕过。
 */
const MEDIA_SCAN_BUCKET_CONFIG = DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS['media-scan'];
export const DRIVE115_INDEX_LIMITS = {
  /** 根目录之间最小间隔 ms（media-scan 桶 minIntervalMs） */
  rootIntervalMs: MEDIA_SCAN_BUCKET_CONFIG.minIntervalMs,
  /** 子目录 list 最小间隔 ms（与根目录共用同一账号级 media-scan 桶） */
  folderIntervalMs: MEDIA_SCAN_BUCKET_CONFIG.minIntervalMs,
  /** media-scan 桶每日请求预算（由闸门记账，本地不重复计数） */
  mediaScanDayBudget: MEDIA_SCAN_BUCKET_CONFIG.dayBudget,
  /** 连续限流错误达到此数则熔断 */
  circuitBreakerThreshold: 3,
  /** listFiles 每页 limit */
  pageLimit: 1150,
} as const;
