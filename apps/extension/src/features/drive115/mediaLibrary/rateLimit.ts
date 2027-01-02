/**
 * @file rateLimit.ts
 * @description 115 索引限频与熔断：扫描节拍来自账号闸门 media-scan 桶配置；
 *              770004/gate 拒绝单独识别，不与桶级限流、本地熔断重复计数
 * @module features/drive115/mediaLibrary
 */
import {
  DRIVE115_GATE_REASONS,
  resolveDrive115GateConfig,
  type Drive115GateConfigInput,
} from '../gate/gateProtocol';
import { DRIVE115_INDEX_LIMITS } from './types';

/** 媒体扫描使用的账号闸门接口桶 */
export const DRIVE115_MEDIA_SCAN_BUCKET = 'media-scan' as const;

/** 770004（达到当前访问上限）业务码；数字/数字字符串都归一识别 */
export const DRIVE115_ACCOUNT_LIMIT_CODE = '770004';
const DRIVE115_ACCOUNT_LIMIT_COOLDOWN_CODE = '770004-cooldown';

/** 是否 770004 / 闸门 770004 冷却码（不区分数字与字符串） */
export function isDrive115AccountLimitCode(code: number | string | null | undefined): boolean {
  if (code === null || code === undefined) return false;
  const text = String(code).trim();
  return text === DRIVE115_ACCOUNT_LIMIT_CODE || text === DRIVE115_ACCOUNT_LIMIT_COOLDOWN_CODE;
}

/** 是否 770004 账号访问上限错误（业务码或可读文案） */
export function isDrive115AccountLimitError(
  message: string | null | undefined,
  code?: number | string | null,
): boolean {
  if (isDrive115AccountLimitCode(code)) return true;
  const text = String(message || '');
  if (!text) return false;
  return text.includes(DRIVE115_ACCOUNT_LIMIT_CODE) || text.includes('访问上限');
}

/** 闸门拒绝原因（reserve/status 产生的拒绝，不是桶级 429/5xx 失败） */
const GATE_DENY_REASONS: ReadonlySet<string> = new Set([
  DRIVE115_GATE_REASONS.COOLDOWN_770004,
  DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT,
  DRIVE115_GATE_REASONS.REQUEST_SPACING,
  DRIVE115_GATE_REASONS.BUCKET_BACKOFF,
  DRIVE115_GATE_REASONS.DAILY_BUDGET,
  DRIVE115_GATE_REASONS.INVALID_ACCOUNT,
  DRIVE115_GATE_REASONS.INVALID_BUCKET,
  'gate-unavailable',
  'storage-error',
  'invalid-lease',
]);

const GATE_DENY_MESSAGES: Record<string, string> = {
  [DRIVE115_GATE_REASONS.COOLDOWN_770004]: '115 账号访问达到上限（770004），已暂停请求，请稍后重试',
  [DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT]: '115 账号正在恢复探测，请稍后重试',
  [DRIVE115_GATE_REASONS.REQUEST_SPACING]: '115 接口请求过于频繁，请稍后重试',
  [DRIVE115_GATE_REASONS.BUCKET_BACKOFF]: '115 接口暂时受限，请稍后重试',
  [DRIVE115_GATE_REASONS.DAILY_BUDGET]: '今日 115 请求额度已用完，请明日再试',
  'gate-unavailable': '115 请求闸门不可用，已暂停请求',
  'storage-error': '115 请求闸门状态读取失败，已暂停请求',
  'invalid-lease': '115 请求许可无效',
  'invalid-account': '115 账号标识无效，无法放行请求',
  'invalid-bucket': '115 接口桶配置无效',
};

function toFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 闸门拒绝/770004 的可读结构（扫描调用方据此立即停止，不重试、不记普通 list_failed）。
 */
export type Drive115GateBlockInfo = {
  reason: string;
  code?: string;
  retryAt: number;
  message: string;
  cooldownUntil?: number;
  cooldownStreak?: number;
  probe?: boolean;
};

