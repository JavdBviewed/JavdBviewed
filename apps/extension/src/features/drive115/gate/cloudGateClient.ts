/**
 * @file cloudGateClient.ts
 * @description 115 账号级请求闸门的 Cloud 客户端（Drive115GateCloudPort 实现）：
 *              用现有 Cloud ApiClient（token/刷新/鉴权通道）调用 /v1/drive115/gate/*；
 *              短超时、连接未登录不发请求、404/401/403/5xx/超时回退本地闸门；
 *              服务器时间换算（响应 now 计算剩余时间，本地时钟偏差不提前解除冷却）；
 *              回报失败进入本地 outbox 待补报。
 * @module features/drive115/gate
 *
 * 契约：.trellis/spec/shared/drive115-account-gate.md、design.md 4.3
 * 调用方：cloudGateSync（连接生命周期/重连 merge/outbox 补报）→ backgroundGateService 单例
 */
import {
  SyncHttpError,
  type ApiClient,
  type Drive115GateMergeBucketState,
  type Drive115GateMergeRequest,
  type Drive115GateMergeState,
  type Drive115GateReportRequest,
  type Drive115GateReserveRequest,
} from '@javdb/sync-client';
import {
  isCloudSyncableDrive115AccountKey,
  isDrive115GateBucketId,
  isValidDrive115AccountKey,
  normalizeDrive115Code,
  sanitizeDrive115GateMergeSnapshot,
  type Drive115GateBucketId,
  type Drive115GateMergeSnapshot,
} from './gateModel';
import type {
  Drive115GateCloudPort,
  Drive115GateCloudReportInput,
  Drive115GateCloudReserveDecision,
  Drive115GateCloudReserveInput,
  Drive115GateCloudStatusSnapshot,
} from './gateProtocol';
import { STORAGE_KEYS } from '../../../utils/config';

/** Cloud 闸门请求默认超时：超过即视为不可达并回退本地闸门（不阻塞 115 功能） */
export const DRIVE115_GATE_CLOUD_TIMEOUT_MS = 1500;
/** 旧版 Cloud（404/405/501）闸门不可用缓存：期间不再发请求，避免每次 115 调用都撞 404 */
export const DRIVE115_GATE_CLOUD_UNSUPPORTED_CACHE_MS = 5 * 60 * 1000;
/** 401/403 会话/账号不匹配缓存：避免重试风暴（会话恢复后由 storage 监听重建客户端） */
export const DRIVE115_GATE_CLOUD_AUTH_CACHE_MS = 60 * 1000;
/** 网络/超时/5xx 短缓存：连续请求时短时间内直接回退本地，不逐个等超时 */
export const DRIVE115_GATE_CLOUD_TRANSIENT_CACHE_MS = 5 * 1000;
/** 响应结构无效缓存 */
export const DRIVE115_GATE_CLOUD_INVALID_CACHE_MS = 60 * 1000;
/** 服务器时钟偏移的沿用时间（超过后不再用旧偏移改写时间戳） */
const SERVER_SKEW_TTL_MS = 30 * 60 * 1000;
/** 待补报事件最大保留时间（超过后 Cloud 租约基本失效，丢弃避免无限堆积） */
const OUTBOX_TTL_MS = 30 * 60 * 1000;
const OUTBOX_MAX_ENTRIES = 100;
/** chrome.storage.local 待补报键（统一登记在 utils/config，便于数据资产盘点） */
export const DRIVE115_GATE_CLOUD_OUTBOX_STORAGE_KEY = STORAGE_KEYS.DRIVE115_ACCOUNT_GATE_CLOUD_OUTBOX;

export type Drive115GateCloudLogger = (
  level: 'warn' | 'error',
  message: string,
  data?: Record<string, unknown>,
) => void;

/** 可注入的 outbox 持久化（单测用内存实现） */
export interface Drive115GateCloudOutboxStorage {
  read(): Promise<unknown>;
  write(value: unknown): Promise<void>;
}

