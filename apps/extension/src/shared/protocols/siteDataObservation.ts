/**
 * @file siteDataObservation.ts
 * @description 3.0 新域观察链本地态（母本§4.1/§4.3/§4.5，4a §1.2.2/§1.2.3/§1.2.4）：
 * observationId/observationSignature 规范计算 + 本地流/槽状态机（seq 连续、head 投影、队尾去重、参与模式）。
 * 纯函数层，无 chrome 依赖；持久化在 platform/storage/siteDataDatabase.ts。
 */
import { jcsCanonicalBytes, sha256Hex, type JcsValue } from '@javdb/sync-protocol';
import { SiteDataPartitionError, type SiteDataLogicalKey, makeSiteDataLogicalKey } from './siteDataPartition';

/** observationId 数组头标签（4a §1.2.2，4a-new；母本只定「规范数组散列」）。 */
const OBSERVATION_ID_LABEL = 'observation-id';

/** observationId = lowercaseHex(SHA256(JCS(["observation-id",1,streamId,sourceSlot,sampleSeq])))。 */
export function siteDataObservationId(streamId: string, sourceSlot: readonly JcsValue[], sampleSeq: number): string {
  if (!streamId) throw new SiteDataPartitionError('stream-id', 'streamId required');
  if (!Number.isInteger(sampleSeq) || sampleSeq < 1) {
    throw new SiteDataPartitionError('sample-seq', `sampleSeq must be a positive integer, got ${sampleSeq}`);
  }
  return sha256Hex(jcsCanonicalBytes([OBSERVATION_ID_LABEL, 1, streamId, sourceSlot as JcsValue, sampleSeq]));
}

/**
 * observationSignature = [CandidateKey, proofFingerprint|null]（派生量，不上 wire，母本§4.1.1/4a §1.2.2）。
 * 同 signature 重复 = noop/本地节流：不分配 seq、不生成待发项。
 */
export function siteDataObservationSignature(
  sourceSlot: readonly JcsValue[],
  coverage: 'complete' | 'partial',
  valueFingerprint: string,
  proofFingerprint: string | null,
): string {
  const candidateKey = makeSiteDataLogicalKey('candidate', [sourceSlot as JcsValue, coverage, valueFingerprint]);
  const signature: JcsValue = [[candidateKey.label, 1, ...candidateKey.members], proofFingerprint];
  return sha256Hex(jcsCanonicalBytes(signature));
}

export interface SiteDataParticipationState {
  mode: 'active' | 'retired';
  /** 服务端 revision；本地 0 = 从未建立（首次 observe 的参与标记，母本§4.5）。 */
  revision: number;
}

export interface SiteDataObservationSlotState {
  streamId: string;
  /** SourceSlot 逻辑键数组（["field",1,siteRef,field,locale]）。 */
  sourceSlot: JcsValue[];
  /** 下一个待分配 seq（首条=1）。 */
  nextSampleSeq: number;
  /** 已接受链头（=head 的 latestObservation，含 partial）。 */
  headObservationId: string | null;
  /** head 的 sampleSeq（与 latest 一致，4a §1.2.3 冗余核对位）。 */
  headSampleSeq: number;
  /** 最近有效 complete；partial 不覆盖；从未 complete 为 null（母本§4.3）。 */
  lastCompleteObservationId: string | null;
  participation: SiteDataParticipationState | null;
  /**
   * 队尾（head）事件的 observationSignature；仅与**连续**队尾同 signature 才 noop（母本§4.1.1/§4.4：
   * A 已 ACK、B 待发时新 A 必须成为 B 之后的新事件，不能因历史出现过同值就丢弃 A→B→A）。
   */
  tailSignature: string | null;
}

/** 创建新的槽状态（首条事件前）。 */
export function newObservationSlotState(streamId: string, sourceSlot: readonly JcsValue[]): SiteDataObservationSlotState {
  return {
    streamId,
    sourceSlot: [...sourceSlot] as JcsValue[],
    nextSampleSeq: 1,
    headObservationId: null,
    headSampleSeq: 0,
    lastCompleteObservationId: null,
    participation: null,
    tailSignature: null,
  };
}

export interface SiteDataObservationInput {
  coverage: 'complete' | 'partial';
  /** 64-hex，服务端重算核对。 */
  valueFingerprint: string;
  /** 仅 code 观察携带；非 code 字段禁带（null=无证明）。 */
  proofFingerprint?: string | null;
}

