/**
 * @file gateModel.ts
 * @description 115 账号级请求闸门纯状态机：预留 / 回报 / 状态投影 / 保守合并 / 错误分类 / 账号键解析
 * @module features/drive115/gate
 *
 * 契约：.trellis/spec/shared/drive115-account-gate.md（与 Cloud internal/drive115gate 同一张用例表）
 * 约束：本文件不读写 chrome.storage、不发网络请求、不读真实时钟（now 一律由调用方注入）。
 * 状态写入的串行化与持久化由 backgroundGateService / localGateStore 负责。
 */

/** 接口桶 ID（与 Cloud / 规约保持同名同义） */
export const DRIVE115_GATE_BUCKETS = [
  'media-scan',
  'file-ops',
  'download-playback',
  'upload',
  'account-meta',
  'auth-refresh',
] as const;

export type Drive115GateBucketId = typeof DRIVE115_GATE_BUCKETS[number];

export function isDrive115GateBucketId(value: unknown): value is Drive115GateBucketId {
  return typeof value === 'string' && (DRIVE115_GATE_BUCKETS as readonly string[]).includes(value);
}

/** 770004（达到当前访问上限）的业务码；数字与数字字符串都归一到该字符串 */
export const DRIVE115_GATE_CODE_ACCOUNT_LIMIT = '770004';
/** 40140117（access_token 刷新太频繁）的业务码：只作用 auth-refresh 桶 */
export const DRIVE115_GATE_CODE_AUTH_REFRESH_THROTTLE = '40140117';
/** 冷却原因码（写入 state.cooldownReason） */
export const DRIVE115_GATE_COOLDOWN_REASON_ACCOUNT_LIMIT = '770004';

/** 账号冷却默认参数：60 分钟起，连续命中 ×2，上限 24 小时 */
export const DRIVE115_GATE_COOLDOWN_BASE_MS = 60 * 60 * 1000;
export const DRIVE115_GATE_COOLDOWN_MULTIPLIER = 2;
export const DRIVE115_GATE_COOLDOWN_MAX_MS = 24 * 60 * 60 * 1000;

/** 半开探测租约 TTL：2 分钟（客户端崩溃未回报时到期后可再放行一个探测） */
export const DRIVE115_GATE_PROBE_LEASE_TTL_MS = 2 * 60 * 1000;
/** 普通许可租约 TTL：30 分钟；超时未回报的许可按过期拒绝，不再改状态 */
export const DRIVE115_GATE_PERMIT_LEASE_TTL_MS = 30 * 60 * 1000;
/** 已结束许可的保留时长：保证同一 leaseId 重复回报幂等，过期后记录淘汰 */
export const DRIVE115_GATE_LEASE_RETENTION_MS = 10 * 60 * 1000;
/** 单账号最多保留的许可记录数（防止 storage 无限增长） */
export const DRIVE115_GATE_MAX_LEASES_PER_ACCOUNT = 64;

/** 桶级限流（429）退避基数与上限 */
export const DRIVE115_GATE_RATE_LIMIT_BACKOFF_BASE_MS = 60 * 1000;
/** 普通失败（5xx/网络/其他业务错误）桶级退避基数与上限 */
export const DRIVE115_GATE_FAILURE_BACKOFF_BASE_MS = 30 * 1000;
export const DRIVE115_GATE_BUCKET_BACKOFF_MAX_MS = 30 * 60 * 1000;

/** auth-refresh 最小间隔（规约要求 60 秒内不重复刷新） */
export const DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS = 60 * 1000;
/** auth-refresh 不占数据请求日预算：用超大哨兵值保持 BucketState.dayBudget 字段形状可 JSON 序列化 */
export const DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET = Number.MAX_SAFE_INTEGER;

/** 预算与间隔的钳位边界（防止非法/越界配置变成无限放行） */
export const DRIVE115_GATE_MIN_DAY_BUDGET = 1;
export const DRIVE115_GATE_MAX_DAY_BUDGET = 100000;
export const DRIVE115_GATE_MAX_MIN_INTERVAL_MS = 60 * 60 * 1000;

export interface Drive115GateBucketConfig {
  minIntervalMs: number;
  dayBudget: number;
}

export interface Drive115GateConfig {
  cooldownBaseMs: number;
  cooldownMultiplier: number;
  cooldownMaxMs: number;
  probeLeaseTtlMs: number;
  permitLeaseTtlMs: number;
  leaseRetentionMs: number;
  maxLeasesPerAccount: number;
  rateLimitBackoffBaseMs: number;
  failureBackoffBaseMs: number;
  bucketBackoffMaxMs: number;
  buckets: Record<Drive115GateBucketId, Drive115GateBucketConfig>;
}

/**
 * 各桶默认配置（本地单体运行的初始值，后续确认后可调常量，但不改状态机语义）。
 * - media-scan：扩展 standalone 初始 5000ms / 2000 次/天（规约第 3.3 节，不得低于安全评估值）
 * - auth-refresh：60s + 不占数据日预算
 * - 其它交互桶为本地初始值（不得比现有单次调用更激进）；用户配置经 resolveDrive115GateConfig 钳位
 */
export const DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS: Readonly<Record<Drive115GateBucketId, Drive115GateBucketConfig>> = {
  'media-scan': { minIntervalMs: 5000, dayBudget: 2000 },
  'file-ops': { minIntervalMs: 500, dayBudget: 2000 },
  'download-playback': { minIntervalMs: 500, dayBudget: 2000 },
  upload: { minIntervalMs: 1000, dayBudget: 500 },
  'account-meta': { minIntervalMs: 3000, dayBudget: 300 },
  'auth-refresh': { minIntervalMs: DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS, dayBudget: DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET },
};

/** 桶最小间隔下界（用户配置只能收紧到该下界以上，不能把桶间隔调到 0 无限放行） */
export const DRIVE115_GATE_BUCKET_MIN_INTERVAL_FLOOR_MS: Readonly<Record<Drive115GateBucketId, number>> = {
  'media-scan': 5000,
  'file-ops': 250,
  'download-playback': 250,
  upload: 250,
  'account-meta': 1000,
  'auth-refresh': DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS,
};

export interface Drive115GateConfigInput {
  cooldownBaseMs?: number;
  cooldownMultiplier?: number;
  cooldownMaxMs?: number;
  probeLeaseTtlMs?: number;
  permitLeaseTtlMs?: number;
  leaseRetentionMs?: number;
  maxLeasesPerAccount?: number;
  rateLimitBackoffBaseMs?: number;
  failureBackoffBaseMs?: number;
  bucketBackoffMaxMs?: number;
  buckets?: Partial<Record<Drive115GateBucketId, Partial<Drive115GateBucketConfig>>>;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.floor(Math.min(max, Math.max(min, value)));
}

/**
 * 合并默认值并钳位非法配置；任何越界值都不会产生无限放行。
 * 返回的配置不写回状态，而是在每次 reserve/report/merge 时即时生效。
 */