/** Cloud 客户端只需要闸门的 4 个 API 方法（便于单测注入假实现） */
export type Drive115GateCloudApi = Pick<
  ApiClient,
  'drive115GateReserve' | 'drive115GateReport' | 'drive115GateStatus' | 'drive115GateMerge'
>;

export interface Drive115GateCloudClientOptions {
  /** Cloud API（未登录/未连接时传 null：所有方法直接不可用，不发请求） */
  api: Drive115GateCloudApi | null;
  /** 注入时钟（Unix 毫秒） */
  now?: () => number;
  /** 单次请求超时（毫秒），默认 1500 */
  timeoutMs?: number;
  /** 请求体里的调用方标识（可选，仅诊断） */
  clientLabel?: string;
  /** outbox 持久化；不传时 chrome.storage.local（无 chrome 环境退化为进程内内存） */
  outboxStorage?: Drive115GateCloudOutboxStorage;
  log?: Drive115GateCloudLogger;
}

/** 扩展 Cloud 端口：4 个闸门方法 + outbox 补报/大小查询 + 最近服务器时钟偏移（诊断） */
export interface Drive115GateCloudClient extends Drive115GateCloudPort {
  flushOutbox(): Promise<number>;
  getOutboxSize(): Promise<number>;
  getLastServerSkewMs(): number | null;
}

interface OutboxEntry {
  accountKey: string;
  bucket: Drive115GateBucketId;
  leaseId: string;
  ok: boolean;
  httpStatus?: number;
  code?: string;
  client?: string;
  createdAt: number;
}

type CloudErrorKind = 'unsupported' | 'auth' | 'invalid' | 'network';

const defaultCloudLogger: Drive115GateCloudLogger = (level, message, data) => {
  try {
    if (level === 'error') console.error(message, data ?? '');
    else console.warn(message, data ?? '');
  } catch {
    // 日志失败不影响闸门
  }
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function finitePositive(value: unknown): number {
  const n = finiteNonNegative(value);
  return n !== null && n > 0 ? n : 0;
}

function nonEmptyString(value: unknown, maxLength = 128): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

/** C4 只接受 [A-Za-z0-9-_.:] 的 client 标识（≤64）；其它字符替换为 - 防止 400 */
function sanitizeClientLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().replace(/[^A-Za-z0-9\-_.:]/g, '-').slice(0, 64);
  return cleaned || undefined;
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** 原因码只允许字母数字与 ._: -，避免 C4 严格校验拒绝 */
function sanitizeReasonCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 128);
  return cleaned || undefined;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? '') || '未知错误';
}

/** 按 HTTP 状态分类 Cloud 失败（不使用 message 文本判断） */
function classifyCloudError(error: unknown): CloudErrorKind {
  if (error instanceof SyncHttpError) {
    if (error.status === 404 || error.status === 405 || error.status === 501) return 'unsupported';
    if (error.status === 401 || error.status === 403) return 'auth';
    if (error.status === 429) return 'network';
    if (error.status >= 400 && error.status < 500) return 'invalid';
    return 'network';
  }
  // 超时/AbortError/fetch TypeError/响应解析失败都按网络不可达处理
  return 'network';
}

const GATE_SNAPSHOT_FIELDS = [
  'cooldownUntil',
  'cooldownStreak',
  'cooldownReason',
  'probeInFlightUntil',
  'buckets',
  'updatedAt',
  'now',
  'accountKey',
  'cooldownRemainingMs',
] as const;

function hasGateSnapshotField(payload: Record<string, unknown>): boolean {
  for (const field of GATE_SNAPSHOT_FIELDS) {
    if (field in payload) return true;
  }
  return false;
}

/** 兼容直接返回与 data/result/decision 包裹的 reserve 响应 */
function resolveReservePayload(raw: unknown): Record<string, unknown> | null {
  const root = asRecord(raw);
  if (!root) return null;
  if (typeof root.allowed === 'boolean') return root;
  for (const key of ['data', 'result', 'decision']) {
    const nested = asRecord(root[key]);
    if (nested && typeof nested.allowed === 'boolean') return nested;
  }
  return root;
}