/**
 * 从 listFiles 结果（E2 代理/直连闸门拒绝字段，或原始 770004 响应）提取闸门拒绝信息。
 * 普通 429/5xx/业务错误返回 null，仍由调用方既有重试/跳过逻辑处理。
 */
export function readDrive115GateBlockResult(value: unknown): Drive115GateBlockInfo | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const rawObj = obj.raw && typeof obj.raw === 'object' ? (obj.raw as Record<string, unknown>) : null;
  const readCode = (source: Record<string, unknown> | null): string => {
    if (!source) return '';
    const code = source.code;
    if (typeof code === 'number' && Number.isFinite(code)) return String(Math.trunc(code));
    if (typeof code === 'string') return code.trim();
    return '';
  };
  const codeText = readCode(obj);
  const rawCodeText = readCode(rawObj);
  const reasonRaw = typeof obj.reason === 'string' && obj.reason
    ? obj.reason
    : typeof obj.gateReason === 'string' && obj.gateReason
      ? obj.gateReason
      : '';
  const explicitBlocked = obj.gateBlocked === true
    || obj.gateRejected === true
    || codeText === DRIVE115_ACCOUNT_LIMIT_COOLDOWN_CODE;
  const successExplicitTrue = obj.success === true;
  const accountLimit = isDrive115AccountLimitCode(codeText) || isDrive115AccountLimitCode(rawCodeText);
  const knownReason = GATE_DENY_REASONS.has(reasonRaw);
  if (successExplicitTrue && !explicitBlocked) return null;
  if (!explicitBlocked && !accountLimit && !(knownReason && obj.success === false)) return null;

  const reason = reasonRaw || (accountLimit ? DRIVE115_GATE_REASONS.COOLDOWN_770004 : 'gate-unavailable');
  const retryAt = toFiniteNumber(obj.retryAt) || toFiniteNumber(obj.gateRetryAt) || toFiniteNumber(obj.cooldownUntil);
  const messageText = typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : '';
  const cooldownUntil = toFiniteNumber(obj.cooldownUntil);
  const cooldownStreak = toFiniteNumber(obj.cooldownStreak);
  return {
    reason,
    code: codeText || (accountLimit ? DRIVE115_ACCOUNT_LIMIT_COOLDOWN_CODE : reason),
    retryAt,
    message: messageText || GATE_DENY_MESSAGES[reason] || '115 请求被闸门暂停',
    ...(cooldownUntil > 0 ? { cooldownUntil } : {}),
    ...(cooldownStreak > 0 ? { cooldownStreak } : {}),
    ...(obj.probe === true ? { probe: true } : {}),
  };
}

export function isDrive115GateBlockedResult(value: unknown): boolean {
  return readDrive115GateBlockResult(value) !== null;
}

/** 由拒绝原因构造闸门拒绝结构（与 v2/backgroundProxy 的 GATE_REJECT_MESSAGES 同文案）。 */
export function createDrive115GateBlockInfo(
  reason: string,
  extra?: {
    retryAt?: number;
    cooldownUntil?: number;
    cooldownStreak?: number;
    probe?: boolean;
    message?: string;
  },
): Drive115GateBlockInfo {
  const normalized = reason || 'gate-unavailable';
  const retryAt = toFiniteNumber(extra?.retryAt) || toFiniteNumber(extra?.cooldownUntil);
  const cooldownUntil = toFiniteNumber(extra?.cooldownUntil);
  const cooldownStreak = toFiniteNumber(extra?.cooldownStreak);
  const messageText = typeof extra?.message === 'string' && extra.message.trim() ? extra.message.trim() : '';
  return {
    reason: normalized,
    code: normalized === DRIVE115_GATE_REASONS.COOLDOWN_770004 ? DRIVE115_ACCOUNT_LIMIT_COOLDOWN_CODE : normalized,
    retryAt,
    message: messageText || GATE_DENY_MESSAGES[normalized] || '115 请求被闸门暂停',
    ...(cooldownUntil > 0 ? { cooldownUntil } : {}),
    ...(cooldownStreak > 0 ? { cooldownStreak } : {}),
    ...(extra?.probe ? { probe: true } : {}),
  };
}