export function resolveDrive115GateConfig(input?: Drive115GateConfigInput | null): Drive115GateConfig {
  const src: Drive115GateConfigInput = isPlainObject(input) ? input : {};
  const cooldownBaseMs = clampFinite(src.cooldownBaseMs, DRIVE115_GATE_COOLDOWN_BASE_MS, DRIVE115_GATE_COOLDOWN_MAX_MS, DRIVE115_GATE_COOLDOWN_BASE_MS);
  const cooldownMaxMs = clampFinite(src.cooldownMaxMs, cooldownBaseMs, DRIVE115_GATE_COOLDOWN_MAX_MS, DRIVE115_GATE_COOLDOWN_MAX_MS);
  const cooldownMultiplier = clampFinite(src.cooldownMultiplier, 2, 8, DRIVE115_GATE_COOLDOWN_MULTIPLIER);
  const probeLeaseTtlMs = clampFinite(src.probeLeaseTtlMs, 5000, 30 * 60 * 1000, DRIVE115_GATE_PROBE_LEASE_TTL_MS);
  const permitLeaseTtlMs = clampFinite(src.permitLeaseTtlMs, 10000, 2 * 60 * 60 * 1000, DRIVE115_GATE_PERMIT_LEASE_TTL_MS);
  const leaseRetentionMs = clampFinite(src.leaseRetentionMs, 10000, 60 * 60 * 1000, DRIVE115_GATE_LEASE_RETENTION_MS);
  const maxLeasesPerAccount = clampInteger(src.maxLeasesPerAccount, 8, 512, DRIVE115_GATE_MAX_LEASES_PER_ACCOUNT);
  const rateLimitBackoffBaseMs = clampFinite(src.rateLimitBackoffBaseMs, 1000, 60 * 60 * 1000, DRIVE115_GATE_RATE_LIMIT_BACKOFF_BASE_MS);
  const failureBackoffBaseMs = clampFinite(src.failureBackoffBaseMs, 1000, 60 * 60 * 1000, DRIVE115_GATE_FAILURE_BACKOFF_BASE_MS);
  const bucketBackoffMaxMs = clampFinite(src.bucketBackoffMaxMs, 60 * 1000, DRIVE115_GATE_COOLDOWN_MAX_MS, DRIVE115_GATE_BUCKET_BACKOFF_MAX_MS);

  const buckets = {} as Record<Drive115GateBucketId, Drive115GateBucketConfig>;
  for (const bucket of DRIVE115_GATE_BUCKETS) {
    const defaults = DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS[bucket];
    const raw = src.buckets?.[bucket];
    const minIntervalMs = clampFinite(
      raw?.minIntervalMs,
      DRIVE115_GATE_BUCKET_MIN_INTERVAL_FLOOR_MS[bucket],
      DRIVE115_GATE_MAX_MIN_INTERVAL_MS,
      defaults.minIntervalMs,
    );
    const dayBudget = bucket === 'auth-refresh'
      ? DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET
      : clampInteger(raw?.dayBudget, DRIVE115_GATE_MIN_DAY_BUDGET, DRIVE115_GATE_MAX_DAY_BUDGET, defaults.dayBudget);
    buckets[bucket] = { minIntervalMs, dayBudget };
  }

  return {
    cooldownBaseMs,
    cooldownMultiplier,
    cooldownMaxMs,
    probeLeaseTtlMs,
    permitLeaseTtlMs,
    leaseRetentionMs,
    maxLeasesPerAccount,
    rateLimitBackoffBaseMs,
    failureBackoffBaseMs,
    bucketBackoffMaxMs,
    buckets,
  };
}

// ---------------------------------------------------------------------------
// 账号键：accountKey = "<appId>:<uid>"
// ---------------------------------------------------------------------------

/** 内置 OpenList 扫码 APP ID（两端同构的兜底值） */
export const DRIVE115_OPENLIST_SCAN_APP_ID = '100197303';
/** 未指定 appId 时的默认值（design 2.1：openlist_scan 与兜底同为该值） */
export const DRIVE115_DEFAULT_APP_ID = DRIVE115_OPENLIST_SCAN_APP_ID;
/** 取不到 uid 时的本地占位 uid（仅本地保护，不参与 Cloud 同步） */
export const DRIVE115_UNKNOWN_UID = 'unknown';

export interface Drive115AccountKeyInfo {
  accountKey: string;
  appId: string;
  uid: string;
  /** true = uid 缺失时用的本地占位键，只做本地保护、不参与 Cloud 同步 */
  isPlaceholder: boolean;
}

export interface Drive115AccountSettingsInput {
  v2ClientId?: unknown;
  v2AuthMode?: unknown;
  v2UserInfo?: unknown;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** appId 规则：v2ClientId 去空白非空 → 用它；否则（openlist_scan 与兜底）→ 100197303 */
export function resolveDrive115AppId(drive115?: Drive115AccountSettingsInput | null): string {
  const rawClientId = drive115 && typeof drive115 === 'object' ? drive115.v2ClientId : undefined;
  const clientId = typeof rawClientId === 'string'
    ? rawClientId.trim()
    : typeof rawClientId === 'number' && Number.isFinite(rawClientId)
      ? String(rawClientId)
      : '';
  if (clientId && /^[^\s:]+$/.test(clientId)) return clientId;
  const authMode = drive115 && typeof drive115 === 'object' ? drive115.v2AuthMode : undefined;
  if (authMode === 'openlist_scan') return DRIVE115_OPENLIST_SCAN_APP_ID;
  return DRIVE115_DEFAULT_APP_ID;
}

/** uid 规则：v2UserInfo 的 user_id → uid → id；空串 / 0 视为取不到，返回 '' */
export function resolveDrive115Uid(userInfo?: unknown): string {
  if (!isPlainObject(userInfo)) return '';
  for (const field of ['user_id', 'uid', 'id']) {
    const raw = userInfo[field];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const n = Math.trunc(raw);
      if (n > 0) return String(n);
      continue;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed || trimmed === '0') continue;
      if (/^[^\s:]+$/.test(trimmed)) return trimmed;
    }
  }
  return '';
}

/**
 * 解析扩展设置里的 115 账号键。
 * 取不到 uid 时使用本地占位键 `${appId}:unknown`（仍启用本地闸门，防止无 v2UserInfo 时裸奔）。
 */
export function resolveDrive115AccountKey(drive115?: Drive115AccountSettingsInput | null): Drive115AccountKeyInfo {
  const safe = isPlainObject(drive115) ? (drive115 as Drive115AccountSettingsInput) : undefined;
  const appId = resolveDrive115AppId(safe);
  const uid = resolveDrive115Uid(safe?.v2UserInfo);
  const isPlaceholder = uid === '';
  const resolvedUid = isPlaceholder ? DRIVE115_UNKNOWN_UID : uid;
  return {
    accountKey: `${appId}:${resolvedUid}`,
    appId,
    uid: resolvedUid,
    isPlaceholder,
  };
}

/** 从完整 settings（含 settings.drive115）解析账号键 */
export function resolveDrive115AccountKeyFromSettings(settings?: unknown): Drive115AccountKeyInfo {
  const drive115 = isPlainObject(settings) && isPlainObject(settings.drive115)
    ? (settings.drive115 as Drive115AccountSettingsInput)
    : undefined;
  return resolveDrive115AccountKey(drive115);
}

/**
 * 校验并解析 accountKey。
 * 非法：非字符串、无冒号、多冒号、appId/uid 含空白、uid/appId 为 "0"。
 * 注意：`appId:unknown` 是合法的本地占位键（isPlaceholder=true），不参与 Cloud 同步。
 */