/** 兼容直接返回与 data/status/state/gate/result 包裹的状态响应 */
function resolveGatePayload(raw: unknown): Record<string, unknown> | null {
  const root = asRecord(raw);
  if (!root) return null;
  if (hasGateSnapshotField(root)) return root;
  for (const key of ['data', 'status', 'state', 'gate', 'result']) {
    const nested = asRecord(root[key]);
    if (nested && hasGateSnapshotField(nested)) return nested;
  }
  return root;
}

function buildReportRequest(input: Drive115GateCloudReportInput): Drive115GateReportRequest {
  const body: Drive115GateReportRequest = {
    accountKey: input.accountKey,
    bucket: input.bucket,
    leaseId: input.leaseId,
    ok: input.ok,
  };
  if (typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)) {
    body.httpStatus = input.httpStatus;
  }
  // Cloud 的 FinishRequest.Code 为 string：数字码必须转成字符串（如 "770004"）再发
  const code = normalizeDrive115Code(input.code);
  if (code) body.code = code;
  return body;
}

function parseOutbox(raw: unknown): OutboxEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: OutboxEntry[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const accountKey = nonEmptyString(record.accountKey);
    if (!accountKey || !isValidDrive115AccountKey(accountKey)) continue;
    if (!isDrive115GateBucketId(record.bucket)) continue;
    const leaseId = nonEmptyString(record.leaseId);
    if (!leaseId) continue;
    if (typeof record.ok !== 'boolean') continue;
    const createdAt = finiteNonNegative(record.createdAt);
    if (createdAt === null) continue;
    const entry: OutboxEntry = {
      accountKey,
      bucket: record.bucket,
      leaseId,
      ok: record.ok,
      createdAt,
    };
    const httpStatus = finiteNonNegative(record.httpStatus);
    if (httpStatus !== null) entry.httpStatus = httpStatus;
    const code = nonEmptyString(record.code, 32);
    if (code) entry.code = code;
    const client = nonEmptyString(record.client, 64);
    if (client) entry.client = client;
    entries.push(entry);
  }
  return entries;
}

function createDefaultOutboxStorage(): Drive115GateCloudOutboxStorage {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const local = chrome.storage.local;
    return {
      read(): Promise<unknown> {
        return new Promise((resolve) => {
          try {
            local.get([DRIVE115_GATE_CLOUD_OUTBOX_STORAGE_KEY], (items) => {
              const lastError = chrome.runtime?.lastError;
              if (lastError) {
                resolve(null);
                return;
              }
              resolve((items ?? {})[DRIVE115_GATE_CLOUD_OUTBOX_STORAGE_KEY] ?? null);
            });
          } catch {
            resolve(null);
          }
        });
      },
      write(value: unknown): Promise<void> {
        return new Promise((resolve) => {
          try {
            local.set({ [DRIVE115_GATE_CLOUD_OUTBOX_STORAGE_KEY]: value }, () => resolve());
          } catch {
            resolve();
          }
        });
      },
    };
  }
  let memory: unknown = null;
  return {
    async read(): Promise<unknown> {
      return memory;
    },
    async write(value: unknown): Promise<void> {
      memory = value;
    },
  };
}

/**
 * 短超时请求：即使 transport 忽略 AbortSignal，Promise.race 也保证在 timeoutMs 后返回失败。
 */
