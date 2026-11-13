/**
 * @file siteDataMutation.ts
 * @description 3.0 新域 mutation 出站编排（4a §1.3/§1.4/§3.3/§4.3，母本§3/§7.2/§7.4）：
 * - 可注入 transport（无真实网络，参考 W3 nativeFavoriteWrite fetchImpl 模式）；
 * - 非 observe 动作：信封构建 → 容量池分类 → outbox 原子入队 → 顺序泵发送；
 * - observe：槽状态推进与 outbox 入队同事务（母本§4.4 队尾去重/seq 原子落盘）；
 * - ACK 分类：持久化回执（成功/noop/终态冲突）移除待发；条件性拒绝保留待发退避重试；
 *   结果不明先重试原 actionId+原正文（母本§7.2 幂等）；
 * - 应答先过严格 JSON 层（slice 1 strictParse，4a §2.1.1 次序：raw→UTF-8→strict token→schema→JCS）。
 */
import { jcsCanonicalize, strictParse, type JcsValue } from '@javdb/sync-protocol';
import { newObservationSlotState, appendLocalObservation } from '../../shared/protocols/siteDataObservation';
import type { SiteDataPrecondition } from './siteDataOperations';
import type { SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import {
  buildSiteDataMutation,
  classifySiteDataActionKind,
  shouldOmitProofFields,
  validateSiteDataErrorResponse,
  validateSiteDataSuccessResponse,
  SiteDataMutationError,
  SITE_DATA_MAX_RESPONSE_BYTES,
} from './siteDataOperations';
import * as db from '../../platform/storage/siteDataDatabase';

// ---------------------------------------------------------------------------
// transport（可注入；测试用内存实现，生产接 fetch）
// ---------------------------------------------------------------------------

export interface SiteDataTransportResponse {
  status: number;
  bodyBytes: Uint8Array;
  /** 网络层结果不明（超时/断连）；上层按「结果不明→重试原 actionId」处理（母本§7.2）。 */
  outcomeUnknown?: boolean;
}

export interface SiteDataTransport {
  postTransactions(url: string, requestJson: string): Promise<SiteDataTransportResponse>;
}

export function buildTransactionsUrl(canonicalCloudUrl: string): string {
  return `${canonicalCloudUrl.replace(/\/+$/, '')}/v1/site-data/transactions`;
}

// ---------------------------------------------------------------------------
// 应答分类（4a §4.3 客户端行为列 + 母本§7.2 终态/条件性）
// ---------------------------------------------------------------------------

/** 终态回执（持久化后移除待发，不换 ID 重放）。 */
const TERMINAL_CONFLICT_CODES = new Set([
  'site-data-revision-conflict',
  'site-data-action-id-reused',
  'site-data-observation-fork',
  'site-data-stream-retired',
  'site-data-restore-required',
  'site-data-epoch-mismatch',
  'site-data-cursor-reset-required',
  'site-data-group-changed',
]);
/** 条件性拒绝（不锁回执：补前驱/能力就绪/重协商后重试原动作，母本§7.2）。 */
const RETRYABLE_CONDITIONAL_CODES = new Set([
  'site-data-observation-gap',
  'site-data-feature-not-supported',
  'site-data-registry-changed',
  'site-data-capacity-exceeded',
]);

export type SiteDataSendOutcome =
  | { status: 'acked'; receipt: unknown; changeSeq: number; noop: boolean }
  | { status: 'retryable'; code: string; reason?: string; details?: unknown }
  | { status: 'terminal'; code: string; details?: unknown }
  | { status: 'auth'; code: string; details?: unknown }
  | { status: 'outcome-unknown' }
  | { status: 'client-error'; code: string; message: string };

function bytesToUtf8(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * 应答解析与分类（先严格 JSON 层，再 schema 层）：
 * - 2xx：成功应答键名校验（r1.8-frozen）；
 * - 401：既有鉴权码 → auth（最多受身份约束重试，母本§6）；
 * - 403：设备撤销 → auth（不再提交该设备新操作，不删账号订阅）；
 * - 4xx/5xx：错误形状 {message:<code>} → 终态/条件性/不可用分类；
 * - 字节/节点超限（>2MiB 或 strict 限额）→ retryable site-data-capacity-exceeded 语义（保留待发）。
 */
export function classifySiteDataResponse(res: SiteDataTransportResponse, expectedActionId: string): SiteDataSendOutcome {
  if (res.outcomeUnknown) return { status: 'outcome-unknown' };
  if (res.bodyBytes.length > SITE_DATA_MAX_RESPONSE_BYTES) {
    return { status: 'retryable', code: 'site-data-capacity-exceeded', reason: 'response over 2MiB; keep pending and back off' };
  }
  let parsed: { value?: JcsValue; stats: { bytes: number; depth: number; nodes: number } };
  try {
    parsed = strictParse(res.bodyBytes, { maxDepth: 32, maxNodes: 65536, maxBytes: SITE_DATA_MAX_RESPONSE_BYTES });
  } catch (e) {
    const code = e instanceof Error && e.message ? String(e.message) : 'strict-json';
    return { status: 'retryable', code: 'site-data-capacity-exceeded', reason: `response strict-json fail: ${code}` };
  }
  const body = parsed.value;
  if (res.status >= 200 && res.status < 300) {
    try {
      const validated = validateSiteDataSuccessResponse(body, expectedActionId);
      return { status: 'acked', receipt: validated, changeSeq: validated.changeSeq, noop: validated.status === 'noop' };
    } catch (e) {
      if (e instanceof SiteDataMutationError && e.code === 'action-id-mismatch') {
        // 回执 actionId 不符：隔离（不换 ID 重放，母本§7.2）。
        return { status: 'terminal', code: 'site-data-action-id-reused', details: e.message };
      }
      return { status: 'retryable', code: 'site-data-capacity-exceeded', reason: `success response invalid: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  if (res.status === 401) {
    let details: unknown;
    try { details = validateSiteDataErrorResponse(body); } catch { details = { code: 'auth', message: bytesToUtf8(res.bodyBytes).slice(0, 256) }; }
    return { status: 'auth', code: 'site-data-auth-failed', details };
  }
  if (res.status === 403) {
    let details: unknown;
    try { details = validateSiteDataErrorResponse(body); } catch { details = { code: 'auth', message: bytesToUtf8(res.bodyBytes).slice(0, 256) }; }
    return { status: 'auth', code: 'site-data-device-revoked', details };
  }
  let error: ReturnType<typeof validateSiteDataErrorResponse>;
  try {
    error = validateSiteDataErrorResponse(body);
  } catch (e) {
    return { status: 'retryable', code: 'site-data-capacity-exceeded', reason: `error response invalid shape: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (TERMINAL_CONFLICT_CODES.has(error.code)) {
    return { status: 'terminal', code: error.code, details: { operationIndex: error.operationIndex, field: error.field, reason: error.reason, conflictCount: error.conflictCount, currentVersions: error.currentVersions, more: error.more } };
  }
  if (RETRYABLE_CONDITIONAL_CODES.has(error.code) || res.status === 409 || res.status === 413 || res.status === 422 || res.status === 429 || res.status === 503) {
    return { status: 'retryable', code: error.code, reason: error.reason, details: { operationIndex: error.operationIndex, field: error.field, more: error.more } };
  }
  // 400/404/410/422 其余：本地零写语义已由发送前校验覆盖；服务端仍拒绝 → 按条件性保留待发（不自动拆）。
  return { status: 'retryable', code: error.code, reason: error.reason };
}

// ---------------------------------------------------------------------------
// 出站编排
// ---------------------------------------------------------------------------

export interface SiteDataMutationOptions {
  /** 退避等待（测试可注入 no-op）。 */
  sleep?: (ms: number) => Promise<void>;
  /** 最大退避毫秒。 */
  maxBackoffMs?: number;
  /**
   * ACK 确认钩子（slice 5 接收层）：acked/terminal 确认时按母本§7.2.1 提交范围
   * （记录更新 + 回执 + outbox 移除 单事务）执行；缺省 = 独立持久化回执 + 移除待发（旧行为）。
   * 钩子抛错 → 该 action 保留待发（零半写语义），按 retryable 退避继续。
   */
  onAcked?: (actionId: string, requestJson: string, outcome: SiteDataSendOutcome) => Promise<void>;
}

export class SiteDataMutationSender {
  private url: string;
  private consecutiveFailures = 0;
  private authBlocked = false;

  constructor(
    private endpoint: SiteDataCloudEndpoint,
    private transport: SiteDataTransport,
    private options: SiteDataMutationOptions = {},
  ) {
    this.url = buildTransactionsUrl(endpoint.canonicalCloudUrl);
  }

  /** 设备撤销/鉴权失败后：停止提交该设备新操作（不删账号订阅，4a §4.3）。 */
  get blocked(): boolean {
    return this.authBlocked;
  }

  private async sleep(ms: number): Promise<void> {
    const fn = this.options.sleep ?? ((m: number) => new Promise<void>(r => setTimeout(r, m)));
    await fn(ms);
  }

  private nextBackoffMs(): number {
    const max = this.options.maxBackoffMs ?? 30000;
    return Math.min(max, 500 * 2 ** this.consecutiveFailures);
  }

  /**
   * 非 observe 动作：构建信封（含全部客户端预检）→ 容量池分类 → outbox 入队。
   * 返回 {actionId, seq}；容量不足抛 SiteDataPartitionError('outbox-capacity')（零半写）。
   */
  async enqueueAction(
    operations: Record<string, unknown>[],
    preconditions: SiteDataPrecondition[] = [],
    capabilities: string[] = [],
  ): Promise<{ actionId: string; seq: number; kind: 'normal' | 'control' }> {
    const envelope = buildSiteDataMutation(this.endpoint.datasetEpoch, operations, preconditions, { capabilities });
    const kind = classifySiteDataActionKind(envelope.operations);
    const requestJson = jcsCanonicalize(envelope as unknown as JcsValue);
    const seq = await db.enqueueSiteDataAction(this.endpoint, {
      actionId: envelope.actionId,
      kind,
      requestJson,
      sizeBytes: new TextEncoder().encode(requestJson).length,
    });
    return { actionId: envelope.actionId, seq, kind };
  }

  /** 读某 actionId 的持久化回执（跨分区按 actionId，slice 2 storeSiteDataReceipt）。 */
  receiptFor(actionId: string): Promise<db.SiteDataReceiptRow | undefined> {
    return db.getSiteDataReceipt(this.endpoint, actionId);
  }

  /** 当前分区待发队列（FIFO，跨 epoch 计数但只泵当前分区归属；隔离队列不自动重放）。 */
  pendingActions() {
    return db.listSiteDataActions(this.endpoint, { includeIsolated: false });
  }

  /**
   * 顺序泵：逐条发送当前分区待发（FIFO）。
   * - acked/terminal → 持久化回执 + 移除待发（回执跨分区可读，母本§7.2）；
   * - retryable → 退避后继续（同一轮最多每动作一次，失败计数驱动指数退避）；
   * - outcome-unknown → 下一轮仍用原 actionId+原正文重试（母本§7.2 幂等）；
   * - auth(401/403) → 停止（不再提交该设备新操作）。
   * 返回每条动作的处置结果，供上层（slice 5 接收层）消费回执/记录。
   */
  async pump(maxItems = 8): Promise<{ actionId: string; outcome: SiteDataSendOutcome }[]> {
    const results: { actionId: string; outcome: SiteDataSendOutcome }[] = [];
    if (this.authBlocked) return results;
    const rows = await db.listSiteDataActions(this.endpoint, { includeIsolated: false });
    for (const row of rows.slice(0, maxItems)) {
      if (this.authBlocked) break;
      const outcome = await this.sendOnce(row.requestJson, row.actionId);
      results.push({ actionId: row.actionId, outcome });
      if (outcome.status === 'acked') {
        await this.confirmOutcome(row, outcome);
      } else if (outcome.status === 'terminal') {
        await this.confirmOutcome(row, outcome);
      } else if (outcome.status === 'retryable') {
        // 首次失败 n=0 → 500ms；指数退避 500*2^n，封顶 maxBackoffMs（4a §4.3）
        await this.sleep(this.nextBackoffMs());
        this.consecutiveFailures += 1;
      } else if (outcome.status === 'outcome-unknown') {
        await this.sleep(this.nextBackoffMs());
        this.consecutiveFailures += 1;
      } else if (outcome.status === 'auth') {
        this.authBlocked = true;
      }
    }
    return results;
  }

  /**
   * ACK/terminal 确认（母本§7.2.1 提交范围）：
   * - 有 onAcked（slice 5 接收层）→ 单事务提交 记录更新 + 回执 + outbox 移除；
   *   钩子抛错 = 持久化失败 → 原 action 保留待发（不换 ID 重试），按失败退避；
   * - 无钩子 → 独立持久化回执 + 移除待发（slice 4 行为）。
   */
  private async confirmOutcome(row: { actionId: string; requestJson: string }, outcome: SiteDataSendOutcome): Promise<void> {
    if (this.options.onAcked) {
      try {
        await this.options.onAcked(row.actionId, row.requestJson, outcome);
      } catch {
        // 持久化失败：零半写，原 action 留在待发供只读诊断与回执复查（不换 actionId 重试）。
        await this.sleep(this.nextBackoffMs());
        this.consecutiveFailures += 1;
        return;
      }
    } else {
      await db.storeSiteDataReceipt(this.endpoint, row.actionId, outcome.status === 'acked' ? outcome.receipt : outcome);
      await db.removeSiteDataAction(this.endpoint, row.actionId);
    }
    this.consecutiveFailures = 0;
  }

  private async sendOnce(requestJson: string, actionId: string): Promise<SiteDataSendOutcome> {
    let res: SiteDataTransportResponse;
    try {
      res = await this.transport.postTransactions(this.url, requestJson);
    } catch (e) {
      // transport 抛错（断网/超时）= 结果不明：不改 ID、不换正文，退避后原样重试（母本§7.2）。
      return { status: 'outcome-unknown' };
    }
    return classifySiteDataResponse(res, actionId);
  }

  /**
   * observe 出站（母本§4.4）：先构建 observe op（sampleSeq/previousObservationId/participationRevision
   * 由本地槽状态填充），再与槽状态推进同事务入队。
   * - 队尾同 signature → 不分配 seq、不生成待发项（deduped）；
   * - outbox 超容量 → 整事务零半写（槽状态不持久化）。
   * capabilities 缺 identity-proof-facts/1 时 code 观察不带 identityFacts/proofFingerprint（4a §2.3）。
   */
  async enqueueObserve(input: {
    streamId: string;
    sourceSlot: readonly JcsValue[];
    coverage: 'complete' | 'partial';
    value: JcsValue;
    valueFingerprint: string;
    validationVersion: number;
    evidence: { kind: string; profile: string; identityFacts?: [string, string | boolean][] };
    proofFingerprint?: string | null;
    observedAt: number;
    sourceUpdatedAt?: number;
    capabilities?: string[];
  }): Promise<{ status: 'enqueued' | 'deduped'; actionId: string; sampleSeq: number; observationId: string }> {
    const op: Record<string, unknown> = {
      op: 'observe',
      streamId: input.streamId,
      sourceSlot: input.sourceSlot,
      candidate: {
        coverage: input.coverage,
        value: input.value,
        valueFingerprint: input.valueFingerprint,
        validationVersion: input.validationVersion,
        evidence: input.evidence,
      },
      observedAt: input.observedAt,
    };
    if (input.sourceUpdatedAt !== undefined) op['sourceUpdatedAt'] = input.sourceUpdatedAt;
    if (!shouldOmitProofFields(input.capabilities) && input.proofFingerprint) {
      op['candidate'] = { ...(op['candidate'] as Record<string, unknown>), proofFingerprint: input.proofFingerprint };
    } else if (input.proofFingerprint) {
      // 能力缺失：code 观察按普通字段走，不发 code 专用字段（4a §2.3 客户端行为）。
    }
    const capabilities = input.capabilities ?? [];
    const slotState = await db.getSiteDataObservationSlot(this.endpoint, input.streamId, input.sourceSlot);
    // 先用本地状态机推演（不持久化）：noop → 直接 deduped；appended → 原子入队（母本§4.4 同事务）。
    const simulated = slotState
      ? { ...slotState, sourceSlot: [...slotState.sourceSlot], participation: slotState.participation ? { ...slotState.participation } : null }
      : newObservationSlotState(input.streamId, input.sourceSlot as JcsValue[]);
    const preview = appendLocalObservation(simulated, { coverage: input.coverage, valueFingerprint: input.valueFingerprint, proofFingerprint: input.proofFingerprint ?? null });
    if (preview.status === 'noop') {
      // 队尾同 signature：不分配 seq、不生成待发项；actionId 回指承载该观察的待发项（母本§4.4 幂等）。
      const pending = await db.listSiteDataActions(this.endpoint, { includeIsolated: false });
      return {
        status: 'deduped',
        actionId: pending.length > 0 ? pending[pending.length - 1].actionId : '',
        sampleSeq: slotState?.headSampleSeq ?? 0,
        observationId: slotState?.headObservationId ?? '',
      };
    }
    op['sampleSeq'] = preview.sampleSeq;
    op['previousObservationId'] = preview.previousObservationId;
    op['participationRevision'] = preview.participationRevision;
    const envelope = buildSiteDataMutation(this.endpoint.datasetEpoch, [op], [], { capabilities });
    const requestJson = jcsCanonicalize(envelope as unknown as JcsValue);
    const outcome = await db.enqueueSiteDataObserve(this.endpoint, {
      streamId: input.streamId,
      sourceSlot: input.sourceSlot,
      coverage: input.coverage,
      valueFingerprint: input.valueFingerprint,
      proofFingerprint: input.proofFingerprint ?? null,
      envelope: { actionId: envelope.actionId, requestJson },
    });
    return { status: outcome.status, actionId: outcome.actionId, sampleSeq: outcome.sampleSeq, observationId: outcome.observationId };
  }
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