export type RateLimitControllerOptions = {
  rootIntervalMs?: number;
  folderIntervalMs?: number;
  circuitBreakerThreshold?: number;
  /** 闸门配置（桶间隔/预算）；缺省按 gate 默认配置（media-scan 5000ms / 2000 次/天） */
  gateConfig?: Drive115GateConfigInput | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/**
 * 串行限频控制器：保证最小间隔 + 连续限流熔断
 */
export function createRateLimitController(options: RateLimitControllerOptions = {}) {
  // 扫描节拍由账号闸门的 media-scan 桶配置决定；测试可显式覆盖，但不能绕过闸门本身。
  const mediaScanBucket = resolveDrive115GateConfig(options.gateConfig).buckets[DRIVE115_MEDIA_SCAN_BUCKET];
  const rootIntervalMs = options.rootIntervalMs ?? mediaScanBucket.minIntervalMs;
  const folderIntervalMs = options.folderIntervalMs ?? mediaScanBucket.minIntervalMs;
  const threshold =
    options.circuitBreakerThreshold ?? DRIVE115_INDEX_LIMITS.circuitBreakerThreshold;
  const sleep =
    options.sleep ||
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now || (() => Date.now());

  let lastCallAt = 0;
  let consecutiveRateLimitErrors = 0;
  let tripped = false;
  let tripReason = '';

  async function wait(minIntervalMs: number): Promise<void> {
    const elapsed = now() - lastCallAt;
    const waitMs = Math.max(0, minIntervalMs - elapsed);
    if (waitMs > 0) await sleep(waitMs);
    lastCallAt = now();
  }

  return {
    async beforeRootCall(): Promise<void> {
      if (tripped) throw new Error(tripReason || '索引已熔断');
      await wait(rootIntervalMs);
    },
    async beforeFolderCall(): Promise<void> {
      if (tripped) throw new Error(tripReason || '索引已熔断');
      await wait(folderIntervalMs);
    },
    /** 记录一次成功调用，重置连续限流计数 */
    markSuccess(): void {
      consecutiveRateLimitErrors = 0;
    },
    /**
     * 记录失败；若判定为限流则累计，达到阈值熔断
     * @returns 是否已熔断
     */
    markFailure(errorMessage: string, isRateLimited: boolean): boolean {
      if (!isRateLimited) {
        consecutiveRateLimitErrors = 0;
        return tripped;
      }
      consecutiveRateLimitErrors += 1;
      if (consecutiveRateLimitErrors >= threshold) {
        tripped = true;
        tripReason = `连续限流 ${consecutiveRateLimitErrors} 次，已暂停索引：${errorMessage}`;
      }
      return tripped;
    },
    isTripped(): boolean {
      return tripped;
    },
    getTripReason(): string {
      return tripReason;
    },
    getConsecutiveRateLimitErrors(): number {
      return consecutiveRateLimitErrors;
    },
  };
}

/**
 * 从错误信息粗判是否限流/过频
 */
export function isLikelyRateLimitError(
  message: string | null | undefined,
  code?: number | string | null,
): boolean {
  // 770004 是账号访问上限，走闸门账号冷却；不能计入桶级限流/本地熔断（避免双重熔断）
  if (isDrive115AccountLimitCode(code)) return false;
  const numericCode = typeof code === 'number' ? code : Number(code);
  if (numericCode === 40140117 || numericCode === 429) return true;
  const text = String(message || '').toLowerCase();
  if (!text) return false;
  if (text.includes(DRIVE115_ACCOUNT_LIMIT_CODE) || text.includes('访问上限')) return false;
  return (
    text.includes('rate') ||
    text.includes('限流') ||
    text.includes('频繁') ||
    text.includes('too many') ||
    text.includes('429') ||
    text.includes('quota') ||
    text.includes('throttle')
  );
}
