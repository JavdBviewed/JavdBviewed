/**
 * @file backgroundGateService.ts
 * @description 115 账号级请求闸门后台单例：Promise 队列串行化 reserve/report/status/merge，
 *              调本地 store + 可选 Cloud 端口（E4 注入具体实现；缺省纯本地单体闸门）
 * @module features/drive115/gate
 *
 * 并发模型：所有写操作（reserve/report/status-merge/merge）都经同一个 Promise 队列串行执行，
 * 同一时刻只有一个 read-modify-write，避免多上下文（dashboard/多 tab/内容脚本）并发穿透。
 * Service Worker 随时会被回收：队列与 Cloud 许可映射只在内存，持久状态在 chrome.storage.local；
 * 回收后重新读取状态即可继续遵守冷却与额度。
 *
 * Cloud 集成（design.md 5.3，E1 预留端口）：
 * - 未注入 Cloud 端口：纯本地闸门独立工作（不连 Cloud 也可用）。
 * - 已注入 Cloud 端口且 accountKey 不是本地占位键：reserve 先问 Cloud；
 *   Cloud 返回 null 或抛错（超时/网络/旧版 404/鉴权失败）时回退本地闸门；
 *   Cloud 允许后本地闸门仍要放行（更严格者胜）并消耗一份本地镜像许可用于回报时同步本地账本。
 * - report：本地许可直接回报本地；Cloud 授予的许可（reserve 时建立了映射）同时回报 Cloud 并更新本地。
 */

import {
  DRIVE115_GATE_REASONS,
  createEmptyGateState,
  finishDrive115Gate,
  isDrive115GateBucketId,
  isCloudSyncableDrive115AccountKey,
  isDrive115GateOutcomeKind,
  isValidDrive115AccountKey,
  mergeDrive115GateState,
  normalizeDrive115Code,
  projectDrive115GateStatus,
  reserveDrive115Gate,
  resolveDrive115GateConfig,
  resolveDrive115GateReportOutcome,
  sanitizeDrive115GateMergeSnapshot,
  type Drive115GateBucketId,
  type Drive115GateConfigInput,
  type Drive115GateMergeBucketSnapshot,
  type Drive115GateMergeSnapshot,
  type Drive115GateReserveResult,
  type Drive115GateState,
} from './gateModel';
import { createLocalGateStore, type Drive115GateStore } from './localGateStore';
import type {
  Drive115GateClient,
  Drive115GateCloudPort,
  Drive115GateCloudReserveDecision,
  Drive115GateDecisionSource,
  Drive115GateMergeRequest,
  Drive115GateMergeResponse,
  Drive115GateReportDecision,
  Drive115GateReportInput,
  Drive115GateReportResponse,
  Drive115GateReserveDecision,
  Drive115GateReserveInput,
  Drive115GateReserveResponse,
  Drive115GateStatusInput,
  Drive115GateStatusResponse,
} from './gateProtocol';

export type Drive115GateLogLevel = 'info' | 'warn' | 'error';
export type Drive115GateLogger = (level: Drive115GateLogLevel, message: string, data?: Record<string, unknown>) => void;

export interface Drive115GateServiceOptions {
  /** 本地持久化 store；不传使用 chrome.storage.local（无 chrome 环境退化为进程内内存） */
  store?: Drive115GateStore;
  /** 可选 Cloud 端口（E4 注入）；不传 = 纯本地闸门 */
  cloud?: Drive115GateCloudPort | null;
  /** 注入时钟（Unix 毫秒） */
  now?: () => number;
  /** 闸门配置（桶间隔/预算/冷却参数），缺省用常量默认值；每次操作按最新配置生效 */
  config?: Drive115GateConfigInput;
  /** 日志函数（缺省 console） */
  log?: Drive115GateLogger;
}

/** Cloud 授予的 leaseId 与本地镜像许可的映射（仅内存；SW 回收后丢失只影响本地镜像回收） */
interface CloudLeaseLink {
  cloudLeaseId: string;
  localLeaseId: string;
  accountKey: string;
  bucket: string;
  createdAt: number;
  finishedAt: number;
}