export function parseDrive115AccountKey(key: unknown): Drive115AccountKeyInfo | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  const separator = trimmed.indexOf(':');
  if (separator <= 0 || separator >= trimmed.length - 1) return null;
  const appId = trimmed.slice(0, separator);
  const uid = trimmed.slice(separator + 1);
  if (!/^[^\s:]+$/.test(appId) || !/^[^\s:]+$/.test(uid)) return null;
  if (appId === '0' || uid === '0') return null;
  return {
    accountKey: `${appId}:${uid}`,
    appId,
    uid,
    isPlaceholder: uid === DRIVE115_UNKNOWN_UID,
  };
}

export function isValidDrive115AccountKey(key: unknown): key is string {
  return parseDrive115AccountKey(key) !== null;
}

/** 是否允许参与 Cloud 闸门同步（合法且不是本地占位键） */
export function isCloudSyncableDrive115AccountKey(key: unknown): boolean {
  const parsed = parseDrive115AccountKey(key);
  return parsed !== null && !parsed.isPlaceholder;
}

// ---------------------------------------------------------------------------
// 状态结构
// ---------------------------------------------------------------------------

export interface Drive115GateBucketState {
  /** 下一次允许请求的时间（Unix 毫秒） */
  nextAllowedAt: number;
  /** 当前统计所属 UTC 日（YYYY-MM-DD） */
  day: string;
  dayUsed: number;
  dayBudget: number;
  minIntervalMs: number;
  /** 连续失败计数（429 / 5xx / 业务错误） */
  failures: number;
  /** 桶级退避到期时间 */
  retryAt: number;
  /** 最近一次业务码/HTTP 状态（字符串化） */
  lastCode: string;
  updatedAt: number;
}

export interface Drive115GateLease {
  bucket: string;
  issuedAt: number;
  expiresAt: number;
  /** 是否为冷却到期后的半开探测许可 */
  probe: boolean;
  finished: boolean;
  finishedAt: number;
}

export interface Drive115GateState {
  accountKey: string;
  /** 账号解冻时间，0 表示无冷却 */
  cooldownUntil: number;
  cooldownStreak: number;
  cooldownReason: string;
  /** 半开探测租约到期时间；> now 期间只允许持有该探测许可的调用方发请求 */
  probeInFlightUntil: number;
  buckets: Record<string, Drive115GateBucketState>;
  /** 已发放许可（用于 leaseId 幂等与来源校验），不对外投影 */
  leases: Record<string, Drive115GateLease>;
  updatedAt: number;
}

export function createEmptyGateState(accountKey: string): Drive115GateState {
  return {
    accountKey,
    cooldownUntil: 0,
    cooldownStreak: 0,
    cooldownReason: '',
    probeInFlightUntil: 0,
    buckets: {},
    leases: {},
    updatedAt: 0,
  };
}

function createEmptyBucketState(now: number, config: Drive115GateBucketConfig): Drive115GateBucketState {
  return {
    nextAllowedAt: 0,
    day: utcDayKey(now),
    dayUsed: 0,
    dayBudget: config.dayBudget,
    minIntervalMs: config.minIntervalMs,
    failures: 0,
    retryAt: 0,
    lastCode: '',
    updatedAt: now,
  };
}

function cloneGateState(state: Drive115GateState): Drive115GateState {
  const buckets: Record<string, Drive115GateBucketState> = {};
  for (const [key, bucket] of Object.entries(state.buckets)) {
    buckets[key] = { ...bucket };
  }
  const leases: Record<string, Drive115GateLease> = {};
  for (const [key, lease] of Object.entries(state.leases)) {
    leases[key] = { ...lease };
  }
  return { ...state, buckets, leases };
}

