/**
 * @file drive115Gate.ts
 * @description 115 账号级请求闸门（Cloud 权威账本）的 HTTP API 请求/响应类型。
 *              字段与 Cloud `internal/drive115gate` 的 JSON 对齐（design.md 4.3）。
 * @module @javdb/sync-client
 */

/** 单个接口桶的 Cloud 状态投影（GET status / merge 返回的 buckets 值） */
export interface Drive115GateBucketStatus {
  bucket: string;
  nextAllowedAt: number;
  day: string;
  dayUsed: number;
  dayBudget: number;
  /** 当日剩余额度 */
  remaining: number;
  minIntervalMs: number;
  failures: number;
  retryAt: number;
  retryReason?: string;
  lastCode?: string;
  updatedAt: number;
}

/** GET /v1/drive115/gate/status 的响应（Cloud Status 投影） */
export interface Drive115GateStatusReadback {
  accountKey: string;
  /** 服务器时钟（Unix 毫秒）；客户端用它换算剩余时间，避免本地时钟偏差提前解除冷却 */
  now: number;
  cooldownUntil: number;
  cooldownRemainingMs?: number;
  cooldownStreak: number;
  cooldownReason?: string;
  probeInFlightUntil?: number;
  buckets: Record<string, Drive115GateBucketStatus>;
  updatedAt: number;
}

/** POST /v1/drive115/gate/reserve 请求体 */
export interface Drive115GateReserveRequest {
  accountKey: string;
  bucket: string;
  /** 调用方标识（仅诊断，可选） */
  client?: string;
}

/** POST /v1/drive115/gate/reserve 响应（Cloud ReserveResult） */
export interface Drive115GateReserveResult {
  allowed: boolean;
  reason?: string;
  retryAt?: number;
  leaseId?: string;
  nextAllowedAt?: number;
  cooldownUntil?: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  probe?: boolean;
  day?: string;
  dayUsed?: number;
  dayBudget?: number;
  now: number;
}

/** POST /v1/drive115/gate/report 请求体（code 统一为字符串，兼容 Cloud 的 string 解码） */
export interface Drive115GateReportRequest {
  accountKey: string;
  bucket: string;
  leaseId: string;
  ok: boolean;
  httpStatus?: number;
  /** 115 业务码（数字字符串，如 "770004"）；非数字字符串由 Cloud 校验拒绝 */
  code?: string;
}

/** POST /v1/drive115/gate/report 响应（Cloud FinishResult 或状态摘要；2xx 即视为成功） */
export interface Drive115GateReportAck {
  applied?: boolean;
  duplicate?: boolean;
  leaseId?: string;
  cooldownUntil?: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  bucketRetryAt?: number;
  bucketRetryReason?: string;
  nextAllowedAt?: number;
  now?: number;
}

/** merge 请求里的桶状态摘要（只含数字/日期字段，无租约） */
export interface Drive115GateMergeBucketState {
  nextAllowedAt?: number;
  day?: string;
  dayUsed?: number;
  dayBudget?: number;
  minIntervalMs?: number;
  failures?: number;
  retryAt?: number;
  retryReason?: string;
  lastCode?: string;
  updatedAt?: number;
}

/** merge 请求里的账号状态摘要 */
export interface Drive115GateMergeState {
  cooldownUntil?: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  buckets?: Record<string, Drive115GateMergeBucketState>;
  updatedAt?: number;
}

/** POST /v1/drive115/gate/merge 请求体（state 为账号状态摘要包裹） */
export interface Drive115GateMergeRequest {
  accountKey: string;
  state: Drive115GateMergeState;
}

/**
 * 闸门 API 方法集合（附加到 CloudApi / ApiClient）。
 * 旧版 Cloud 没有这些路由时返回 404，调用方按「Cloud 闸门不可用」回退本地（不阻断 115 功能）。
 */
export interface Drive115GateApi {
  drive115GateReserve(
    body: Drive115GateReserveRequest,
    options?: GateRequestOptions,
  ): Promise<Drive115GateReserveResult>;

  drive115GateReport(
    body: Drive115GateReportRequest,
    options?: GateRequestOptions,
  ): Promise<Drive115GateReportAck>;

  drive115GateStatus(
    accountKey: string,
    options?: GateRequestOptions,
  ): Promise<Drive115GateStatusReadback>;

  drive115GateMerge(
    body: Drive115GateMergeRequest,
    options?: GateRequestOptions,
  ): Promise<Drive115GateStatusReadback>;
}

/** 闸门请求可取消（调用方用 AbortSignal 做短超时；刷新/重试仍走 ApiClient 同一通道） */
export interface GateRequestOptions {
  signal?: AbortSignal;
}