const CLOUD_LEASE_LINK_TTL_MS = 60 * 60 * 1000;
const CLOUD_LEASE_LINK_MAX = 256;

const defaultGateLogger: Drive115GateLogger = (level, message, data) => {
  try {
    if (level === 'error') console.error(message, data ?? '');
    else if (level === 'warn') console.warn(message, data ?? '');
    else console.info(message, data ?? '');
  } catch {
    // 日志失败不影响闸门
  }
};

function toErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? '') || '未知错误';
}

function finitePositive(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function describeFinishReject(reason: string | undefined): string {
  switch (reason) {
    case 'invalid-lease':
      return '许可无效或不存在';
    case 'lease-expired':
      return '许可已过期';
    case 'bucket-mismatch':
      return '许可与接口桶不匹配';
    case 'invalid-account':
      return '无效的 115 账号标识';
    case 'invalid-bucket':
      return '无效的 115 接口桶';
    default:
      return '请求闸门回报被拒绝';
  }
}

export class Drive115GateService implements Drive115GateClient {
  private readonly store: Drive115GateStore;
  private readonly now: () => number;
  private readonly config?: Drive115GateConfigInput;
  private readonly log: Drive115GateLogger;
  private cloud: Drive115GateCloudPort | null;
  private queueTail: Promise<void> = Promise.resolve();
  private readonly cloudLeaseLinks = new Map<string, CloudLeaseLink>();

  constructor(options: Drive115GateServiceOptions = {}) {
    this.store = options.store ?? createLocalGateStore();
    this.now = options.now ?? (() => Date.now());
    this.config = options.config;
    this.cloud = options.cloud ?? null;
    this.log = options.log ?? defaultGateLogger;
  }

  /** E4 注入/清除 Cloud 端口 */
  setCloudPort(port: Drive115GateCloudPort | null): void {
    this.cloud = port;
  }

  getCloudPort(): Drive115GateCloudPort | null {
    return this.cloud;
  }

  /** 串行队列：无论上一个任务成功或失败，下一个任务都继续执行 */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queueTail.then(task, task);
    this.queueTail = run.then(() => undefined, () => undefined);
    return run;
  }

  reserve(input: Drive115GateReserveInput): Promise<Drive115GateReserveResponse> {
    return this.enqueue(() => this.reserveInternal(input));
  }

  report(input: Drive115GateReportInput): Promise<Drive115GateReportResponse> {
    return this.enqueue(() => this.reportInternal(input));
  }

  status(input: Drive115GateStatusInput = {}): Promise<Drive115GateStatusResponse> {
    return this.enqueue(() => this.statusInternal(input));
  }

  merge(input: Drive115GateMergeRequest): Promise<Drive115GateMergeResponse> {
    return this.enqueue(() => this.mergeInternal(input));
  }

  // -------------------------------------------------------------------------
  // reserve
  // -------------------------------------------------------------------------

  private async reserveInternal(input: Drive115GateReserveInput): Promise<Drive115GateReserveResponse> {
    const accountKey = typeof input?.accountKey === 'string' ? input.accountKey.trim() : '';
    if (!accountKey) return { success: false, error: '缺少 115 账号标识', reason: DRIVE115_GATE_REASONS.INVALID_ACCOUNT };
    if (!isValidDrive115AccountKey(accountKey)) {
      return { success: false, error: '无效的 115 账号标识', reason: DRIVE115_GATE_REASONS.INVALID_ACCOUNT };
    }
    const bucketRaw = input?.bucket;
    if (!isDrive115GateBucketId(bucketRaw)) {
      return { success: false, error: '无效的 115 接口桶', reason: DRIVE115_GATE_REASONS.INVALID_BUCKET };
    }
    const bucket: Drive115GateBucketId = bucketRaw;
    const now = this.now();

    const read = await this.store.readAccount(accountKey);
    if (!read.ok) {
      // fail-closed：读不到状态就不放行
      return { success: false, error: read.error, reason: 'storage-error' };
    }
    let state = read.state ?? createEmptyGateState(accountKey);

    // 已连 Cloud 且真实账号键（占位键只做本地保护，不参与 Cloud 同步）
    if (this.cloud && isCloudSyncableDrive115AccountKey(accountKey)) {
      let cloudDecision: Drive115GateCloudReserveDecision | null = null;
      try {
        cloudDecision = await this.cloud.reserve({ accountKey, bucket, client: input.client });
      } catch (error) {
        this.log('warn', '[115Gate] Cloud 闸门不可达，回退本地闸门', {
          accountKey,
          bucket,
          error: toErrorMessage(error),
        });
        cloudDecision = null;
      }

      if (cloudDecision) {
        const mergeSnapshot = attachCloudBucketRetry(cloudDecision, bucket);
        const merged = mergeDrive115GateState(state, mergeSnapshot, now, this.config);
        if (!merged) {
          return { success: false, error: '合并 Cloud 闸门状态失败', reason: 'invalid-state' };
        }
        state = merged;

        if (!cloudDecision.allowed) {
          // 把 Cloud 的严格状态（冷却/桶退避）落到本地后返回 Cloud 决策
          const write = await this.store.writeAccount(accountKey, state);
          if (!write.ok) return { success: false, error: write.error, reason: 'storage-error' };
          return {
            success: true,
            decision: this.cloudDenyDecision(cloudDecision, accountKey, bucket, state, now),
          };
        }

        // Cloud 允许：本地闸门也必须放行（联合状态取更严格值），并消耗本地镜像许可
        const localReserve = reserveDrive115Gate(state, { accountKey, bucket }, now, this.config);
        if (!localReserve.allowed) {
          const write = await this.store.writeAccount(accountKey, state);
          if (!write.ok) return { success: false, error: write.error, reason: 'storage-error' };
          return { success: true, decision: this.toDecision(localReserve, 'local') };
        }
        const write = await this.store.writeAccount(accountKey, localReserve.state);
        if (!write.ok) return { success: false, error: write.error, reason: 'storage-error' };

        const cloudLeaseId = typeof cloudDecision.leaseId === 'string' ? cloudDecision.leaseId.trim() : '';
        const localLeaseId = localReserve.leaseId;
        let issuedLeaseId = localLeaseId;
        if (cloudLeaseId && localLeaseId) {
          issuedLeaseId = cloudLeaseId;
          this.linkCloudLease(cloudLeaseId, localLeaseId, accountKey, bucket, now);
        }
        return {
          success: true,
          decision: {
            ...this.toDecision(localReserve, 'cloud'),
            leaseId: issuedLeaseId,
            cooldownUntil: Math.max(localReserve.cooldownUntil, finitePositive(cloudDecision.cooldownUntil)),
            cooldownStreak: Math.max(localReserve.cooldownStreak, finitePositive(cloudDecision.cooldownStreak)),
          },
        };
      }
      // cloudDecision === null → 回退本地闸门（继续走下方本地逻辑）
    }

    const reserve = reserveDrive115Gate(state, { accountKey, bucket }, now, this.config);
    if (!reserve.allowed) {
      // 被拒绝不写状态（dayUsed / nextAllowedAt 均未变）
      return { success: true, decision: this.toDecision(reserve, 'local') };
    }
    const write = await this.store.writeAccount(accountKey, reserve.state);
    if (!write.ok) return { success: false, error: write.error, reason: 'storage-error' };
    return { success: true, decision: this.toDecision(reserve, 'local') };
  }

  private toDecision(reserve: Drive115GateReserveResult, source: Drive115GateDecisionSource): Drive115GateReserveDecision {
    return {
      allowed: reserve.allowed,
      reason: reserve.reason,
      retryAt: reserve.retryAt,
      now: reserve.now,
      accountKey: reserve.accountKey,
      bucket: reserve.bucket,
      leaseId: reserve.leaseId,
      nextAllowedAt: reserve.nextAllowedAt,
      cooldownUntil: reserve.cooldownUntil,
      cooldownStreak: reserve.cooldownStreak,
      probe: reserve.probe,
      source,
    };
  }

  private cloudDenyDecision(
    cloudDecision: Drive115GateCloudReserveDecision,
    accountKey: string,
    bucket: Drive115GateBucketId,
    state: Drive115GateState,
    now: number,
  ): Drive115GateReserveDecision {
    const reason = typeof cloudDecision.reason === 'string' && cloudDecision.reason
      ? cloudDecision.reason
      : DRIVE115_GATE_REASONS.COOLDOWN_770004;
    let retryAt = finitePositive(cloudDecision.retryAt);
    if (!retryAt) {
      if (reason === DRIVE115_GATE_REASONS.COOLDOWN_770004) retryAt = state.cooldownUntil;
      else if (reason === DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT) retryAt = state.probeInFlightUntil;
      else retryAt = state.buckets[bucket]?.retryAt ?? 0;
    }
    return {
      allowed: false,
      reason,
      retryAt,
      now,
      accountKey,
      bucket,
      nextAllowedAt: finitePositive(cloudDecision.nextAllowedAt) || (state.buckets[bucket]?.nextAllowedAt ?? 0),
      cooldownUntil: Math.max(state.cooldownUntil, finitePositive(cloudDecision.cooldownUntil)),
      cooldownStreak: Math.max(state.cooldownStreak, finitePositive(cloudDecision.cooldownStreak)),
      probe: false,
      source: 'cloud',
    };
  }

  // -------------------------------------------------------------------------
  // report
  // -------------------------------------------------------------------------

  private async reportInternal(input: Drive115GateReportInput): Promise<Drive115GateReportResponse> {
    const accountKey = typeof input?.accountKey === 'string' ? input.accountKey.trim() : '';
    if (!accountKey) return { success: false, error: '缺少 115 账号标识', reason: 'invalid-account' };
    if (!isValidDrive115AccountKey(accountKey)) {
      return { success: false, error: '无效的 115 账号标识', reason: 'invalid-account' };
    }
    if (!isDrive115GateBucketId(input?.bucket)) {
      return { success: false, error: '无效的 115 接口桶', reason: 'invalid-bucket' };
    }
    const bucket: Drive115GateBucketId = input.bucket;
    const leaseId = typeof input?.leaseId === 'string' ? input.leaseId.trim() : '';
    if (!leaseId) return { success: false, error: '缺少请求许可标识', reason: 'invalid-lease' };
    if (typeof input?.ok !== 'boolean') {
      return { success: false, error: '缺少请求结果标识（ok 必须为布尔值）', reason: 'invalid-outcome' };
    }
    if (input.httpStatus !== undefined && (typeof input.httpStatus !== 'number' || !Number.isFinite(input.httpStatus))) {
      return { success: false, error: '无效的 HTTP 状态码', reason: 'invalid-outcome' };
    }
    if (input.code !== undefined && input.code !== null && normalizeDrive115Code(input.code) === '') {
      return { success: false, error: '无效的 115 业务码', reason: 'invalid-outcome' };
    }
    if (input.kind !== undefined && !isDrive115GateOutcomeKind(input.kind)) {
      return { success: false, error: '无效的请求结果分类', reason: 'invalid-outcome' };
    }

    const now = this.now();
    const outcome = resolveDrive115GateReportOutcome({
      ok: input.ok,
      httpStatus: input.httpStatus,
      code: input.code,
      kind: input.kind,
    });

    const link = this.cloudLeaseLinks.get(leaseId);
    if (link && link.accountKey !== accountKey) {
      return { success: false, error: '许可与 115 账号不匹配', reason: 'invalid-lease' };
    }
    if (link && link.bucket !== bucket) {
      return { success: false, error: describeFinishReject('bucket-mismatch'), reason: 'bucket-mismatch' };
    }

    const read = await this.store.readAccount(accountKey);
    if (!read.ok) return { success: false, error: read.error, reason: 'storage-error' };
    const state = read.state ?? createEmptyGateState(accountKey);

    // Cloud 授予的许可已回报过：幂等直接返回，不重复累加
    if (link && link.finishedAt > 0) {
      return {
        success: true,
        decision: {
          accepted: true,
          applied: false,
          idempotent: true,
          outcomeKind: outcome.kind,
          now,
          accountKey,
          bucket,
          status: projectDrive115GateStatus(state, now, this.config),
          source: 'cloud',
        },
      };
    }

    const localLeaseId = link ? link.localLeaseId : leaseId;
    const localFinish = finishDrive115Gate(
      state,
      { accountKey, bucket, leaseId: localLeaseId, ok: input.ok, httpStatus: input.httpStatus, code: input.code, kind: input.kind },
      now,
      this.config,
    );

    if (!localFinish.accepted) {
      // 本地镜像许可不可用时的 Cloud 兜底：
      // - link 存在：本地镜像租约已过期/镜像丢失，但 Cloud 许可仍可能有效 → 直接回报 Cloud
      // - 无 link 且 invalid-lease：许可可能来自 Cloud（SW 回收后内存映射丢失）→ 尝试回报 Cloud
      const canReportCloud = Boolean(this.cloud)
        && isCloudSyncableDrive115AccountKey(accountKey)
        && (link ? true : localFinish.reason === 'invalid-lease');
      if (canReportCloud && this.cloud) {
        try {
          await this.cloud.report({
            accountKey,
            bucket,
            leaseId: link ? link.cloudLeaseId : leaseId,
            ok: input.ok,
            httpStatus: input.httpStatus,
            code: normalizeDrive115Code(input.code) || undefined,
            kind: outcome.kind,
            client: input.client,
          });
          if (link) link.finishedAt = now;
          return {
            success: true,
            decision: {
              accepted: true,
              applied: false,
              idempotent: false,
              outcomeKind: outcome.kind,
              now,
              accountKey,
              bucket,
              status: projectDrive115GateStatus(state, now, this.config),
              source: 'cloud',
            },
          };
        } catch (error) {
          this.log('warn', '[115Gate] Cloud 回报失败且本地无可用许可', {
            accountKey,
            bucket,
            error: toErrorMessage(error),
          });
        }
      }
      return { success: false, error: describeFinishReject(localFinish.reason), reason: localFinish.reason };
    }

    if (localFinish.applied) {
      const write = await this.store.writeAccount(accountKey, localFinish.state);
      if (!write.ok) return { success: false, error: write.error, reason: 'storage-error' };
    }

    let cloudReported = false;
    if (link) {
      if (this.cloud && isCloudSyncableDrive115AccountKey(accountKey)) {
        try {
          await this.cloud.report({
            accountKey,
            bucket,
            leaseId: link.cloudLeaseId,
            ok: input.ok,
            httpStatus: input.httpStatus,
            code: normalizeDrive115Code(input.code) || undefined,
            kind: outcome.kind,
            client: input.client,
          });
          cloudReported = true;
        } catch (error) {
          this.log('warn', '[115Gate] Cloud 回报失败（本地状态已更新）', {
            accountKey,
            bucket,
            error: toErrorMessage(error),
          });
        }
      }
      link.finishedAt = now;
    }

    const decision: Drive115GateReportDecision = {
      accepted: true,
      applied: localFinish.applied,
      idempotent: localFinish.idempotent,
      reason: localFinish.reason,
      outcomeKind: outcome.kind,
      now,
      accountKey,
      bucket,
      status: projectDrive115GateStatus(localFinish.state, now, this.config),
      source: link ? (cloudReported ? 'local+cloud' : 'cloud') : 'local',
    };
    return { success: true, decision };
  }

  private linkCloudLease(
    cloudLeaseId: string,
    localLeaseId: string,
    accountKey: string,
    bucket: string,
    now: number,
  ): void {
    this.pruneCloudLeaseLinks(now);
    if (this.cloudLeaseLinks.size >= CLOUD_LEASE_LINK_MAX) {
      const oldestKey = this.cloudLeaseLinks.keys().next().value;
      if (typeof oldestKey === 'string') this.cloudLeaseLinks.delete(oldestKey);
    }
    this.cloudLeaseLinks.set(cloudLeaseId, {
      cloudLeaseId,
      localLeaseId,
      accountKey,
      bucket,
      createdAt: now,
      finishedAt: 0,
    });
  }

  private pruneCloudLeaseLinks(now: number): void {
    for (const [key, link] of this.cloudLeaseLinks) {
      const referenceTime = link.finishedAt > 0 ? link.finishedAt : link.createdAt;
      if (now - referenceTime > CLOUD_LEASE_LINK_TTL_MS) this.cloudLeaseLinks.delete(key);
    }
  }

  // -------------------------------------------------------------------------
  // status
  // -------------------------------------------------------------------------

  private async statusInternal(input: Drive115GateStatusInput): Promise<Drive115GateStatusResponse> {
    const accountKey = typeof input?.accountKey === 'string' ? input.accountKey.trim() : '';
    if (!accountKey) return { success: false, error: '缺少 115 账号标识' };
    if (!isValidDrive115AccountKey(accountKey)) return { success: false, error: '无效的 115 账号标识' };
    const now = this.now();
    const read = await this.store.readAccount(accountKey);
    if (!read.ok) return { success: false, error: read.error };
    let state = read.state ?? createEmptyGateState(accountKey);

    let mergedFromCloud = false;
    if (this.cloud && isCloudSyncableDrive115AccountKey(accountKey)) {
      try {
        const snapshot = await this.cloud.status({ accountKey });
        if (snapshot) {
          const sanitized = sanitizeDrive115GateMergeSnapshot(snapshot);
          if (sanitized) {
            const merged = mergeDrive115GateState(state, sanitized, now, this.config);
            if (merged) {
              state = merged;
              mergedFromCloud = true;
            }
          }
        }
      } catch (error) {
        this.log('warn', '[115Gate] Cloud 状态不可达，使用本地状态', {
          accountKey,
          error: toErrorMessage(error),
        });
      }
    }
    if (mergedFromCloud) {
      // 把 Cloud 的严格状态并回本地，供之后 Cloud 不可达时继续遵守；写入失败不影响本次可读状态
      const write = await this.store.writeAccount(accountKey, state);
      if (!write.ok) {
        this.log('warn', '[115Gate] 合并 Cloud 状态后写入本地失败', { accountKey, error: write.error });
      }
    }
    return { success: true, status: projectDrive115GateStatus(state, now, this.config) };
  }

  // -------------------------------------------------------------------------
  // merge
  // -------------------------------------------------------------------------

  private async mergeInternal(input: Drive115GateMergeRequest): Promise<Drive115GateMergeResponse> {
    const accountKey = typeof input?.accountKey === 'string' ? input.accountKey.trim() : '';
    if (!accountKey) return { success: false, error: '缺少 115 账号标识' };
    if (!isValidDrive115AccountKey(accountKey)) return { success: false, error: '无效的 115 账号标识' };
    const sanitized = sanitizeDrive115GateMergeSnapshot(input?.state);
    if (!sanitized) return { success: false, error: '无效的闸门状态快照' };
    const now = this.now();
    const read = await this.store.readAccount(accountKey);
    if (!read.ok) return { success: false, error: read.error };
    const state = read.state ?? createEmptyGateState(accountKey);
    const merged = mergeDrive115GateState(state, sanitized, now, this.config);
    if (!merged) return { success: false, error: '合并闸门状态失败' };
    const write = await this.store.writeAccount(accountKey, merged);
    if (!write.ok) return { success: false, error: write.error };

    // 已连 Cloud：把合并后的本地状态摘要推给 Cloud（保守合并，失败只记日志）
    if (this.cloud && isCloudSyncableDrive115AccountKey(accountKey)) {
      const outbound = sanitizeDrive115GateMergeSnapshot(merged);
      if (outbound) {
        try {
          await this.cloud.merge({ accountKey, state: outbound });
        } catch (error) {
          this.log('warn', '[115Gate] 向 Cloud 合并本地状态失败', {
            accountKey,
            error: toErrorMessage(error),
          });
        }
      }
    }
    return { success: true, status: projectDrive115GateStatus(merged, now, this.config) };
  }
}