/** UTC 日键（YYYY-MM-DD）；北京时间的 08:00 即 UTC 00:00 跨日边界 */
export function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** 下一个 UTC 00:00（Unix 毫秒） */
export function nextUtcMidnightMs(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

let leaseSequence = 0;

function createGateLeaseId(now: number): string {
  leaseSequence = (leaseSequence + 1) % 0x7fffffff;
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `gl-${now.toString(36)}-${leaseSequence.toString(36)}-${random}`;
}

function pruneGateLeases(
  leases: Record<string, Drive115GateLease>,
  now: number,
  config: Drive115GateConfig,
  reserveSlots: number,
): Record<string, Drive115GateLease> {
  const entries: Array<[string, Drive115GateLease]> = [];
  for (const [id, lease] of Object.entries(leases)) {
    if (!isPlainObject(lease)) continue;
    if (typeof lease.expiresAt !== 'number' || typeof lease.finishedAt !== 'number') continue;
    const keep = lease.finished
      ? lease.finishedAt + config.leaseRetentionMs >= now
      : lease.expiresAt + config.leaseRetentionMs >= now;
    if (keep) entries.push([id, { ...lease }]);
  }
  entries.sort((a, b) => b[1].issuedAt - a[1].issuedAt);
  const limit = Math.max(0, config.maxLeasesPerAccount - reserveSlots);
  const kept: Record<string, Drive115GateLease> = {};
  for (const [id, lease] of entries.slice(0, limit)) kept[id] = lease;
  return kept;
}

// ---------------------------------------------------------------------------
// 预留（reserve）
// ---------------------------------------------------------------------------

export const DRIVE115_GATE_REASONS = {
  ALLOWED: 'allowed',
  COOLDOWN_770004: '770004-cooldown',
  PROBE_IN_FLIGHT: 'probe-in-flight',
  REQUEST_SPACING: 'request-spacing',
  BUCKET_BACKOFF: 'bucket-backoff',
  DAILY_BUDGET: 'daily-budget',
  INVALID_ACCOUNT: 'invalid-account',
  INVALID_BUCKET: 'invalid-bucket',
} as const;

export type Drive115GateReserveReason = typeof DRIVE115_GATE_REASONS[keyof typeof DRIVE115_GATE_REASONS];

export interface Drive115GateReserveResult {
  allowed: boolean;
  reason: Drive115GateReserveReason;
  accountKey: string;
  bucket: string;
  now: number;
  /** 被拒绝时的可重试时间（Unix 毫秒）；放行时为 0 */
  retryAt: number;
  nextAllowedAt: number;
  cooldownUntil: number;
  cooldownStreak: number;
  leaseId?: string;
  /** 本次许可是否为半开探测（只能有一个） */
  probe: boolean;
  /** 计算后的状态；被拒绝时原样返回入参 state（未修改） */
  state: Drive115GateState;
}

/**
 * 原子预留一次请求许可（决策顺序固定，见规约 3.1）：
 * 1) 冷却中 → 拒绝 770004-cooldown；2) 冷却到期半开 → 只放一个探测；
 * 2) 桶退避 / 桶间隔；3) UTC 日切换；4) 日预算；5) 放行（dayUsed++，nextAllowedAt = now + minIntervalMs）。
 * 任何被拒绝的分支都不修改入参 state。
 */
export function reserveDrive115Gate(
  state: Drive115GateState,
  input: { accountKey: string; bucket: string },
  now: number,
  configInput?: Drive115GateConfigInput | null,
): Drive115GateReserveResult {
  const config = resolveDrive115GateConfig(configInput);
  const rejectBase = {
    allowed: false as const,
    accountKey: input.accountKey,
    bucket: input.bucket,
    now,
    retryAt: 0,
    nextAllowedAt: 0,
    cooldownUntil: state.cooldownUntil,
    cooldownStreak: state.cooldownStreak,
    probe: false,
    state,
  };

  if (!isValidDrive115AccountKey(input.accountKey) || state.accountKey !== input.accountKey) {
    return { ...rejectBase, reason: DRIVE115_GATE_REASONS.INVALID_ACCOUNT };
  }
  if (!isDrive115GateBucketId(input.bucket)) {
    return { ...rejectBase, reason: DRIVE115_GATE_REASONS.INVALID_BUCKET };
  }
  const bucketId = input.bucket;
  const existingBucket = state.buckets[bucketId];
  const existingNextAllowedAt = existingBucket && typeof existingBucket.nextAllowedAt === 'number' ? existingBucket.nextAllowedAt : 0;

  // 1) 账号级冷却：未到期直接拒绝（任意桶）
  if (state.cooldownUntil > now) {
    return {
      ...rejectBase,
      reason: DRIVE115_GATE_REASONS.COOLDOWN_770004,
      retryAt: state.cooldownUntil,
      // 冷却优先于桶状态；nextAllowedAt 原样投影，不修改桶
      nextAllowedAt: existingNextAllowedAt,
      cooldownUntil: state.cooldownUntil,
      cooldownStreak: state.cooldownStreak,
    };
  }

  // 冷却已到期但尚未确认恢复 → 半开：只允许一个探测许可
  const halfOpen = state.cooldownUntil > 0;
  if (halfOpen && state.probeInFlightUntil > now) {
    return {
      ...rejectBase,
      reason: DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT,
      retryAt: state.probeInFlightUntil,
      nextAllowedAt: existingNextAllowedAt,
    };
  }

  // 2) 桶退避与最小间隔（被拒绝时 dayUsed 不增加、nextAllowedAt 不变）
  const bucketConfig = config.buckets[bucketId];
  const bucket: Drive115GateBucketState = existingBucket
    ? { ...existingBucket }
    : createEmptyBucketState(now, bucketConfig);
  // 配置即时生效（保留 dayUsed 与其它状态）
  bucket.minIntervalMs = bucketConfig.minIntervalMs;
  bucket.dayBudget = bucketConfig.dayBudget;

  if (bucket.retryAt > now) {
    return {
      ...rejectBase,
      reason: DRIVE115_GATE_REASONS.BUCKET_BACKOFF,
      retryAt: bucket.retryAt,
      nextAllowedAt: bucket.nextAllowedAt,
    };
  }
  if (bucket.nextAllowedAt > now) {
    return {
      ...rejectBase,
      reason: DRIVE115_GATE_REASONS.REQUEST_SPACING,
      retryAt: bucket.nextAllowedAt,
      nextAllowedAt: bucket.nextAllowedAt,
    };
  }

  // 3) 按 UTC 日切换（换日清空 dayUsed）
  const day = utcDayKey(now);
  if (bucket.day !== day) {
    bucket.day = day;
    bucket.dayUsed = 0;
  }

  // 4) 日预算
  if (bucket.dayUsed >= bucket.dayBudget) {
    return {
      ...rejectBase,
      reason: DRIVE115_GATE_REASONS.DAILY_BUDGET,
      retryAt: nextUtcMidnightMs(now),
      nextAllowedAt: bucket.nextAllowedAt,
    };
  }

  // 5) 放行
  bucket.dayUsed += 1;
  bucket.nextAllowedAt = now + bucket.minIntervalMs;
  bucket.updatedAt = now;

  const probe = halfOpen;
  const leaseTtlMs = probe ? config.probeLeaseTtlMs : config.permitLeaseTtlMs;
  const leaseId = createGateLeaseId(now);
  const leases = pruneGateLeases(state.leases, now, config, 1);
  leases[leaseId] = {
    bucket: bucketId,
    issuedAt: now,
    expiresAt: now + leaseTtlMs,
    probe,
    finished: false,
    finishedAt: 0,
  };

  const nextState: Drive115GateState = {
    ...state,
    buckets: { ...state.buckets, [bucketId]: bucket },
    leases,
    probeInFlightUntil: probe ? now + config.probeLeaseTtlMs : state.probeInFlightUntil,
    updatedAt: now,
  };

  return {
    allowed: true,
    reason: DRIVE115_GATE_REASONS.ALLOWED,
    accountKey: input.accountKey,
    bucket: bucketId,
    now,
    retryAt: 0,
    nextAllowedAt: bucket.nextAllowedAt,
    cooldownUntil: nextState.cooldownUntil,
    cooldownStreak: nextState.cooldownStreak,
    leaseId,
    probe,
    state: nextState,
  };
}

// ---------------------------------------------------------------------------
// 响应分类（770004 / 40140117 / 429 / 5xx / 成功）
// ---------------------------------------------------------------------------

export type Drive115GateOutcomeKind =
  | 'success'
  | 'account-limit'
  | 'auth-refresh-throttle'
  | 'rate-limited'
  | 'transient';

export const DRIVE115_GATE_OUTCOME_KINDS: readonly Drive115GateOutcomeKind[] = [
  'success',
  'account-limit',
  'auth-refresh-throttle',
  'rate-limited',
  'transient',
];

export function isDrive115GateOutcomeKind(value: unknown): value is Drive115GateOutcomeKind {
  return typeof value === 'string' && (DRIVE115_GATE_OUTCOME_KINDS as readonly string[]).includes(value);
}

export interface Drive115GateResponseInput {
  /** HTTP 状态码（网络错误 / 超时可不传） */
  httpStatus?: number;
  /** 业务码：数字或数字字符串（可取自 envelope.code / errNo / errno） */
  code?: number | string | null;
  /** envelope.state 原值：布尔 / 数字 / 数字字符串 */
  state?: unknown;
  /** 已解析的 JSON body（非对象/数组视为无效响应） */
  body?: unknown;
  /** 调用方显式给出的成功标识（仅在 envelope 没有失败信号时采信） */
  ok?: boolean;
}

export interface Drive115GateClassification {
  ok: boolean;
  kind: Drive115GateOutcomeKind;
  /** 归一化后的业务码（数字字符串），无业务码时为 '' */
  code: string;
  httpStatus?: number;
}

/** 将数字/数字字符串业务码归一为十进制字符串；无法识别返回 '' */
export function normalizeDrive115Code(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return '';
    return String(Math.trunc(value));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return '';
    return String(Number(trimmed));
  }
  return '';
}

/** 折算 envelope.state 真值：布尔 true、非零数字、'true'/'1'/'2' 为真；null/缺失为 null */
export function resolveDrive115EnvelopeState(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value !== 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return null;
    if (trimmed === 'true') return true;
    if (trimmed === 'false') return false;
    if (/^\d+$/.test(trimmed)) return Number(trimmed) !== 0;
    return null;
  }
  return null;
}