async function requestWithTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // 取消失败不影响超时返回
      }
      reject(new Error('Cloud 闸门请求超时'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function createDrive115GateCloudClient(
  options: Drive115GateCloudClientOptions,
): Drive115GateCloudClient {
  const api = options.api;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : DRIVE115_GATE_CLOUD_TIMEOUT_MS;
  const clientLabel = sanitizeClientLabel(options.clientLabel);
  const outboxStorage = options.outboxStorage ?? createDefaultOutboxStorage();
  const log = options.log ?? defaultCloudLogger;

  let serverSkewMs: number | null = null;
  let serverSkewAt = 0;
  let unsupportedUntil = 0;
  let authFailureUntil = 0;
  let transientFailureUntil = 0;
  let invalidResponseUntil = 0;
  const lastLoggedAt = new Map<string, number>();

  function logOnce(key: string, message: string, data?: Record<string, unknown>): void {
    const current = now();
    const last = lastLoggedAt.get(key) ?? 0;
    if (current - last < 30 * 1000) return;
    lastLoggedAt.set(key, current);
    log('warn', message, data);
  }

  function currentSkew(localNow: number): number {
    if (serverSkewMs === null) return 0;
    if (Math.abs(localNow - serverSkewAt) > SERVER_SKEW_TTL_MS) return 0;
    return serverSkewMs;
  }

  /** 记录服务器时钟偏移（serverNow - localNow）；无 now 时沿用最近一次偏移 */
  function rememberServerNow(serverNow: unknown, localNow: number): number {
    const value = finitePositive(serverNow);
    if (value > 0) {
      serverSkewMs = Math.round(value - localNow);
      serverSkewAt = localNow;
      return serverSkewMs;
    }
    return currentSkew(localNow);
  }

  function toLocalTime(serverTimestamp: number, skew: number): number {
    if (serverTimestamp <= 0) return 0;
    return Math.max(0, Math.round(serverTimestamp - skew));
  }

  function toServerTime(localTimestamp: number, skew: number): number {
    if (localTimestamp <= 0) return 0;
    return Math.max(0, Math.round(localTimestamp + skew));
  }

  function blockedReason(localNow: number): CloudErrorKind | 'invalid-state' | null {
    if (unsupportedUntil > localNow) return 'unsupported';
    if (authFailureUntil > localNow) return 'auth';
    if (transientFailureUntil > localNow) return 'network';
    if (invalidResponseUntil > localNow) return 'invalid';
    return null;
  }

  function clearTransient(): void {
    authFailureUntil = 0;
    transientFailureUntil = 0;
    invalidResponseUntil = 0;
  }

  function recordFailure(error: unknown, localNow: number): CloudErrorKind {
    const kind = classifyCloudError(error);
    if (kind === 'unsupported') {
      unsupportedUntil = Math.max(unsupportedUntil, localNow + DRIVE115_GATE_CLOUD_UNSUPPORTED_CACHE_MS);
    } else if (kind === 'auth') {
      authFailureUntil = Math.max(authFailureUntil, localNow + DRIVE115_GATE_CLOUD_AUTH_CACHE_MS);
    } else if (kind === 'invalid') {
      invalidResponseUntil = Math.max(invalidResponseUntil, localNow + DRIVE115_GATE_CLOUD_INVALID_CACHE_MS);
    } else {
      transientFailureUntil = Math.max(transientFailureUntil, localNow + DRIVE115_GATE_CLOUD_TRANSIENT_CACHE_MS);
    }
    const status = error instanceof SyncHttpError ? error.status : 0;
    logOnce(`fail:${kind}`, '[115Gate] Cloud 闸门请求失败，回退本地闸门', {
      kind,
      status,
      error: errorText(error),
    });
    return kind;
  }

  function normalizeReserveDecision(
    raw: unknown,
    localNow: number,
  ): Drive115GateCloudReserveDecision | null {
    const payload = resolveReservePayload(raw);
    if (!payload || typeof payload.allowed !== 'boolean') return null;
    const skew = rememberServerNow(payload.now, localNow);
    const decision: Drive115GateCloudReserveDecision = { allowed: payload.allowed, now: localNow };
    const reason = nonEmptyString(payload.reason, 64);
    if (reason) decision.reason = reason;
    const leaseId = nonEmptyString(payload.leaseId, 128);
    if (leaseId) decision.leaseId = leaseId;
    const retryAt = toLocalTime(finitePositive(payload.retryAt), skew);
    if (retryAt > 0) decision.retryAt = retryAt;
    const nextAllowedAt = toLocalTime(finitePositive(payload.nextAllowedAt), skew);
    if (nextAllowedAt > 0) decision.nextAllowedAt = nextAllowedAt;
    const cooldownUntil = toLocalTime(finitePositive(payload.cooldownUntil), skew);
    if (cooldownUntil > 0) decision.cooldownUntil = cooldownUntil;
    const streak = finiteNonNegative(payload.cooldownStreak);
    if (streak !== null && streak > 0) decision.cooldownStreak = Math.floor(streak);
    const cooldownReason = nonEmptyString(payload.cooldownReason, 64);
    if (cooldownReason) decision.cooldownReason = cooldownReason;
    return decision;
  }

  function normalizeStatusSnapshot(
    raw: unknown,
    localNow: number,
  ): Drive115GateCloudStatusSnapshot | null {
    const payload = resolveGatePayload(raw);
    if (!payload || !hasGateSnapshotField(payload)) return null;
    const skew = rememberServerNow(payload.now, localNow);
    const converted: Record<string, unknown> = {};

    if ('cooldownUntil' in payload || 'cooldownRemainingMs' in payload) {
      const remaining = finiteNonNegative(payload.cooldownRemainingMs);
      if (remaining !== null && remaining > 0) {
        converted.cooldownUntil = localNow + Math.floor(remaining);
      } else {
        converted.cooldownUntil = toLocalTime(finitePositive(payload.cooldownUntil), skew);
      }
    }
    const streak = finiteNonNegative(payload.cooldownStreak);
    if (streak !== null) converted.cooldownStreak = Math.floor(streak);
    if (typeof payload.cooldownReason === 'string') {
      converted.cooldownReason = payload.cooldownReason.slice(0, 128);
    }
    if ('probeInFlightUntil' in payload) {
      converted.probeInFlightUntil = toLocalTime(finitePositive(payload.probeInFlightUntil), skew);
    }
    if ('updatedAt' in payload) {
      converted.updatedAt = toLocalTime(finitePositive(payload.updatedAt), skew);
    }

    const bucketsRaw = asRecord(payload.buckets);
    if (bucketsRaw) {
      const buckets: Record<string, unknown> = {};
      for (const [bucketId, bucketValue] of Object.entries(bucketsRaw)) {
        if (!isDrive115GateBucketId(bucketId)) continue;
        const bucket = asRecord(bucketValue);
        if (!bucket) continue;
        const out: Record<string, unknown> = {};
        out.nextAllowedAt = toLocalTime(finitePositive(bucket.nextAllowedAt), skew);
        out.retryAt = toLocalTime(finitePositive(bucket.retryAt), skew);
        const dayUsed = finiteNonNegative(bucket.dayUsed);
        if (dayUsed !== null) out.dayUsed = Math.floor(dayUsed);
        const dayBudget = finiteNonNegative(bucket.dayBudget);
        if (dayBudget !== null) out.dayBudget = Math.floor(dayBudget);
        const minIntervalMs = finiteNonNegative(bucket.minIntervalMs);
        if (minIntervalMs !== null) out.minIntervalMs = minIntervalMs;
        const failures = finiteNonNegative(bucket.failures);
        if (failures !== null) out.failures = Math.floor(failures);
        const updatedAt = finitePositive(bucket.updatedAt);
        if (updatedAt > 0) out.updatedAt = toLocalTime(updatedAt, skew);
        if (typeof bucket.day === 'string') out.day = bucket.day;
        const lastCode = nonEmptyString(bucket.lastCode, 32);
        if (lastCode) out.lastCode = lastCode;
        buckets[bucketId] = out;
      }
      converted.buckets = buckets;
    }

    const sanitized = sanitizeDrive115GateMergeSnapshot(converted);
    if (!sanitized) return null;
    return { ...sanitized, now: localNow };
  }

  /** 本地时钟域的摘要 → 服务器时钟域（用最近一次响应 now 得到的偏移） */
  function toServerMergeState(
    snapshot: Drive115GateMergeSnapshot,
    skew: number,
    localNow: number,
  ): Drive115GateMergeState {
    // C4 校验范围：冷却/退避/间隔只接受 [now, now+24h]，超范围会被钳位；这里先按本地时钟域收紧
    const maxTimestamp = localNow + 24 * 60 * 60 * 1000;
    const serverNow = localNow + skew;
    const serverToday = new Date(serverNow).toISOString().slice(0, 10);
    const state: Drive115GateMergeState = {};
    if (typeof snapshot.cooldownUntil === 'number' && snapshot.cooldownUntil > 0) {
      state.cooldownUntil = toServerTime(Math.min(snapshot.cooldownUntil, maxTimestamp), skew);
    }
    if (typeof snapshot.cooldownStreak === 'number' && snapshot.cooldownStreak > 0) {
      state.cooldownStreak = clampInteger(snapshot.cooldownStreak, 1, 32);
    }
    const reason = sanitizeReasonCode(snapshot.cooldownReason);
    if (reason) {
      state.cooldownReason = reason;
    }
    if (typeof snapshot.updatedAt === 'number' && snapshot.updatedAt > 0) {
      // 不超过服务器当前时间，避免本地时钟偏快时把 updatedAt 推到未来
      state.updatedAt = toServerTime(Math.min(snapshot.updatedAt, localNow), skew);
    }
    if (snapshot.buckets) {
      const buckets: Record<string, Drive115GateMergeBucketState> = {};
      for (const [bucketId, bucket] of Object.entries(snapshot.buckets)) {
        if (!isDrive115GateBucketId(bucketId) || !bucket) continue;
        const out: Drive115GateMergeBucketState = {};
        if (typeof bucket.nextAllowedAt === 'number' && bucket.nextAllowedAt > 0) {
          out.nextAllowedAt = toServerTime(Math.min(bucket.nextAllowedAt, maxTimestamp), skew);
        }
        if (typeof bucket.retryAt === 'number' && bucket.retryAt > 0) {
          out.retryAt = toServerTime(Math.min(bucket.retryAt, maxTimestamp), skew);
        }
        // C4 只接受 <= 当前 UTC 日的 day；本地时钟偏快跨日时省略 day/dayUsed，冷却与退避仍照常合并
        const dayAllowed = typeof bucket.day === 'string'
          && /^\d{4}-\d{2}-\d{2}$/.test(bucket.day)
          && bucket.day <= serverToday;
        if (dayAllowed && typeof bucket.day === 'string') out.day = bucket.day;
        if (dayAllowed && typeof bucket.dayUsed === 'number' && bucket.dayUsed > 0) {
          out.dayUsed = clampInteger(bucket.dayUsed, 1, 10000);
        }
        if (typeof bucket.dayBudget === 'number' && bucket.dayBudget > 0) {
          out.dayBudget = clampInteger(bucket.dayBudget, 1, 10000);
        }
        if (typeof bucket.minIntervalMs === 'number' && bucket.minIntervalMs > 0) {
          out.minIntervalMs = clampInteger(bucket.minIntervalMs, 1000, 3_600_000);
        }
        if (typeof bucket.failures === 'number' && bucket.failures > 0) {
          out.failures = clampInteger(bucket.failures, 1, 32);
        }
        const lastCode = sanitizeReasonCode(bucket.lastCode);
        if (lastCode) out.lastCode = lastCode.slice(0, 32);
        if (typeof bucket.updatedAt === 'number' && bucket.updatedAt > 0) {
          out.updatedAt = toServerTime(Math.min(bucket.updatedAt, localNow), skew);
        }
        buckets[bucketId] = out;
      }
      state.buckets = buckets;
    }
    return state;
  }

  async function loadOutbox(): Promise<OutboxEntry[]> {
    try {
      return parseOutbox(await outboxStorage.read());
    } catch {
      return [];
    }
  }

  async function saveOutbox(entries: OutboxEntry[]): Promise<void> {
    try {
      await outboxStorage.write(entries);
    } catch {
      // outbox 写入失败不影响当前请求的本地状态
    }
  }

  async function enqueueOutbox(input: Drive115GateCloudReportInput, localNow: number): Promise<void> {
    if (!isCloudSyncableDrive115AccountKey(input.accountKey)) return;
    if (!isDrive115GateBucketId(input.bucket)) return;
    const entries = await loadOutbox();
    const entry: OutboxEntry = {
      accountKey: input.accountKey,
      bucket: input.bucket,
      leaseId: input.leaseId,
      ok: input.ok,
      createdAt: localNow,
    };
    if (typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)) {
      entry.httpStatus = input.httpStatus;
    }
    const code = normalizeDrive115Code(input.code);
    if (code) entry.code = code;
    const client = sanitizeClientLabel(input.client);
    if (client) entry.client = client;

    const next = entries
      .filter((item) => localNow - item.createdAt <= OUTBOX_TTL_MS)
      .filter((item) => !(
        item.accountKey === entry.accountKey
        && item.bucket === entry.bucket
        && item.leaseId === entry.leaseId
      ));
    next.push(entry);
    while (next.length > OUTBOX_MAX_ENTRIES) next.shift();
    await saveOutbox(next);
  }

  async function request<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return requestWithTimeout(timeoutMs, call);
  }

  const client: Drive115GateCloudClient = {
    async reserve(input: Drive115GateCloudReserveInput): Promise<Drive115GateCloudReserveDecision | null> {
      if (!api) return null;
      if (!isCloudSyncableDrive115AccountKey(input.accountKey)) return null;
      if (!isDrive115GateBucketId(input.bucket)) return null;
      const localNow = now();
      if (blockedReason(localNow)) return null;
      try {
        const body: Drive115GateReserveRequest = {
          accountKey: input.accountKey,
          bucket: input.bucket,
        };
        const label = sanitizeClientLabel(input.client) ?? clientLabel;
        if (label) body.client = label;
        const raw = await request((signal) => api.drive115GateReserve(body, { signal }));
        const decision = normalizeReserveDecision(raw, localNow);
        if (!decision) {
          invalidResponseUntil = Math.max(invalidResponseUntil, localNow + DRIVE115_GATE_CLOUD_INVALID_CACHE_MS);
          logOnce('invalid:reserve', '[115Gate] Cloud 闸门 reserve 响应无效，回退本地闸门', {
            bucket: input.bucket,
          });
          return null;
        }
        clearTransient();
        return decision;
      } catch (error) {
        recordFailure(error, localNow);
        return null;
      }
    },

    async report(input: Drive115GateCloudReportInput): Promise<void> {
      if (!api) throw new Error('Cloud 未连接，无法上报 115 请求结果');
      if (!isCloudSyncableDrive115AccountKey(input.accountKey)) {
        throw new Error('无效的 115 账号标识');
      }
      if (!isDrive115GateBucketId(input.bucket)) throw new Error('无效的 115 接口桶');
      if (!nonEmptyString(input.leaseId, 128)) throw new Error('缺少请求许可标识');
      const localNow = now();
      const blocked = blockedReason(localNow);
      if (blocked) {
        // 旧版 Cloud（无闸门路由）与参数类失败不进 outbox；会话/网络类失败留待补报
        if (blocked === 'auth' || blocked === 'network') await enqueueOutbox(input, localNow);
        throw new Error(`Cloud 闸门暂不可用（${blocked}）`);
      }
      try {
        const raw = await request((signal) => api.drive115GateReport(buildReportRequest(input), { signal }));
        const payload = asRecord(raw);
        if (payload) rememberServerNow(payload.now, localNow);
        clearTransient();
      } catch (error) {
        // report 的 4xx 租约/参数类错误（400/404/409/410/413/422）只表示本次上报失败：
        // 不把整个 Cloud 闸门标记为不可用，也不入 outbox；401/403/405/429/5xx 走缓存与待补报。
        if (error instanceof SyncHttpError) {
          const statusCode = error.status;
          if (
            statusCode === 400
            || statusCode === 404
            || statusCode === 409
            || statusCode === 410
            || statusCode === 413
            || statusCode === 422
          ) {
            logOnce('fail:report-lease', '[115Gate] Cloud 闸门上报被拒（租约/参数问题），按本地状态继续', {
              bucket: input.bucket,
              leaseId: input.leaseId,
              status: statusCode,
            });
            throw error;
          }
        }
        const kind = recordFailure(error, localNow);
        if (kind === 'auth' || kind === 'network') await enqueueOutbox(input, localNow);
        throw error instanceof Error ? error : new Error(errorText(error));
      }
    },

    async status(input: { accountKey: string }): Promise<Drive115GateCloudStatusSnapshot | null> {
      if (!api) return null;
      if (!isCloudSyncableDrive115AccountKey(input.accountKey)) return null;
      const localNow = now();
      if (blockedReason(localNow)) return null;
      try {
        const raw = await request((signal) => api.drive115GateStatus(input.accountKey, { signal }));
        const snapshot = normalizeStatusSnapshot(raw, localNow);
        if (!snapshot) {
          invalidResponseUntil = Math.max(invalidResponseUntil, localNow + DRIVE115_GATE_CLOUD_INVALID_CACHE_MS);
          logOnce('invalid:status', '[115Gate] Cloud 闸门状态响应无效，使用本地状态', {
            accountKey: input.accountKey,
          });
          return null;
        }
        clearTransient();
        return snapshot;
      } catch (error) {
        recordFailure(error, localNow);
        return null;
      }
    },

    async merge(input: {
      accountKey: string;
      state: Drive115GateMergeSnapshot;
    }): Promise<Drive115GateCloudStatusSnapshot | null> {
      if (!api) return null;
      if (!isCloudSyncableDrive115AccountKey(input.accountKey)) return null;
      const sanitized = sanitizeDrive115GateMergeSnapshot(input.state);
      if (!sanitized) return null;
      const localNow = now();
      if (blockedReason(localNow)) return null;
      const skew = currentSkew(localNow);
      const body: Drive115GateMergeRequest = {
        accountKey: input.accountKey,
        state: toServerMergeState(sanitized, skew, localNow),
      };
      try {
        const raw = await request((signal) => api.drive115GateMerge(body, { signal }));
        clearTransient();
        return normalizeStatusSnapshot(raw, localNow);
      } catch (error) {
        recordFailure(error, localNow);
        return null;
      }
    },

    async flushOutbox(): Promise<number> {
      if (!api) return 0;
      const localNow = now();
      if (blockedReason(localNow)) return 0;
      const entries = (await loadOutbox()).filter((entry) => localNow - entry.createdAt <= OUTBOX_TTL_MS);
      if (!entries.length) {
        await saveOutbox([]);
        return 0;
      }
      const remaining: OutboxEntry[] = [];
      let sent = 0;
      let stop = false;
      for (const entry of entries) {
        if (stop) {
          remaining.push(entry);
          continue;
        }
        const body: Drive115GateReportRequest = {
          accountKey: entry.accountKey,
          bucket: entry.bucket,
          leaseId: entry.leaseId,
          ok: entry.ok,
          ...(entry.httpStatus !== undefined ? { httpStatus: entry.httpStatus } : {}),
          ...(entry.code ? { code: entry.code } : {}),
        };
        try {
          await request((signal) => api.drive115GateReport(body, { signal }));
          sent += 1;
        } catch (error) {
          const kind = classifyCloudError(error);
          if (error instanceof SyncHttpError) {
            const statusCode = error.status;
            if (
              statusCode === 400
              || statusCode === 404
              || statusCode === 409
              || statusCode === 410
              || statusCode === 413
              || statusCode === 422
            ) {
              // 租约过期/参数无效：该事件不再重试
              continue;
            }
          }
          if (kind === 'invalid') {
            continue;
          }
          recordFailure(error, localNow);
          remaining.push(entry);
          stop = true;
        }
      }
      await saveOutbox(remaining);
      if (sent > 0) {
        logOnce('outbox:sent', '[115Gate] Cloud 闸门待补报事件已补报', {
          sent,
          remaining: remaining.length,
        });
      }
      return sent;
    },

    async getOutboxSize(): Promise<number> {
      const localNow = now();
      const entries = await loadOutbox();
      return entries.filter((entry) => localNow - entry.createdAt <= OUTBOX_TTL_MS).length;
    },

    getLastServerSkewMs(): number | null {
      return serverSkewMs;
    },
  };

  return client;
}