/** Cloud 闸门 API 返回的桶级拒绝原因（与 E1 本地原因同义） */
const BUCKET_LEVEL_CLOUD_REASONS: readonly string[] = [
  DRIVE115_GATE_REASONS.REQUEST_SPACING,
  DRIVE115_GATE_REASONS.BUCKET_BACKOFF,
  DRIVE115_GATE_REASONS.DAILY_BUDGET,
  // Cloud 闸门 API（design 4.3 / C4）的桶级拒绝原因，与 E1 本地原因同义，回写本地后 Cloud 离线也保留退避
  'rate-limited',
  'auth-refresh-throttle',
  'provider-failure',
];

/**
 * 将 Cloud reserve 决策转为可保守合并的本地快照：
 * - 任何情况下都合并账号冷却/streak（只收紧）
 * - 只有被拒绝时才合并桶级退避（允许时 Cloud 的 nextAllowedAt 不能先于本地许可写入，否则本地会当场拒绝自己）
 */
function attachCloudBucketRetry(
  decision: Drive115GateCloudReserveDecision,
  bucket: Drive115GateBucketId,
): Drive115GateMergeSnapshot {
  const snapshot: Drive115GateMergeSnapshot = {};
  const cooldownUntil = finitePositive(decision.cooldownUntil)
    || (decision.reason === DRIVE115_GATE_REASONS.COOLDOWN_770004 ? finitePositive(decision.retryAt) : 0);
  if (cooldownUntil > 0) {
    snapshot.cooldownUntil = cooldownUntil;
    snapshot.cooldownReason = typeof decision.cooldownReason === 'string' && decision.cooldownReason
      ? decision.cooldownReason
      : '770004';
  }
  const streak = finitePositive(decision.cooldownStreak);
  if (streak > 0) snapshot.cooldownStreak = Math.floor(streak);
  if (decision.allowed) return snapshot;

  const reason = decision.reason;
  const retryAt = finitePositive(decision.retryAt);
  const nextAllowedAt = finitePositive(decision.nextAllowedAt);
  if (reason === DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT && retryAt > 0) {
    snapshot.probeInFlightUntil = retryAt;
  }
  if (BUCKET_LEVEL_CLOUD_REASONS.includes(reason ?? '')) {
    const bucketSnapshot: Drive115GateMergeBucketSnapshot = {};
    if (retryAt > 0) bucketSnapshot.retryAt = Math.max(retryAt, nextAllowedAt);
    if (nextAllowedAt > 0) bucketSnapshot.nextAllowedAt = nextAllowedAt;
    if (bucketSnapshot.retryAt !== undefined || bucketSnapshot.nextAllowedAt !== undefined) {
      snapshot.buckets = { [bucket]: bucketSnapshot };
    }
  }
  return snapshot;
}