function readBodyCode(body: Record<string, unknown>): unknown {
  for (const field of ['code', 'errNo', 'errno', 'err_no']) {
    const value = body[field];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

/**
 * 统一分类 115 响应：先取业务码再判结构（宽容 state 布尔/数字/字符串、code 数字/字符串）。
 * - code 770004 → account-limit（无论 HTTP 状态，只要业务码可识别）
 * - code 40140117 → auth-refresh-throttle（只作用 auth-refresh 桶）
 * - HTTP 429 / code 429 → rate-limited（桶级退避）
 * - HTTP 5xx / 4xx / 非对象 body / state:false / 其它非零业务码 / 无成功信号 → transient
 * - 成功 → success
 * 注意：endpoint 级校验（缺 data 等）由调用方负责，失败时应传 ok:false 给 report。
 */
export function classifyDrive115Response(input: Drive115GateResponseInput): Drive115GateClassification {
  const httpStatus = typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)
    ? input.httpStatus
    : undefined;
  const body = isPlainObject(input.body) ? input.body : undefined;
  const rawCode = input.code !== undefined && input.code !== null ? input.code : (body ? readBodyCode(body) : undefined);
  const code = normalizeDrive115Code(rawCode);
  const rawState = input.state !== undefined ? input.state : (body && 'state' in body ? body.state : undefined);
  const state = resolveDrive115EnvelopeState(rawState);
  const base: { code: string; httpStatus?: number } = httpStatus === undefined ? { code } : { code, httpStatus };

  if (code === DRIVE115_GATE_CODE_ACCOUNT_LIMIT) {
    return { ...base, ok: false, kind: 'account-limit' };
  }
  if (code === DRIVE115_GATE_CODE_AUTH_REFRESH_THROTTLE) {
    return { ...base, ok: false, kind: 'auth-refresh-throttle' };
  }
  if (httpStatus === 429 || code === '429') {
    return { ...base, code: code || '429', ok: false, kind: 'rate-limited' };
  }
  if (httpStatus !== undefined && httpStatus >= 400) {
    return { ...base, ok: false, kind: 'transient' };
  }
  if (httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)) {
    return { ...base, ok: false, kind: 'transient' };
  }

  // HTTP 2xx 或未知：先判业务码，再判 state / body 结构
  if (code && code !== '0') {
    return { ...base, ok: false, kind: 'transient' };
  }
  if (state === false) {
    return { ...base, ok: false, kind: 'transient' };
  }
  if (input.body !== undefined && body === undefined) {
    // 非 JSON / 超长响应 / 数组等形态：按无效响应处理，不误判 770004
    return { ...base, ok: false, kind: 'transient' };
  }
  if (input.ok === false) {
    return { ...base, ok: false, kind: 'transient' };
  }
  if (body !== undefined || input.ok === true) {
    return { ...base, ok: true, kind: 'success' };
  }
  return { ...base, ok: false, kind: 'transient' };
}

export interface Drive115GateReportOutcomeInput {
  ok: boolean;
  httpStatus?: number;
  code?: number | string | null;
  kind?: Drive115GateOutcomeKind;
}

/** 回报结果分类：优先使用调用方已给出的 kind，否则 ok=true → success，ok=false → 按 code/httpStatus 分类 */
export function resolveDrive115GateReportOutcome(input: Drive115GateReportOutcomeInput): Drive115GateClassification {
  const httpStatus = typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)
    ? input.httpStatus
    : undefined;
  const code = normalizeDrive115Code(input.code);
  const base: { code: string; httpStatus?: number } = httpStatus === undefined ? { code } : { code, httpStatus };
  if (isDrive115GateOutcomeKind(input.kind)) {
    return { ...base, ok: input.kind === 'success', kind: input.kind };
  }
  if (input.ok === true) {
    return { ...base, ok: true, kind: 'success' };
  }
  return classifyDrive115Response({ httpStatus, code: code || undefined, ok: false });
}

// ---------------------------------------------------------------------------
// 回报（finish / report）
// ---------------------------------------------------------------------------

export type Drive115GateFinishReason =
  | 'invalid-account'
  | 'invalid-bucket'
  | 'invalid-lease'
  | 'lease-expired'
  | 'bucket-mismatch';

export interface Drive115GateFinishInput {
  accountKey: string;
  bucket: string;
  leaseId: string;
  ok: boolean;
  httpStatus?: number;
  code?: number | string | null;
  kind?: Drive115GateOutcomeKind;
}

export interface Drive115GateFinishResult {
  /** 回报被接受（幂等重复也视为接受） */
  accepted: boolean;
  /** 是否真的改变了状态（幂等重复为 false） */
  applied: boolean;
  idempotent: boolean;
  reason?: Drive115GateFinishReason;
  outcome: Drive115GateClassification;
  state: Drive115GateState;
  now: number;
}

function computeCooldownDuration(config: Drive115GateConfig, streak: number): number {
  const exponent = Math.max(0, streak - 1);
  const raw = config.cooldownBaseMs * Math.pow(config.cooldownMultiplier, exponent);
  if (!Number.isFinite(raw)) return config.cooldownMaxMs;
  return Math.min(Math.max(raw, config.cooldownBaseMs), config.cooldownMaxMs);
}

function computeBackoffDelay(baseMs: number, failures: number, maxMs: number): number {
  const exponent = Math.max(0, Math.min(failures - 1, 30));
  const raw = baseMs * Math.pow(2, exponent);
  if (!Number.isFinite(raw)) return maxMs;
  return Math.min(Math.max(raw, baseMs), maxMs);
}

/** 取得可写的桶状态（不存在则按配置创建；同步最新配置但保留 dayUsed） */
function writableBucketState(
  state: Drive115GateState,
  bucketId: Drive115GateBucketId,
  now: number,
  config: Drive115GateConfig,
): Drive115GateBucketState {
  const configForBucket = config.buckets[bucketId];
  const existing = state.buckets[bucketId];
  const bucket: Drive115GateBucketState = existing ? { ...existing } : createEmptyBucketState(now, configForBucket);
  bucket.minIntervalMs = configForBucket.minIntervalMs;
  bucket.dayBudget = configForBucket.dayBudget;
  const today = utcDayKey(now);
  if (bucket.day !== today) {
    bucket.day = today;
    bucket.dayUsed = 0;
  }
  state.buckets[bucketId] = bucket;
  return bucket;
}

/**
 * 回报一次请求结果（leaseId 幂等）：
 * - 成功：清该桶 failures/retryAt；若为半开探测且冷却已到期则清账号冷却与 streak
 * - 770004：设置/延长账号冷却（60min 起 ×2，上限 24h），streak++，所有桶共享
 * - 40140117：只收紧 auth-refresh 桶（最小间隔 60s），不设/不清/不延长账号冷却
 * - 429：桶级退避，不设账号冷却
 * - 5xx / 网络 / 其它业务错误：桶级普通失败退避，不清账号冷却
 * 过期/不存在/桶不匹配的 lease 拒绝且不改状态；已结束的 lease 重复回报幂等。
 */
