/**
 * @file gateProtocol.ts
 * @description 115 账号级请求闸门的扩展内协议：后台消息类型、响应形状、Drive115GateClient 接口、
 *              可选 Cloud 端口（由 E4 注入具体实现）与账号键/错误分类辅助的集中再导出
 * @module features/drive115/gate
 *
 * 契约：.trellis/spec/shared/drive115-account-gate.md、design.md 4.3
 * 调用方：
 * - E2（V2 客户端/后台代理）：reserve → 发请求 → report；bucket 见 DRIVE115_GATE_BUCKETS
 * - E3（媒体库扫描）：扫描请求 bucket='media-scan'
 * - E4（Cloud 同步 / 设置 UI）：实现 Drive115GateCloudPort 并用 setDrive115GateCloudPort 注入；UI 读 STATUS
 */

import type {
  Drive115GateBucketId,
  Drive115GateBucketStatus,
  Drive115GateClassification,
  Drive115GateMergeBucketSnapshot,
  Drive115GateMergeSnapshot,
  Drive115GateOutcomeKind,
  Drive115GateStatusView,
} from './gateModel';

// 统一再导出：E2/E3/E4 只从这里或 gateModel 导入，不各自复制常量/规则
export {
  DRIVE115_GATE_BUCKETS,
  DRIVE115_GATE_REASONS,
  DRIVE115_GATE_CODE_ACCOUNT_LIMIT,
  DRIVE115_GATE_CODE_AUTH_REFRESH_THROTTLE,
  DRIVE115_GATE_COOLDOWN_REASON_ACCOUNT_LIMIT,
  DRIVE115_GATE_COOLDOWN_BASE_MS,
  DRIVE115_GATE_COOLDOWN_MULTIPLIER,
  DRIVE115_GATE_COOLDOWN_MAX_MS,
  DRIVE115_GATE_PROBE_LEASE_TTL_MS,
  DRIVE115_GATE_PERMIT_LEASE_TTL_MS,
  DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS,
  DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET,
  DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS,
  DRIVE115_GATE_BUCKET_MIN_INTERVAL_FLOOR_MS,
  DRIVE115_GATE_OUTCOME_KINDS,
  DRIVE115_DEFAULT_APP_ID,
  DRIVE115_OPENLIST_SCAN_APP_ID,
  DRIVE115_UNKNOWN_UID,
  isDrive115GateBucketId,
  isDrive115GateOutcomeKind,
  resolveDrive115GateConfig,
  classifyDrive115Response,
  resolveDrive115GateReportOutcome,
  normalizeDrive115Code,
  resolveDrive115EnvelopeState,
  resolveDrive115AppId,
  resolveDrive115Uid,
  resolveDrive115AccountKey,
  resolveDrive115AccountKeyFromSettings,
  parseDrive115AccountKey,
  isValidDrive115AccountKey,
  isCloudSyncableDrive115AccountKey,
  projectDrive115GateStatus,
  sanitizeDrive115GateMergeSnapshot,
} from './gateModel';

export type {
  Drive115GateBucketId,
  Drive115GateBucketStatus,
  Drive115GateClassification,
  Drive115GateConfig,
  Drive115GateConfigInput,
  Drive115GateOutcomeKind,
  Drive115GateMergeSnapshot,
  Drive115GateMergeBucketSnapshot,
  Drive115GateStatusView,
  Drive115AccountKeyInfo,
  Drive115AccountSettingsInput,
} from './gateModel';

// ---------------------------------------------------------------------------
// 后台消息类型（页面/内容脚本 → background；后台内部代码直接调单例）
// ---------------------------------------------------------------------------

export const DRIVE115_GATE_MESSAGE = {
  RESERVE: 'DRIVE115_GATE_RESERVE',
  REPORT: 'DRIVE115_GATE_REPORT',
  STATUS: 'DRIVE115_GATE_STATUS',
  MERGE: 'DRIVE115_GATE_MERGE',
} as const;

export type Drive115GateMessageType = typeof DRIVE115_GATE_MESSAGE[keyof typeof DRIVE115_GATE_MESSAGE];

export const DRIVE115_GATE_MESSAGE_TYPES: readonly Drive115GateMessageType[] = [
  DRIVE115_GATE_MESSAGE.RESERVE,
  DRIVE115_GATE_MESSAGE.REPORT,
  DRIVE115_GATE_MESSAGE.STATUS,
  DRIVE115_GATE_MESSAGE.MERGE,
];

export function isDrive115GateMessageType(value: unknown): value is Drive115GateMessageType {
  return typeof value === 'string' && (DRIVE115_GATE_MESSAGE_TYPES as readonly string[]).includes(value);
}

/** 预留请求的输入（accountKey 缺省时由后台按当前设置解析） */
export interface Drive115GateReserveInput {
  accountKey?: string;
  bucket: string;
  /** 调用方标识（仅日志/诊断，不参与决策） */
  client?: string;
}

export interface Drive115GateReportInput {
  accountKey?: string;
  bucket: string;
  leaseId: string;
  ok: boolean;
  httpStatus?: number;
  /** 业务码（数字或数字字符串）；770004 / 40140117 / 429 由闸门分类 */
  code?: number | string | null;
  /** 调用方已用 classifyDrive115Response 分类时可直接传入 */
  kind?: Drive115GateOutcomeKind;
  client?: string;
}

export interface Drive115GateStatusInput {
  accountKey?: string;
}