// -------------------------------------------------------------------------
// 单例与 Cloud 端口注入
// -------------------------------------------------------------------------

let sharedGateService: Drive115GateService | null = null;
let sharedCloudPort: Drive115GateCloudPort | null = null;

/** 后台单例：页面/内容脚本经消息进入，后台内部代码直接调用 */
export function getDrive115GateService(): Drive115GateService {
  if (!sharedGateService) {
    sharedGateService = new Drive115GateService({ cloud: sharedCloudPort });
  }
  return sharedGateService;
}

/**
 * E4 注入 Cloud 端口（bootstrap/连接状态变化时调用）；传 null 清除并回到纯本地闸门。
 * 入口层（drive115GateMessageRouter）会在处理消息前确保调用方已注入端口。
 */
export function setDrive115GateCloudPort(port: Drive115GateCloudPort | null): void {
  sharedCloudPort = port;
  if (sharedGateService) sharedGateService.setCloudPort(port);
}

/** 单测专用：重置单例（生产代码不要调用） */
export function resetDrive115GateServiceForTests(options?: Drive115GateServiceOptions): void {
  sharedCloudPort = options?.cloud ?? null;
  sharedGateService = options ? new Drive115GateService(options) : null;
}

/** 工厂（单测/嵌入使用） */
export function createDrive115GateService(options: Drive115GateServiceOptions = {}): Drive115GateService {
  return new Drive115GateService(options);
}