export function finishDrive115Gate(
  state: Drive115GateState,
  input: Drive115GateFinishInput,
  now: number,
  configInput?: Drive115GateConfigInput | null,
): Drive115GateFinishResult {
  const config = resolveDrive115GateConfig(configInput);
  const outcome = resolveDrive115GateReportOutcome({
    ok: input.ok,
    httpStatus: input.httpStatus,
    code: input.code,
    kind: input.kind,
  });
  const reject = (reason: Drive115GateFinishReason): Drive115GateFinishResult => ({
    accepted: false,
    applied: false,
    idempotent: false,
    reason,
    outcome,
    state,
    now,
  });

  if (!isValidDrive115AccountKey(input.accountKey) || state.accountKey !== input.accountKey) {
    return reject('invalid-account');
  }
  if (!isDrive115GateBucketId(input.bucket)) {
    return reject('invalid-bucket');
  }
  const bucketId = input.bucket;
  const lease = typeof input.leaseId === 'string' ? state.leases[input.leaseId] : undefined;
  if (!lease || !isPlainObject(lease)) {
    return reject('invalid-lease');
  }
  if (lease.bucket !== bucketId) {
    return reject('bucket-mismatch');
  }
  if (lease.finished) {
    // 同一 leaseId 重复回报：幂等，不重复累加失败/冷却
    return {
      accepted: true,
      applied: false,
      idempotent: true,
      outcome,
      state,
      now,
    };
  }
  if (now > lease.expiresAt) {
    return reject('lease-expired');
  }

  const next = cloneGateState(state);
  next.leases[input.leaseId] = { ...lease, finished: true, finishedAt: now };
  next.updatedAt = now;

  const bucket = writableBucketState(next, bucketId, now, config);

  if (outcome.ok) {
    // 成功：清桶失败与退避
    bucket.failures = 0;
    bucket.retryAt = 0;
    bucket.lastCode = '';
    bucket.updatedAt = now;
    if (lease.probe) {
      if (next.cooldownUntil > 0 && now >= next.cooldownUntil) {
        next.cooldownUntil = 0;
        next.cooldownStreak = 0;
        next.cooldownReason = '';
        next.probeInFlightUntil = 0;
      }
    }
    return { accepted: true, applied: true, idempotent: false, outcome, state: next, now };
  }

  switch (outcome.kind) {
    case 'account-limit': {
      const streak = next.cooldownStreak + 1;
      const duration = computeCooldownDuration(config, streak);
      const cooldownUntil = now + duration;
      next.cooldownUntil = cooldownUntil;
      next.cooldownStreak = streak;
      next.cooldownReason = DRIVE115_GATE_COOLDOWN_REASON_ACCOUNT_LIMIT;
      next.probeInFlightUntil = 0;
      bucket.failures += 1;
      bucket.lastCode = DRIVE115_GATE_CODE_ACCOUNT_LIMIT;
      bucket.retryAt = Math.max(bucket.retryAt, cooldownUntil);
      bucket.updatedAt = now;
      break;
    }
    case 'auth-refresh-throttle': {
      // 只收紧 auth-refresh 桶；不考虑其它桶，也不触碰账号冷却
      const authBucket = writableBucketState(next, 'auth-refresh', now, config);
      const minInterval = config.buckets['auth-refresh'].minIntervalMs;
      authBucket.failures += 1;
      authBucket.lastCode = DRIVE115_GATE_CODE_AUTH_REFRESH_THROTTLE;
      authBucket.nextAllowedAt = Math.max(authBucket.nextAllowedAt, now + minInterval);
      authBucket.updatedAt = now;
      // 回报桶保持仅记录 lease 已结束；不加重其它桶的退避（规约：只影响 auth-refresh）
      break;
    }
    case 'rate-limited': {
      bucket.failures += 1;
      const delay = computeBackoffDelay(config.rateLimitBackoffBaseMs, bucket.failures, config.bucketBackoffMaxMs);
      bucket.retryAt = Math.max(bucket.retryAt, now + delay);
      bucket.lastCode = outcome.code || '429';
      bucket.updatedAt = now;
      break;
    }
    case 'transient':
    default: {
      bucket.failures += 1;
      const delay = computeBackoffDelay(config.failureBackoffBaseMs, bucket.failures, config.bucketBackoffMaxMs);
      bucket.retryAt = Math.max(bucket.retryAt, now + delay);
      bucket.lastCode = outcome.code || (outcome.httpStatus !== undefined ? `http-${outcome.httpStatus}` : 'network');
      bucket.updatedAt = now;
      break;
    }
  }

  return { accepted: true, applied: true, idempotent: false, outcome, state: next, now };
}

// ---------------------------------------------------------------------------
// 状态投影（Status）
// ---------------------------------------------------------------------------

export interface Drive115GateBucketStatus {
  bucket: string;
  minIntervalMs: number;
  dayBudget: number;
  day: string;
  dayUsed: number;
  dayRemaining: number;
  nextAllowedAt: number;
  retryAt: number;
  failures: number;
  lastCode: string;
  updatedAt: number;
  spacingRemainingMs: number;
  retryRemainingMs: number;
}

export interface Drive115GateStatusView {
  accountKey: string;
  cooldownUntil: number;
  cooldownStreak: number;
  cooldownReason: string;
  cooldownRemainingMs: number;
  isCoolingDown: boolean;
  /** 冷却到期但尚未通过探测确认恢复 */
  isHalfOpen: boolean;
  probeInFlightUntil: number;
  probeInFlightRemainingMs: number;
  updatedAt: number;
  now: number;
  buckets: Record<string, Drive115GateBucketStatus>;
}

function projectBucketStatus(
  bucketId: Drive115GateBucketId,
  bucket: Drive115GateBucketState | undefined,
  now: number,
  config: Drive115GateConfig,
): Drive115GateBucketStatus {
  const defaults = config.buckets[bucketId];
  const today = utcDayKey(now);
  const day = bucket && typeof bucket.day === 'string' && bucket.day ? bucket.day : today;
  const dayMatches = day === today;
  const dayBudget = bucket && Number.isFinite(bucket.dayBudget) && bucket.dayBudget > 0 ? bucket.dayBudget : defaults.dayBudget;
  const dayUsed = dayMatches && bucket && Number.isFinite(bucket.dayUsed) && bucket.dayUsed > 0 ? Math.floor(bucket.dayUsed) : 0;
  const minIntervalMs = bucket && Number.isFinite(bucket.minIntervalMs) ? bucket.minIntervalMs : defaults.minIntervalMs;
  const nextAllowedAt = bucket && Number.isFinite(bucket.nextAllowedAt) ? bucket.nextAllowedAt : 0;
  const retryAt = bucket && Number.isFinite(bucket.retryAt) ? bucket.retryAt : 0;
  return {
    bucket: bucketId,
    minIntervalMs,
    dayBudget,
    day: today,
    dayUsed,
    dayRemaining: Math.max(0, dayBudget - dayUsed),
    nextAllowedAt,
    retryAt,
    failures: bucket && Number.isFinite(bucket.failures) && bucket.failures > 0 ? Math.floor(bucket.failures) : 0,
    lastCode: bucket && typeof bucket.lastCode === 'string' ? bucket.lastCode : '',
    updatedAt: bucket && Number.isFinite(bucket.updatedAt) ? bucket.updatedAt : 0,
    spacingRemainingMs: Math.max(0, nextAllowedAt - now),
    retryRemainingMs: Math.max(0, retryAt - now),
  };
}

/** 可读状态投影（UI/配额查询）；不包含 leases、token 或任何原始响应体 */
export function projectDrive115GateStatus(
  state: Drive115GateState,
  now: number,
  configInput?: Drive115GateConfigInput | null,
): Drive115GateStatusView {
  const config = resolveDrive115GateConfig(configInput);
  const buckets: Record<string, Drive115GateBucketStatus> = {};
  for (const bucketId of DRIVE115_GATE_BUCKETS) {
    buckets[bucketId] = projectBucketStatus(bucketId, state.buckets[bucketId], now, config);
  }
  const cooldownUntil = Number.isFinite(state.cooldownUntil) ? state.cooldownUntil : 0;
  const cooldownRemainingMs = Math.max(0, cooldownUntil - now);
  const probeInFlightUntil = Number.isFinite(state.probeInFlightUntil) ? state.probeInFlightUntil : 0;
  return {
    accountKey: state.accountKey,
    cooldownUntil,
    cooldownStreak: Number.isFinite(state.cooldownStreak) ? state.cooldownStreak : 0,
    cooldownReason: typeof state.cooldownReason === 'string' ? state.cooldownReason : '',
    cooldownRemainingMs,
    isCoolingDown: cooldownUntil > now,
    isHalfOpen: cooldownUntil > 0 && cooldownUntil <= now,
    probeInFlightUntil,
    probeInFlightRemainingMs: Math.max(0, probeInFlightUntil - now),
    updatedAt: Number.isFinite(state.updatedAt) ? state.updatedAt : 0,
    now,
    buckets,
  };
}