export interface Drive115GateMergeRequest {
  accountKey?: string;
  /** 待合并的状态快照（cool-down 字段与 buckets 数字字段）；由 sanitizeDrive115GateMergeSnapshot 校验 */
  state: Drive115GateMergeSnapshot;
  client?: string;
}

export interface Drive115GateReserveMessage extends Drive115GateReserveInput {
  type: typeof DRIVE115_GATE_MESSAGE.RESERVE;
}

export interface Drive115GateReportMessage extends Drive115GateReportInput {
  type: typeof DRIVE115_GATE_MESSAGE.REPORT;
}

export interface Drive115GateStatusMessage extends Drive115GateStatusInput {
  type: typeof DRIVE115_GATE_MESSAGE.STATUS;
}

export interface Drive115GateMergeMessage extends Drive115GateMergeRequest {
  type: typeof DRIVE115_GATE_MESSAGE.MERGE;
}

export type Drive115GateMessage =
  | Drive115GateReserveMessage
  | Drive115GateReportMessage
  | Drive115GateStatusMessage
  | Drive115GateMergeMessage;

// ---------------------------------------------------------------------------
// 响应形状
// ---------------------------------------------------------------------------

export type Drive115GateDecisionSource = 'local' | 'cloud';

export interface Drive115GateReserveDecision {
  allowed: boolean;
  /** allowed | 770004-cooldown | probe-in-flight | request-spacing | bucket-backoff | daily-budget */
  reason: string;
  /** 被拒绝时可重试时间（Unix 毫秒）；放行时为 0 */
  retryAt: number;
  now: number;
  accountKey: string;
  bucket: string;
  leaseId?: string;
  nextAllowedAt?: number;
  cooldownUntil: number;
  cooldownStreak: number;
  /** 本次许可是否为冷却到期后的半开探测（全局只允许一个） */
  probe: boolean;
  /** 决策来源：cloud = Cloud 授予的租约；local = 本地闸门（含 Cloud 不可达回退） */
  source: Drive115GateDecisionSource;
}

export type Drive115GateReserveResponse =
  | { success: true; decision: Drive115GateReserveDecision }
  | { success: false; error: string; reason?: string };

export interface Drive115GateReportDecision {
  accepted: boolean;
  applied: boolean;
  idempotent: boolean;
  reason?: string;
  outcomeKind: Drive115GateOutcomeKind;
  now: number;
  accountKey: string;
  bucket: string;
  status: Drive115GateStatusView;
  source: 'local' | 'cloud' | 'local+cloud';
}

export type Drive115GateReportResponse =
  | { success: true; decision: Drive115GateReportDecision }
  | { success: false; error: string; reason?: string };

export type Drive115GateStatusResponse =
  | { success: true; status: Drive115GateStatusView }
  | { success: false; error: string };

export type Drive115GateMergeResponse =
  | { success: true; status: Drive115GateStatusView }
  | { success: false; error: string };

export type Drive115GateMessageResponse =
  | Drive115GateReserveResponse
  | Drive115GateReportResponse
  | Drive115GateStatusResponse
  | Drive115GateMergeResponse;

// ---------------------------------------------------------------------------
// 客户端接口（消息客户端与后台单例都实现它）
// ---------------------------------------------------------------------------

export interface Drive115GateClient {
  reserve(input: Drive115GateReserveInput): Promise<Drive115GateReserveResponse>;
  report(input: Drive115GateReportInput): Promise<Drive115GateReportResponse>;
  status(input?: Drive115GateStatusInput): Promise<Drive115GateStatusResponse>;
  merge(input: Drive115GateMergeRequest): Promise<Drive115GateMergeResponse>;
}

// ---------------------------------------------------------------------------
// 可选 Cloud 端口（E4 注入；未注入或返回 null 时回退本地闸门）
// ---------------------------------------------------------------------------

export interface Drive115GateCloudReserveInput {
  accountKey: string;
  bucket: Drive115GateBucketId;
  client?: string;
}

/** Cloud POST /v1/drive115/gate/reserve 的响应（design.md 4.3） */
export interface Drive115GateCloudReserveDecision {
  allowed: boolean;
  reason?: string;
  retryAt?: number;
  leaseId?: string;
  nextAllowedAt?: number;
  cooldownUntil?: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  now?: number;
}

export interface Drive115GateCloudReportInput {
  accountKey: string;
  bucket: Drive115GateBucketId;
  leaseId: string;
  ok: boolean;
  httpStatus?: number;
  code?: string;
  kind?: Drive115GateOutcomeKind;
  client?: string;
}

/** Cloud status / merge 返回的状态摘要（与本地状态保守合并） */
export interface Drive115GateCloudStatusSnapshot extends Drive115GateMergeSnapshot {
  now?: number;
}

export interface Drive115GateCloudPort {
  /** 向 Cloud 领许可；Cloud 不可达/超时/旧版 404/鉴权失败时返回 null（或抛错），服务回退本地闸门 */
  reserve(input: Drive115GateCloudReserveInput): Promise<Drive115GateCloudReserveDecision | null>;
  /** 上报请求结果（Cloud 失败可抛错，由服务记录，不影响本地状态） */
  report(input: Drive115GateCloudReportInput): Promise<void>;
  /** 拉取 Cloud 状态快照；不可达返回 null */
  status(input: { accountKey: string }): Promise<Drive115GateCloudStatusSnapshot | null>;
  /** 把本地状态摘要保守合并到 Cloud；不可达返回 null */
  merge(input: { accountKey: string; state: Drive115GateMergeSnapshot }): Promise<Drive115GateCloudStatusSnapshot | null>;
}