export type SiteDataObservationResult =
  | { status: 'noop'; reason: 'duplicate-signature'; observationId: string }
  | {
      status: 'appended';
      sampleSeq: number;
      observationId: string;
      /** 首条必须 null；之后为已接受前驱（母本§4.2）。 */
      previousObservationId: string | null;
      /** 0 仅用于该 stream/slot 首次建立标记（母本§4.5）。 */
      participationRevision: number;
      head: { latestObservationId: string; lastCompleteObservationId: string | null; sampleSeq: number };
    };

/**
 * 本地追加一条观察（单写者状态机）：
 * - 与**队尾**（head 事件）同 signature → noop（不分配 seq，母本§4.1.1/§4.4）；
 *   A 已接受、B 已追加时新 A 不与 B 同签名 → 成为 B 之后的新事件（不丢 A→B→A）
 * - retired 槽拒绝新 observe（母本§4.5，服务端对应 409 site-data-stream-retired）
 * - partial 推进 latest 不覆盖 lastComplete；complete 更新完整基线（母本§4.3）
 * 注意：「持久 outbox 队尾（含未 ACK）」的比较基准在出站入队层执行（无待发项才看已确认 head，母本§4.4）。
 */
export function appendLocalObservation(state: SiteDataObservationSlotState, input: SiteDataObservationInput): SiteDataObservationResult {
  if (state.participation?.mode === 'retired') {
    throw new SiteDataPartitionError('stream-retired', 'observation rejected on retired stream/slot');
  }
  const signatureHex = siteDataObservationSignature(state.sourceSlot, input.coverage, input.valueFingerprint, input.proofFingerprint ?? null);
  if (state.tailSignature === signatureHex) {
    return { status: 'noop', reason: 'duplicate-signature', observationId: state.headObservationId ?? '' };
  }

  const sampleSeq = state.nextSampleSeq;
  const previousObservationId = state.headObservationId;
  if (sampleSeq > 1 && previousObservationId === null) {
    throw new SiteDataPartitionError('observation-gap', `chain broken: seq ${sampleSeq} has no accepted predecessor`);
  }
  const participationRevision = state.participation?.revision ?? 0;
  const observationId = siteDataObservationId(state.streamId, state.sourceSlot, sampleSeq);

  state.nextSampleSeq = sampleSeq + 1;
  state.headObservationId = observationId;
  state.headSampleSeq = sampleSeq;
  if (input.coverage === 'complete') state.lastCompleteObservationId = observationId;
  state.tailSignature = signatureHex;
  return {
    status: 'appended',
    sampleSeq,
    observationId,
    previousObservationId,
    participationRevision,
    head: {
      latestObservationId: observationId,
      lastCompleteObservationId: state.lastCompleteObservationId,
      sampleSeq,
    },
  };
}

/** 参与模式本地更新：mode 不变且 revision 已知 → 原样；mode 变化/首次建立记录服务端 revision（母本§4.5）。 */
export function updateLocalParticipation(state: SiteDataObservationSlotState, mode: 'active' | 'retired', revision: number): boolean {
  if (state.participation && state.participation.mode === mode && state.participation.revision === revision) return false;
  state.participation = { mode, revision: Math.max(0, revision) };
  return true;
}

/** head 投影读取（latest/lastComplete/sampleSeq 一致，母本§4.3）。 */
export function readLocalHeadProjection(state: SiteDataObservationSlotState): {
  latestObservation: string | null;
  lastCompleteObservation: string | null;
  sampleSeq: number;
  participationRevision: number;
} {
  return {
    latestObservation: state.headObservationId,
    lastCompleteObservation: state.lastCompleteObservationId,
    sampleSeq: state.headSampleSeq,
    participationRevision: state.participation?.revision ?? 0,
  };
}

/** 校验槽状态自洽（持久化读回后核对）：head 指针与 seq 一致、lastComplete 必在链内。 */
export function validateObservationSlotState(state: SiteDataObservationSlotState): void {
  if (!state.streamId) throw new SiteDataPartitionError('stream-id', 'streamId required');
  if (state.nextSampleSeq < 1) throw new SiteDataPartitionError('sample-seq', 'nextSampleSeq must be >= 1');
  if (state.headSampleSeq > 0) {
    if (state.headObservationId !== siteDataObservationId(state.streamId, state.sourceSlot, state.headSampleSeq)) {
      throw new SiteDataPartitionError('head-mismatch', 'headObservationId does not match headSampleSeq');
    }
    if (state.nextSampleSeq !== state.headSampleSeq + 1) {
      throw new SiteDataPartitionError('sample-seq', 'nextSampleSeq must follow headSampleSeq');
    }
  } else if (state.headObservationId !== null || state.lastCompleteObservationId !== null) {
    throw new SiteDataPartitionError('head-mismatch', 'empty chain cannot carry observation references');
  }
}

export type { SiteDataLogicalKey };