// ---------------------------------------------------------------------------
// 保守合并（Merge）
// ---------------------------------------------------------------------------

export interface Drive115GateMergeBucketSnapshot {
  nextAllowedAt?: number;
  day?: string;
  dayUsed?: number;
  dayBudget?: number;
  minIntervalMs?: number;
  failures?: number;
  retryAt?: number;
  lastCode?: string;
  updatedAt?: number;
}

export interface Drive115GateMergeSnapshot {
  cooldownUntil?: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  probeInFlightUntil?: number;
  buckets?: Record<string, Drive115GateMergeBucketSnapshot>;
  updatedAt?: number;
}

function finiteNonNegative(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function cleanString(value: unknown, maxLength = 64): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.slice(0, maxLength);
}

function sanitizeMergeBucket(raw: unknown): Drive115GateMergeBucketSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const bucket: Drive115GateMergeBucketSnapshot = {};
  const nextAllowedAt = finiteNonNegative(raw.nextAllowedAt);
  if (nextAllowedAt !== undefined) bucket.nextAllowedAt = nextAllowedAt;
  const retryAt = finiteNonNegative(raw.retryAt);
  if (retryAt !== undefined) bucket.retryAt = retryAt;
  const dayUsed = finiteNonNegative(raw.dayUsed);
  if (dayUsed !== undefined) bucket.dayUsed = Math.floor(dayUsed);
  const dayBudget = finiteNonNegative(raw.dayBudget);
  if (dayBudget !== undefined) bucket.dayBudget = Math.floor(dayBudget);
  const minIntervalMs = finiteNonNegative(raw.minIntervalMs);
  if (minIntervalMs !== undefined) bucket.minIntervalMs = minIntervalMs;
  const failures = finiteNonNegative(raw.failures);
  if (failures !== undefined) bucket.failures = Math.floor(failures);
  const updatedAt = finiteNonNegative(raw.updatedAt);
  if (updatedAt !== undefined) bucket.updatedAt = updatedAt;
  if (typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day)) bucket.day = raw.day;
  const lastCode = cleanString(raw.lastCode);
  if (lastCode !== undefined) bucket.lastCode = lastCode;
  return bucket;
}

/**
 * 校验并清洗外部传入的状态快照（消息 / Cloud status / Cloud merge）。
 * 只保留已知字段；bucket 名必须是已知桶；非法结构返回 null（调用方按参数错误拒绝）。
 */
export function sanitizeDrive115GateMergeSnapshot(raw: unknown): Drive115GateMergeSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const snapshot: Drive115GateMergeSnapshot = {};
  const cooldownUntil = finiteNonNegative(raw.cooldownUntil);
  if (cooldownUntil !== undefined) snapshot.cooldownUntil = cooldownUntil;
  const cooldownStreak = finiteNonNegative(raw.cooldownStreak);
  if (cooldownStreak !== undefined) snapshot.cooldownStreak = Math.floor(cooldownStreak);
  const cooldownReason = cleanString(raw.cooldownReason, 128);
  if (cooldownReason !== undefined) snapshot.cooldownReason = cooldownReason;
  const probeInFlightUntil = finiteNonNegative(raw.probeInFlightUntil);
  if (probeInFlightUntil !== undefined) snapshot.probeInFlightUntil = probeInFlightUntil;
  const updatedAt = finiteNonNegative(raw.updatedAt);
  if (updatedAt !== undefined) snapshot.updatedAt = updatedAt;

  if (raw.buckets !== undefined) {
    if (!isPlainObject(raw.buckets)) return null;
    const buckets: Record<string, Drive115GateMergeBucketSnapshot> = {};
    for (const [bucketId, bucketRaw] of Object.entries(raw.buckets)) {
      if (!isDrive115GateBucketId(bucketId)) continue;
      const sanitized = sanitizeMergeBucket(bucketRaw);
      if (sanitized) buckets[bucketId] = sanitized;
    }
    snapshot.buckets = buckets;
  }
  return snapshot;
}

/**
 * 保守合并（Cloud 收到端上报 / 扩展重新连上 Cloud 时用）：
 * - cooldownUntil / cooldownStreak / retryAt / nextAllowedAt / failures / minIntervalMs 取较大值
 * - dayBudget 取较小值；同日 dayUsed 取较大值（跨日旧值不参与）
 * - 永远不缩短已有冷却，也不删除本地未结束的许可
 * 账号键不一致（账号切换）时拒绝合并，返回 null。
 */
