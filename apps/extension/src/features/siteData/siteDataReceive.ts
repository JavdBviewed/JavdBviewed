/**
 * @file siteDataReceive.ts
 * @description 3.0 新域接收层五规则（母本§7.2.1，4a §1.2/§6）：适用于 mutation ACK 与 changes 的共同接收层，
 * 不新增端点/操作。版本比较只在同一 instance/account/epoch（同一本地分区）+ 同 record kind + 规范 key 内，
 * 以服务端 revision 为准；本地确认记录之外的任何客户端时间/到达顺序/提交水位不参与裁决。
 *
 * 五规则（本地确认记录 vs 收到完整记录）：
 *  1. 本地无 → 全部校验通过后保存（已有的墓碑/版本围栏本身是本地确认记录，按规则 2/4/5 参与比较，
 *     不可因站点未渲染而丢弃）；
 *  2. 收到 revision 更高 → 保存完整服务端记录；本地未确认意图留在独立 outbox/overlay，永不合并进确认正文；
 *  3. 同 revision + 规范正文一致 → 幂等，不改记录/participation/head，可确认原 action；
 *  4. 收到 revision 更低 → 不写回该 key 的 record/mode/head、不回滚本地确认流进度；有效回执仍可确认原 action；
 *  5. 同 revision 但规范正文不同 → 本地完整性错误 site-data-record-integrity，整批拒绝（无 LWW、无按 key 忽略）。
 *
 * 规范正文（canonical body）= 完整服务端记录信封的 JCS 编码（kind/key/revision/deleted/payload）：
 * 不含 action 应答包装、水位、本地缓存字段与 pending 投影；对象成员序/空白差异编码后消失，
 * 真实字段值/墓碑/participation-mode 差异保留。墓碑 wire 响应信封 payload=null，本地已存墓碑保留原 payload，
 * 比较时对双方墓碑统一按 payload=null 归一（真实字段值差异仍被检出）。
 *
 * 整批原子性（提交范围：记录更新 + 回执确认 + outbox 状态单事务，任一失败整体回滚）由 DB 层
 * receiveSiteDataResponseRecords 执行；本模块只产出逐记录处置（纯函数，可先于写入完成全部预检）。
 */
import { jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';
import {
  SiteDataPartitionError,
  makeSiteDataLogicalKey,
  makeSiteDataObservationKey,
  type SiteDataLogicalKey,
  type SiteDataRecord,
} from '../../shared/protocols/siteDataPartition';
import { SITE_DATA_CONTROL_OPS, isHex64, type SiteDataValidatedResponse } from './siteDataOperations';
import type { SiteDataObservationSlotState } from '../../shared/protocols/siteDataObservation';

/**
 * 本地完整性错误标识（LOCAL，母本§7.2.1 规则 5）：同 revision 不同规范正文。
 * 不是服务端 HTTP 码；抛出即整批拒绝、零写入，错误元数据另行记录但不得谎报同步成功。
 */
export class SiteDataReceiveError extends Error {
  constructor(message: string) {
    super(`site-data-record-integrity: ${message}`);
    this.name = 'SiteDataReceiveError';
  }
}

// ---------------------------------------------------------------------------
// 10 kind → 键族映射（4a §1.1/§1.2；source-observation 键 = observationId 字符串）
// ---------------------------------------------------------------------------

/** kind → 数组键标签。source-observation 单独处理（字符串键）。 */
const KIND_KEY_LABELS: Record<string, string> = {
  'source-candidate': 'candidate',
  'source-head': 'source-head',
  'source-participation': 'source-participation',
  'site-anchor': 'site',
  'binding-suggestion': 'suggestion',
  'binding-decision': 'decision',
  'subscription': 'subscription',
  'discovery-edge': 'discovery',
  'discovery-state': 'discovery-state',
};

export interface SiteDataLocalRecordKey {
  logical: SiteDataLogicalKey;
  keyHex: string;
}

/**
 * 收到记录的键形式 → 本地唯一键位。
 * kind 与键族不匹配 / 成员数与字面不符 = 记录 schema 违规（母本：schema 先拒，不做 strip-then-compare 掩盖）。
 */
export function siteDataKeyForReceivedRecord(kind: string, key: unknown): SiteDataLocalRecordKey {
  if (kind === 'source-observation') {
    if (typeof key !== 'string' || !isHex64(key)) {
      throw new SiteDataPartitionError('record-schema', 'source-observation key must be an observationId (64-hex string)');
    }
    const logical = makeSiteDataObservationKey(key);
    return { logical, keyHex: logical.keyHex };
  }
  const label = KIND_KEY_LABELS[kind];
  if (!label) {
    throw new SiteDataPartitionError('record-schema', `no logical key family for record kind: ${String(kind)}`);
  }
  if (!Array.isArray(key) || key.length < 3 || key[0] !== label || key[1] !== 1) {
    throw new SiteDataPartitionError('record-schema', `record kind ${kind} requires key ["${label}",1,...]`);
  }
  let logical: SiteDataLogicalKey;
  try {
    logical = makeSiteDataLogicalKey(label, key.slice(2));
  } catch (e) {
    // 成员数/字面约束违规 = 记录 schema 违规（母本：schema 先拒，统一 receive 层错误族）。
    if (e instanceof SiteDataPartitionError) {
      throw new SiteDataPartitionError('record-schema', `record kind ${kind} key members invalid: ${e.message}`);
    }
    throw e;
  }
  return { logical, keyHex: logical.keyHex };
}

// ---------------------------------------------------------------------------
// 逐记录五规则（纯函数）
// ---------------------------------------------------------------------------

export type SiteDataRecordDisposition =
  /** 规则 1（本地无）或规则 2（更高 revision）：写入完整服务端记录。 */
  | { status: 'save'; record: SiteDataRecord }
  /** 规则 3：同 revision 且规范正文一致 → 幂等。 */
  | { status: 'idempotent' }
  /** 规则 4：收到 revision 更低 → 跳过（非错误）。 */
  | { status: 'skipped-lower' };

/**
 * 规范正文 = 完整服务端记录信封的 JCS 编码（kind/key/revision/deleted/payload）。
 * 墓碑双方统一 payload=null 归一（wire 响应本就 null；本地墓碑保留原值）。
 */
export function siteDataCanonicalBody(wire: {
  kind: string;
  key: unknown;
  revision: number;
  deleted: boolean;
  payload: unknown;
}): string {
  return jcsCanonicalize({
    kind: wire.kind,
    key: wire.key,
    revision: wire.revision,
    deleted: wire.deleted,
    payload: wire.deleted ? null : wire.payload,
  } as JcsValue);
}

/** 本地已存记录 → 同形状 wire 视图（键还原为传输形式；墓碑 payload=null 归一）。 */
function localWireView(local: SiteDataRecord): { kind: string; key: unknown; revision: number; deleted: boolean; payload: unknown } {
  return {
    kind: local.kind,
    key: local.kind === 'source-observation'
      ? local.key.members[0]
      : [local.key.label, 1, ...local.key.members],
    revision: local.revision,
    deleted: local.deleted,
    payload: local.deleted ? null : local.payload,
  };
}

/**
 * 对单个收到记录执行五规则判定（纯函数；整批原子提交在 DB 层同事务执行）。
 * @param local 同一 kind+key 的本地确认记录（undefined = 未建立；墓碑/围栏是本地确认记录，不会「不算有」）。
 * @throws SiteDataReceiveError 规则 5：同 revision 但规范正文不同（整批拒绝）。
 * @throws SiteDataPartitionError 记录 schema 违规（kind↔键族不符等，同样整批拒绝）。
 */
export function decideSiteDataRecord(wire: {
  kind: string;
  key: unknown;
  revision: number;
  deleted: boolean;
  payload: unknown;
}, local: SiteDataRecord | undefined, now: number): SiteDataRecordDisposition {
  const { logical } = siteDataKeyForReceivedRecord(wire.kind, wire.key);
  if (local) {
    if (local.kind !== wire.kind) {
      // 同键位换 kind = 正文/身份级冲突：按同 revision 不同正文的完整性错误整批拒绝（无 LWW）。
      throw new SiteDataReceiveError(`record kind changed for same key: ${local.kind} → ${wire.kind}`);
    }
    if (local.revision === wire.revision) {
      // 规则 3 / 规则 5：同 revision → 规范正文必须一致。
      if (siteDataCanonicalBody(wire) === siteDataCanonicalBody(localWireView(local))) {
        return { status: 'idempotent' };
      }
      throw new SiteDataReceiveError(
        `same revision ${wire.revision} with different canonical body for kind=${wire.kind} key=${local.key.keyHex}`,
      );
    }
    if (wire.revision <= local.revision) {
      // 规则 4：更低 → 不写回该 key 的 record/mode/head、不回滚本地确认流进度（非错误）。
      return { status: 'skipped-lower' };
    }
  }
  // 规则 1（本地无）/ 规则 2（更高 revision）：保存完整服务端记录。
  // 本地未确认意图（outbox pending/overlay）不在此合并进确认正文（规则 2）。
  return {
    status: 'save',
    record: {
      schemaVersion: 1,
      kind: wire.kind as SiteDataRecord['kind'],
      key: logical,
      revision: wire.revision,
      deleted: wire.deleted,
      payload: (wire.deleted ? null : wire.payload) as JcsValue | null,
      updatedAt: now,
    },
  };
}

// ---------------------------------------------------------------------------
// source-participation 记录 → 槽参与模式同步（同事务内应用到观察槽）
// ---------------------------------------------------------------------------

export interface SiteDataParticipationUpdate {
  streamId: string;
  sourceSlot: JcsValue[];
  mode: 'active' | 'retired';
  revision: number;
}

/**
 * 解析 source-participation 记录到参与模式更新（key=["source-participation",1,streamId,sourceSlot]）。
 * mode 必须 active/retired（§1.2.4 闭集）；墓碑 participation 首版不产生（退役是 mode 变化不是删除），
 * payload 缺失/不符即 schema 拒绝。
 */
export function participationUpdateFromWire(wire: { kind: string; key: unknown; deleted: boolean; revision: number; payload: unknown }): SiteDataParticipationUpdate | null {
  if (wire.kind !== 'source-participation') return null;
  if (wire.deleted) {
    throw new SiteDataPartitionError('record-schema', 'source-participation tombstone is not produced in v1 (mode change, not delete)');
  }
  if (!Array.isArray(wire.key) || wire.key[0] !== 'source-participation' || wire.key[1] !== 1 || wire.key.length !== 4) {
    throw new SiteDataPartitionError('record-schema', 'source-participation key must be ["source-participation",1,streamId,sourceSlot]');
  }
  const streamId = wire.key[2];
  const sourceSlot = wire.key[3];
  if (typeof streamId !== 'string' || !Array.isArray(sourceSlot) || sourceSlot[0] !== 'field') {
    throw new SiteDataPartitionError('record-schema', 'source-participation key members must be streamId string + SourceSlot array');
  }
  const payload = wire.payload as { mode?: unknown } | null | undefined;
  if (typeof wire.payload !== 'object' || wire.payload === null || Array.isArray(wire.payload)
    || (payload?.mode !== 'active' && payload?.mode !== 'retired')) {
    throw new SiteDataPartitionError('record-schema', 'source-participation payload.mode must be active/retired');
  }
  return { streamId, sourceSlot: sourceSlot as JcsValue[], mode: payload.mode, revision: wire.revision };
}

// ---------------------------------------------------------------------------
// 批量判定：mutation ACK（含首次 ACK 围栏）与 changes 页共用
// ---------------------------------------------------------------------------

export interface SiteDataReceiveRecordsInput {
  /** 收到并过严格 JSON/schema/预算校验后的完整记录（wire 形状）。 */
  records: { kind: string; key: unknown; revision: number; deleted: boolean; payload: unknown }[];
  /** 本地当前确认记录，按 keyHex 索引（DB 层同一事务内读取，防网络到达期间读到过期版本）。 */
  locals: Map<string, SiteDataRecord>;
  /** 本地观察槽，按 "streamId\u0000slotJcs" 索引（participation 模式应用 + 首次 ACK 围栏）。 */
  slots?: Map<string, SiteDataObservationSlotState>;
  /**
   * 首次 ACK 围栏上下文（母本§4.5/§7.2.1「首次ACK与未封装事件」）：
   * 请求含 observe 且 participationRevision=0（该 stream/slot 首次建立参与），且响应含该 stream/slot 的
   * participation 记录时设置。执行 §4.5 首次未封装事件关联前，须在本同一事务核：
   * 本地当前确认 participation 仍是该创建的 active rev1、无已知更高控制版本、无 retire 围栏、
   * 无 pending 控制 action、仍是原身份/epoch/创建链（身份/epoch=分区本身已隔离；创建链=键内 streamId）。
   * 只查回执自身 mode 不算数：changes 若已先行投递 retired rev2 / active rev3，旧未封装事件按原样隔离。
   */
  firstAck?: {
    streamId: string;
    sourceSlot: JcsValue[];
  };
  /** 本地当前分区 pending 控制 action 数（outbox kind=control 且 pending）。 */
  pendingControlActions?: number;
  now?: number;
}

export interface SiteDataReceiveResult {
  /** 与 records 同序的逐记录处置。 */
  dispositions: SiteDataRecordDisposition[];
  /** 本次接收确认的 participation 模式变更（同事务应用到观察槽）。 */
  participationUpdates: SiteDataParticipationUpdate[];
  /** 首次 ACK 围栏是否触发（触发 = 旧未封装事件须按原样隔离，不绑定 rev1 或更高版本、不改 seq/前驱）。 */
  firstAckFenced: boolean;
  /** 被跳过的低 revision 记录 keyHex（诊断用，非错误；整批其余检查仍须全部通过）。 */
  skippedLower: string[];
  idempotentCount: number;
  savedCount: number;
}

export function decideSiteDataReceive(input: SiteDataReceiveRecordsInput): SiteDataReceiveResult {
  const now = input.now ?? Date.now();
  const dispositions: SiteDataRecordDisposition[] = [];
  const participationUpdates: SiteDataParticipationUpdate[] = [];
  const skippedLower: string[] = [];
  let idempotentCount = 0;
  let savedCount = 0;

  // 本批次 participation（同页内的更高控制版本/retire 围栏也计入首次 ACK 检查）。
  const batchParticipation = new Map<string, SiteDataParticipationUpdate>();
  for (const wire of input.records) {
    if (wire.kind !== 'source-participation' || !Array.isArray(wire.key) || wire.key[0] !== 'source-participation') continue;
    const streamId = wire.key[2];
    const slot = wire.key[3];
    if (typeof streamId !== 'string' || !Array.isArray(slot)) continue;
    const update = participationUpdateFromWire(wire);
    if (update) batchParticipation.set(`${streamId}\u0000${jcsCanonicalize(update.sourceSlot)}`, update);
  }

  for (const wire of input.records) {
    const keyHex = siteDataKeyForReceivedRecord(wire.kind, wire.key).keyHex;
    const local = input.locals.get(keyHex);
    const disposition = decideSiteDataRecord(wire, local, now);
    dispositions.push(disposition);
    if (disposition.status === 'save') savedCount += 1;
    else if (disposition.status === 'idempotent') idempotentCount += 1;
    else skippedLower.push(keyHex);
  }

  // participation 模式应用：save / idempotent 都代表服务端确认了该 mode/revision（skipped-lower 不更新）。
  for (let i = 0; i < input.records.length; i++) {
    const wire = input.records[i];
    if (wire.kind !== 'source-participation') continue;
    if (dispositions[i]?.status === 'skipped-lower') continue;
    const update = participationUpdateFromWire(wire);
    if (update) participationUpdates.push(update);
  }

  // 首次 ACK 围栏（§7.2.1 同事务检查；身份/epoch 已由分区隔离，创建链由键内 streamId 固定）。
  let firstAckFenced = false;
  if (input.firstAck) {
    const { streamId, sourceSlot } = input.firstAck;
    const slotKey = `${streamId}\u0000${jcsCanonicalize(sourceSlot as JcsValue)}`;
    const localPartRecord = input.locals.get(participationKeyHex(streamId, sourceSlot));
    const localParticipationFenced = localPartRecord !== undefined
      && !(localPartRecord.deleted === false
        && localPartRecord.revision === 1
        && (localPartRecord.payload as { mode?: unknown } | null)?.mode === 'active');
    const batchPart = batchParticipation.get(slotKey);
    firstAckFenced =
      localParticipationFenced
      || (batchPart?.revision ?? 0) > 1
      || batchPart?.mode === 'retired'
      || (input.pendingControlActions ?? 0) > 0;
  }

  return {
    dispositions,
    participationUpdates,
    firstAckFenced,
    skippedLower,
    idempotentCount,
    savedCount,
  };
}

/** source-participation 记录键 hex（围栏检查用）。 */
function participationKeyHex(streamId: string, sourceSlot: JcsValue[]): string {
  return siteDataKeyForReceivedRecord('source-participation', ['source-participation', 1, streamId, sourceSlot]).keyHex;
}

// ---------------------------------------------------------------------------
// mutation ACK 的完整接收判定（五规则 + 首次 ACK 围栏，从校验后的应答 + 原请求 op 推导）
// ---------------------------------------------------------------------------

export interface SiteDataAckReceiveContext {
  /** slice 4 校验后的成功应答（actionId/epoch/schema 已核对）。 */
  response: SiteDataValidatedResponse;
  /** 原请求 operations（解析自 outbox requestJson；首次 ACK 围栏判定用）。 */
  operations: Record<string, unknown>[];
  /** 本地当前确认记录（同事务读取）。 */
  locals: Map<string, SiteDataRecord>;
  /** 本地观察槽（同事务读取）。 */
  slots?: Map<string, SiteDataObservationSlotState>;
  /** 本地当前分区 pending 控制 action 数。 */
  pendingControlActions?: number;
  now?: number;
}

/**
 * mutation ACK 接收判定。noop 应答 records 可为空，也可携带完整规范记录（4a §1.4 L191）：
 * 携带时逐条走五规则处置（同 revision 正文一致 → 幂等，规则 3），空 records → 空处置（幂等确认原 action）。
 * 首次 ACK = 请求含 observe 且 participationRevision=0（母本§4.5 首次建立参与标记），
 * 且响应 records 含同 stream/slot 的 participation 记录。
 */
export function decideSiteDataAckReceive(ctx: SiteDataAckReceiveContext): SiteDataReceiveResult {
  let firstAck: SiteDataReceiveRecordsInput['firstAck'];
  if (ctx.response.status === 'accepted') {
    const observe = ctx.operations.find(op => op['op'] === 'observe' && op['participationRevision'] === 0);
    if (observe && Array.isArray(observe['sourceSlot']) && typeof observe['streamId'] === 'string') {
      const streamId = observe['streamId'] as string;
      const sourceSlot = observe['sourceSlot'] as JcsValue[];
      const responseHasParticipation = ctx.response.records.some(rec =>
        rec['kind'] === 'source-participation'
        && Array.isArray(rec['key'])
        && rec['key'][0] === 'source-participation'
        && rec['key'][2] === streamId
        && jcsCanonicalize(rec['key'][3] as JcsValue) === jcsCanonicalize(sourceSlot),
      );
      if (responseHasParticipation) {
        firstAck = { streamId, sourceSlot };
      }
    }
  }
  return decideSiteDataReceive({
    records: ctx.response.records.map(rec => ({
      kind: String(rec['kind']),
      key: rec['key'],
      revision: Number(rec['revision']),
      deleted: Boolean(rec['deleted']),
      payload: rec['payload'],
    })),
    locals: ctx.locals,
    slots: ctx.slots,
    firstAck,
    pendingControlActions: ctx.pendingControlActions,
    now: ctx.now,
  });
}

// ---------------------------------------------------------------------------
// 控制 op 识别（围栏「无 pending 控制 action」统计复用出站闭集）
// ---------------------------------------------------------------------------

/** 请求 operations 是否含控制 op（4a §1.3 控制集 8 op）。 */
export function isSiteDataControlRequest(operations: readonly Record<string, unknown>[]): boolean {
  return operations.some(op => SITE_DATA_CONTROL_OPS.has(String(op['op'] ?? '')));
}

/** 观察槽索引键（与 DB 层一致："streamId\u0000slotJcs"）。 */
export function siteDataSlotMapKey(streamId: string, sourceSlot: readonly JcsValue[]): string {
  return `${streamId}\u0000${jcsCanonicalize(sourceSlot as JcsValue)}`;
}