export function mergeDrive115GateState(
  state: Drive115GateState,
  incoming: Drive115GateMergeSnapshot | null | undefined,
  now: number,
  configInput?: Drive115GateConfigInput | null,
): Drive115GateState | null {
  if (!isPlainObject(incoming)) return null;
  if (!isValidDrive115AccountKey(state.accountKey)) return null;
  const config = resolveDrive115GateConfig(configInput);
  const next = cloneGateState(state);
  const today = utcDayKey(now);

  const incomingCooldownUntil = finiteNonNegative(incoming.cooldownUntil) ?? 0;
  const incomingStreak = finiteNonNegative(incoming.cooldownStreak) ?? 0;
  const incomingReason = typeof incoming.cooldownReason === 'string' ? incoming.cooldownReason : '';
  const localCooldownUntil = finiteNonNegative(state.cooldownUntil) ?? 0;
  const localStreak = finiteNonNegative(state.cooldownStreak) ?? 0;
  const localReason = typeof state.cooldownReason === 'string' ? state.cooldownReason : '';

  next.cooldownUntil = Math.max(localCooldownUntil, incomingCooldownUntil);
  next.cooldownStreak = Math.max(localStreak, incomingStreak);
  if (incomingCooldownUntil > localCooldownUntil) {
    next.cooldownReason = incomingReason;
  } else if (localCooldownUntil > incomingCooldownUntil) {
    next.cooldownReason = localReason;
  } else {
    next.cooldownReason = localReason || incomingReason;
  }
  next.probeInFlightUntil = Math.max(
    finiteNonNegative(state.probeInFlightUntil) ?? 0,
    finiteNonNegative(incoming.probeInFlightUntil) ?? 0,
  );
  next.updatedAt = Math.max(
    finiteNonNegative(state.updatedAt) ?? 0,
    finiteNonNegative(incoming.updatedAt) ?? 0,
    now,
  );

  if (isPlainObject(incoming.buckets)) {
    for (const [bucketId, bucketIncomingRaw] of Object.entries(incoming.buckets)) {
      if (!isDrive115GateBucketId(bucketId)) continue;
      const bucketIncoming = sanitizeMergeBucket(bucketIncomingRaw);
      if (!bucketIncoming) continue;
      const bucketConfig = config.buckets[bucketId];
      const floor = DRIVE115_GATE_BUCKET_MIN_INTERVAL_FLOOR_MS[bucketId];
      const existing = next.buckets[bucketId];
      const baseBucket = existing
        ? { ...existing }
        : createEmptyBucketState(now, bucketConfig);
      const localDay = baseBucket.day === today ? Math.max(0, Math.floor(baseBucket.dayUsed || 0)) : 0;
      const incomingDayMatches = !bucketIncoming.day || bucketIncoming.day === today;
      const incomingUsed = incomingDayMatches ? Math.max(0, Math.floor(bucketIncoming.dayUsed || 0)) : 0;
      baseBucket.day = today;
      baseBucket.dayUsed = Math.max(localDay, incomingUsed);

      const localBudget = baseBucket.dayBudget > 0 ? baseBucket.dayBudget : bucketConfig.dayBudget;
      const incomingBudget = bucketIncoming.dayBudget && bucketIncoming.dayBudget > 0
        ? bucketIncoming.dayBudget
        : undefined;
      const mergedBudget = incomingBudget !== undefined
        ? Math.min(localBudget, incomingBudget)
        : localBudget;
      baseBucket.dayBudget = bucketId === 'auth-refresh'
        ? DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET
        : clampInteger(mergedBudget, DRIVE115_GATE_MIN_DAY_BUDGET, DRIVE115_GATE_MAX_DAY_BUDGET, bucketConfig.dayBudget);

      baseBucket.minIntervalMs = clampFinite(
        Math.max(baseBucket.minIntervalMs || 0, bucketIncoming.minIntervalMs ?? 0, floor),
        floor,
        DRIVE115_GATE_MAX_MIN_INTERVAL_MS,
        bucketConfig.minIntervalMs,
      );
      baseBucket.nextAllowedAt = Math.max(baseBucket.nextAllowedAt || 0, bucketIncoming.nextAllowedAt ?? 0);
      baseBucket.retryAt = Math.max(baseBucket.retryAt || 0, bucketIncoming.retryAt ?? 0);
      const localFailures = baseBucket.failures || 0;
      const incomingFailures = bucketIncoming.failures ?? 0;
      const failures = Math.max(localFailures, incomingFailures);
      if (incomingFailures > localFailures) {
        baseBucket.lastCode = bucketIncoming.lastCode ?? baseBucket.lastCode ?? '';
      } else if (incomingFailures === localFailures && incomingFailures > 0) {
        baseBucket.lastCode = baseBucket.lastCode || bucketIncoming.lastCode || '';
      } else if (failures === 0) {
        baseBucket.lastCode = '';
      }
      baseBucket.failures = failures;
      baseBucket.updatedAt = Math.max(baseBucket.updatedAt || 0, bucketIncoming.updatedAt ?? 0);
      next.buckets[bucketId] = baseBucket;
    }
  }

  return next;
}

// ---------------------------------------------------------------------------
// 持久化状态清洗（localGateStore 读回校验）
// ---------------------------------------------------------------------------

const BUCKET_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 校验并修复持久化的账号状态；结构损坏返回 null（由 store 按读取失败处理，fail-closed）。
 * 只接受已知字段；租约非法条目直接丢弃（丢弃只会导致 report 被拒，不会放行请求）。
 */
export function normalizeDrive115GateState(raw: unknown, expectedAccountKey?: string): Drive115GateState | null {
  if (!isPlainObject(raw)) return null;
  const accountKeyRaw = raw.accountKey;
  if (!isValidDrive115AccountKey(accountKeyRaw)) return null;
  if (expectedAccountKey !== undefined && accountKeyRaw !== expectedAccountKey) return null;
  const accountKey = accountKeyRaw;
  const state = createEmptyGateState(accountKey);
  state.cooldownUntil = finiteNonNegative(raw.cooldownUntil) ?? 0;
  state.cooldownStreak = Math.floor(finiteNonNegative(raw.cooldownStreak) ?? 0);
  state.cooldownReason = cleanString(raw.cooldownReason, 128) ?? '';
  state.probeInFlightUntil = finiteNonNegative(raw.probeInFlightUntil) ?? 0;
  state.updatedAt = finiteNonNegative(raw.updatedAt) ?? 0;

  if (raw.buckets !== undefined) {
    if (!isPlainObject(raw.buckets)) return null;
    for (const [bucketId, bucketRaw] of Object.entries(raw.buckets)) {
      if (!isDrive115GateBucketId(bucketId)) continue;
      if (!isPlainObject(bucketRaw)) return null;
      const defaults = DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS[bucketId];
      const day = typeof bucketRaw.day === 'string' && BUCKET_DAY_PATTERN.test(bucketRaw.day)
        ? bucketRaw.day
        : '';
      const dayBudgetRaw = finiteNonNegative(bucketRaw.dayBudget);
      const dayBudget = bucketId === 'auth-refresh'
        ? DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET
        : clampInteger(dayBudgetRaw, DRIVE115_GATE_MIN_DAY_BUDGET, DRIVE115_GATE_MAX_DAY_BUDGET, defaults.dayBudget);
      state.buckets[bucketId] = {
        nextAllowedAt: finiteNonNegative(bucketRaw.nextAllowedAt) ?? 0,
        day,
        dayUsed: Math.floor(finiteNonNegative(bucketRaw.dayUsed) ?? 0),
        dayBudget,
        minIntervalMs: clampFinite(
          bucketRaw.minIntervalMs,
          DRIVE115_GATE_BUCKET_MIN_INTERVAL_FLOOR_MS[bucketId],
          DRIVE115_GATE_MAX_MIN_INTERVAL_MS,
          defaults.minIntervalMs,
        ),
        failures: Math.floor(finiteNonNegative(bucketRaw.failures) ?? 0),
        retryAt: finiteNonNegative(bucketRaw.retryAt) ?? 0,
        lastCode: cleanString(bucketRaw.lastCode) ?? '',
        updatedAt: finiteNonNegative(bucketRaw.updatedAt) ?? 0,
      };
    }
  }

  if (raw.leases !== undefined) {
    if (!isPlainObject(raw.leases)) return null;
    for (const [leaseId, leaseRaw] of Object.entries(raw.leases)) {
      if (!isPlainObject(leaseRaw)) continue;
      const bucket = leaseRaw.bucket;
      if (!isDrive115GateBucketId(bucket)) continue;
      const issuedAt = finiteNonNegative(leaseRaw.issuedAt);
      const expiresAt = finiteNonNegative(leaseRaw.expiresAt);
      if (issuedAt === undefined || expiresAt === undefined) continue;
      state.leases[leaseId] = {
        bucket,
        issuedAt,
        expiresAt,
        probe: leaseRaw.probe === true,
        finished: leaseRaw.finished === true,
        finishedAt: finiteNonNegative(leaseRaw.finishedAt) ?? 0,
      };
    }
  }

  return state;
}

/** 清掉空状态里的默认桶（用于比较/调试；不改变语义） */
export function isEmptyDrive115GateState(state: Drive115GateState): boolean {
  return state.cooldownUntil === 0
    && state.cooldownStreak === 0
    && state.probeInFlightUntil === 0
    && Object.keys(state.buckets).length === 0
    && Object.keys(state.leases).length === 0;
}
