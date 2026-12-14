/**
 * @file siteDataOperations.ts
 * @description 3.0 新域 mutation 出站（4a §1.3/§1.4/§2.3/§3.3/§4.3，母本§3/§4.2/§7.3）：
 * 13 op 精确字段闭集、precondition 归一排序去重、事务信封构建与客户端限额预检、
 * op→outbox 池（normal/control）分类。纯函数层，无 chrome/IDB 依赖；
 * 出站编排（入队/发送/回执）在 siteDataMutation.ts，持久化在 platform/storage/siteDataDatabase.ts。
 * 铁律：字段字面与 4a §1.3 表逐字一致；未知 op/未知字段按服务端 400 site-data-invalid-request 语义本地拒绝。
 */
import { jcsCanonicalBytes, jcsCanonicalize, valueFingerprint, type JcsValue } from '@javdb/sync-protocol';
import { SITE_DATA_RECORD_KINDS } from '../../shared/protocols/siteDataPartition';

// ---------------------------------------------------------------------------
// 限额（4a §1.5/§4.2 母本§7.1 已接受初始值）
// ---------------------------------------------------------------------------

export const SITE_DATA_MAX_OPERATIONS = 16;
export const SITE_DATA_MAX_ORDINARY_CONDITIONS = 32;
export const SITE_DATA_MAX_STATE_TARGETS = 64;
export const SITE_DATA_MAX_AFTER_IMAGES = 96;
export const SITE_DATA_MAX_REQUEST_BYTES = 1048576; // 1MiB 请求体
export const SITE_DATA_MAX_CONDITION_BLOCK_BYTES = 524288; // 512KiB 条件块
export const SITE_DATA_MAX_RESPONSE_BYTES = 2097152; // 2MiB 应答
export const SITE_DATA_MAX_CANDIDATE_REFS = 128; // propose-binding candidateRefs
export const SITE_DATA_MAX_IDENTITY_FACTS = 16;
export const SITE_DATA_MAX_IDENTITY_FACTS_BYTES = 4096;
export const SITE_DATA_IDENTITY_FACT_ID_MAX_BYTES = 64;
export const SITE_DATA_IDENTITY_FACT_VALUE_MAX_BYTES = 128;
/** 字段名（SourceSlot.field）UTF-8 上限，与云端 sitedata.KeyBytes=512 同口径（keys.go:180-182）。 */
export const SITE_DATA_MAX_FIELD_NAME_BYTES = 512;
export const SITE_DATA_DISPLAY_NAME_MAX_BYTES = 4096;
export const SITE_DATA_INTENT_MAX_BYTES = 256;

/** 13 op 精确闭集（4a §1.3 第一列，未知 op 整事务 400 site-data-invalid-request）。 */
export const SITE_DATA_MUTATION_OPS = [
  'observe',
  'ensure-anchor',
  'propose-binding',
  'decide-binding',
  'put-subscription',
  'ensure-discovery',
  'set-discovery-state',
  'set-discovery-state-group',
  'withdraw-candidate',
  'retire-discovery',
  'cancel-subscription',
  'set-source-participation',
  'restore',
] as const;
export type SiteDataMutationOp = (typeof SITE_DATA_MUTATION_OPS)[number];

/**
 * 控制预留池成员（母本§7.3 逐字枚举）：取消订阅、撤回候选、退役发现、
 * 显式退役/恢复已有流参与、阻止/纠正人工绑定、恢复自动、显式处理 read/hidden
 * 状态（含组动作）、按当前墓碑 restore。混入任一普通操作则整事务按普通池判定
 * （母本§7.3，服务端记账为准；本地仅按 op 集合预分类）。
 */
export const SITE_DATA_CONTROL_OPS: ReadonlySet<string> = new Set([
  'cancel-subscription',
  'restore',
  'withdraw-candidate',
  'retire-discovery',
  'set-source-participation',
  'decide-binding',
  'set-discovery-state',
  'set-discovery-state-group',
]);

/** envelope 级客户端禁带字段（4a §1.4：userID/producerDeviceId/serverRevision/changeSeq）。 */
const ENVELOPE_FORBIDDEN_FIELDS = ['userID', 'producerDeviceId', 'serverRevision', 'changeSeq'] as const;

/** identity-proof-facts/1 能力名（4a §2.3 r1.8-frozen）。 */
export const CAPABILITY_IDENTITY_PROOF_FACTS = 'identity-proof-facts/1';

export class SiteDataMutationError extends Error {
  code: string;
  operationIndex?: number;
  field?: string;
  reason?: string;
  constructor(code: string, message: string, extra: { operationIndex?: number; field?: string; reason?: string } = {}) {
    super(`${code}: ${message}`);
    this.name = 'SiteDataMutationError';
    this.code = code;
    this.operationIndex = extra.operationIndex;
    this.field = extra.field;
    this.reason = extra.reason;
  }
}

// ---------------------------------------------------------------------------
// 基础校验工具
// ---------------------------------------------------------------------------

const HEX64_RE = /^[0-9a-f]{64}$/;
export function isHex64(v: unknown): v is string {
  return typeof v === 'string' && HEX64_RE.test(v);
}

const HEX32_RE = /^[0-9a-f]{32}$/;
/** streamId wire 形态：128bit 随机 = 32 位小写十六进制（4a §1.1/§1.2.1/§4.2；Cloud sitedataHex32 同规）。 */
export function isHex32(v: unknown): v is string {
  return typeof v === 'string' && HEX32_RE.test(v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}
function isNonNegSafeInt(v: unknown): v is number {
  return isSafeInt(v) && v >= 0;
}
function isPosSafeInt(v: unknown): v is number {
  return isSafeInt(v) && v >= 1;
}

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

function keyJsonOf(key: unknown): string {
  return jcsCanonicalize(key as JcsValue);
}
function keyBytesOf(key: unknown): Uint8Array {
  return jcsCanonicalBytes(key as JcsValue);
}
function cmpBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}
function bytesSortedUnique(keys: readonly unknown[], what: string, op: string, index: number): void {
  for (let i = 1; i < keys.length; i++) {
    const c = cmpBytes(keyBytesOf(keys[i - 1]), keyBytesOf(keys[i]));
    if (c > 0) throw new SiteDataMutationError('invalid-value', `${what} must be in canonical byte order`, { operationIndex: index, field: what });
    if (c === 0) throw new SiteDataMutationError('invalid-value', `${what} must be unique`, { operationIndex: index, field: what });
  }
}

const SITE_KINDS = ['movie', 'actor', 'series', 'maker', 'publisher', 'director', 'genre'] as const;
const LOCALES = ['zh-Hans', 'zh-Hant', 'ja', 'en', 'ko', 'und'] as const;
const SITE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** SiteRef = ["site",1,siteId,kind,externalId]（4a §1.1 逐字；传输为完整 5 元数组）。 */
function validateSiteRef(ref: unknown, field: string, op: string, index: number): void {
  if (!Array.isArray(ref) || ref.length !== 5) {
    throw new SiteDataMutationError('invalid-value', `${field} must be a 5-member SiteRef array`, { operationIndex: index, field });
  }
  if (ref[0] !== 'site' || ref[1] !== 1) {
    throw new SiteDataMutationError('invalid-value', `${field} must start with ["site",1]`, { operationIndex: index, field });
  }
  const [sid, kindV, extId] = [ref[2], ref[3], ref[4]];
  if (typeof sid !== 'string' || !SITE_ID_RE.test(sid)) {
    throw new SiteDataMutationError('invalid-value', 'siteId must match [a-z][a-z0-9-]{0,31}', { operationIndex: index, field });
  }
  if (!SITE_KINDS.includes(kindV as (typeof SITE_KINDS)[number])) {
    throw new SiteDataMutationError('invalid-value', `SiteRef kind must be one of ${SITE_KINDS.join('/')}`, { operationIndex: index, field });
  }
  if (typeof extId !== 'string' || extId.length === 0 || utf8Bytes(extId) > 512) {
    throw new SiteDataMutationError('invalid-value', 'externalId must be non-empty string ≤512B', { operationIndex: index, field });
  }
}
function isSiteRef(v: unknown): boolean {
  return Array.isArray(v) && v.length === 5 && v[0] === 'site' && v[1] === 1;
}
function siteRefKind(v: unknown): string {
  return Array.isArray(v) && v.length === 5 && v[0] === 'site' ? String(v[3]) : '';
}

/** movie SiteRef（ensure-anchor / DiscoveryKey 第一成员 / workKey 种子）。 */
function validateMovieSiteRef(ref: unknown, field: string, op: string, index: number): void {
  validateSiteRef(ref, field, op, index);
  if (siteRefKind(ref) !== 'movie') {
    throw new SiteDataMutationError('invalid-value', `${field} must be a movie SiteRef`, { operationIndex: index, field });
  }
}

/** LegacyRef = ["legacy",1,"video",exactLegacyId]（kind 仅 video 字面）。 */
function validateLegacyRef(ref: unknown, field: string, op: string, index: number): void {
  if (!Array.isArray(ref) || ref.length !== 4 || ref[0] !== 'legacy' || ref[1] !== 1 || ref[2] !== 'video') {
    throw new SiteDataMutationError('invalid-value', `${field} must be ["legacy",1,"video",id]`, { operationIndex: index, field });
  }
  if (typeof ref[3] !== 'string' || ref[3].length === 0 || utf8Bytes(ref[3]) > 512) {
    throw new SiteDataMutationError('invalid-value', 'legacyId must be non-empty string ≤512B', { operationIndex: index, field });
  }
}

/** WorkKey = ["work",1,seedRef]，seedRef 仅 movie SiteRef 或 video LegacyRef（4a §1.1）。 */
export function validateWorkKey(value: unknown, field: string, op: string, index: number): void {
  if (!Array.isArray(value) || value.length !== 3 || value[0] !== 'work' || value[1] !== 1) {
    throw new SiteDataMutationError('invalid-value', `${field} must be a WorkKey array`, { operationIndex: index, field });
  }
  const seed = value[2];
  if (isSiteRef(seed)) {
    validateMovieSiteRef(seed, field, op, index);
  } else {
    validateLegacyRef(seed, field, op, index);
  }
}

/** SourceSlot = ["field",1,siteRef,field,locale]（siteRef 必为 SiteRef；locale 闭集）。 */
export function validateSourceSlot(value: unknown, op: string, index: number): void {
  const field = 'sourceSlot';
  if (!Array.isArray(value) || value.length !== 5 || value[0] !== 'field' || value[1] !== 1) {
    throw new SiteDataMutationError('invalid-value', `${field} must be ["field",1,siteRef,field,locale]`, { operationIndex: index, field });
  }
  validateSiteRef(value[2], `${field}.siteRef`, op, index);
  // 字段名上限与云端 SourceSlot.Value() 同口径（keys.go 的 len(Field) > KeyBytes，KeyBytes=512）。
  // 缺这一条时扩展构造层放行 513B 字段名、云端拒收，整笔 400——出站比入站松是最坏的方向。
  if (typeof value[3] !== 'string' || value[3].length === 0 || utf8Bytes(value[3]) > SITE_DATA_MAX_FIELD_NAME_BYTES) {
    throw new SiteDataMutationError('invalid-value', `${field}.field must be a non-empty string ≤${SITE_DATA_MAX_FIELD_NAME_BYTES}B`, { operationIndex: index, field });
  }
  if (!LOCALES.includes(value[4] as (typeof LOCALES)[number])) {
    throw new SiteDataMutationError('invalid-value', `${field}.locale must be one of ${LOCALES.join('/')}`, { operationIndex: index, field });
  }
}

/** 逻辑键数组结构（3+ 成员，["label",1,...]）。 */
function validateKeyArray(value: unknown, field: string, expectedLabel: string, op: string, index: number): void {
  if (!Array.isArray(value) || value.length < 3 || value[0] !== expectedLabel || value[1] !== 1) {
    throw new SiteDataMutationError('invalid-value', `${field} must be a ["${expectedLabel}",1,...] logical key array`, { operationIndex: index, field });
  }
}

/**
 * CandidateKey = ["candidate",1,sourceSlot,coverage,valueFingerprint]；
 * 返回规范化 keyJson 供排序/去重（4a §1.1）。
 */
export function validateCandidateKey(value: unknown, field: string, op: string, index: number): string {
  validateKeyArray(value, field, 'candidate', op, index);
  const arr = value as readonly JcsValue[];
  if (arr.length !== 5) {
    throw new SiteDataMutationError('invalid-value', `${field} must have exactly 5 members`, { operationIndex: index, field });
  }
  validateSourceSlot(arr[2], op, index);
  if (arr[3] !== 'complete' && arr[3] !== 'partial') {
    throw new SiteDataMutationError('invalid-value', `${field} coverage must be complete/partial`, { operationIndex: index, field });
  }
  if (!isHex64(arr[4])) {
    throw new SiteDataMutationError('invalid-value', `${field} valueFingerprint must be 64-hex`, { operationIndex: index, field });
  }
  return keyJsonOf(arr);
}

// ---------------------------------------------------------------------------
// identityFacts / code 观察校验（母本§4.1.1，能力 identity-proof-facts/1）
// ---------------------------------------------------------------------------

function validateIdentityFacts(value: unknown, op: string, index: number): void {
  const field = 'candidate.evidence.identityFacts';
  if (!Array.isArray(value)) {
    throw new SiteDataMutationError('invalid-value', `${field} must be an array of [factId,factValue]`, { operationIndex: index, field });
  }
  if (value.length > SITE_DATA_MAX_IDENTITY_FACTS) {
    throw new SiteDataMutationError('invalid-value', `${field} exceeds ${SITE_DATA_MAX_IDENTITY_FACTS} facts`, { operationIndex: index, field });
  }
  let prevBytes: Uint8Array | null = null;
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) {
      throw new SiteDataMutationError('invalid-value', `${field} items must be [factId,factValue]`, { operationIndex: index, field });
    }
    const [factId, factValue] = item as [unknown, unknown];
    if (typeof factId !== 'string' || utf8Bytes(factId) < 1 || utf8Bytes(factId) > SITE_DATA_IDENTITY_FACT_ID_MAX_BYTES) {
      throw new SiteDataMutationError('invalid-value', 'factId must be 1–64 UTF-8 bytes', { operationIndex: index, field });
    }
    if (typeof factValue === 'string') {
      if (utf8Bytes(factValue) < 1 || utf8Bytes(factValue) > SITE_DATA_IDENTITY_FACT_VALUE_MAX_BYTES) {
        throw new SiteDataMutationError('invalid-value', 'string factValue must be 1–128 UTF-8 bytes', { operationIndex: index, field });
      }
    } else if (typeof factValue !== 'boolean') {
      throw new SiteDataMutationError('invalid-value', 'factValue must be a registered enum string or boolean', { operationIndex: index, field });
    }
    const cur = new TextEncoder().encode(factId);
    if (prevBytes !== null) {
      const c = cmpBytes(prevBytes, cur);
      if (c > 0) throw new SiteDataMutationError('invalid-value', 'identityFacts must be sorted by factId canonical bytes', { operationIndex: index, field });
      if (c === 0) throw new SiteDataMutationError('invalid-value', 'identityFacts factId must be unique', { operationIndex: index, field });
    }
    prevBytes = cur;
  }
  const jcsBytes = jcsCanonicalBytes(value as JcsValue);
  if (jcsBytes.length > SITE_DATA_MAX_IDENTITY_FACTS_BYTES) {
    throw new SiteDataMutationError('invalid-value', `identityFacts JCS exceeds ${SITE_DATA_MAX_IDENTITY_FACTS_BYTES}B`, { operationIndex: index, field });
  }
}

/**
 * evidence 校验（candidate 级 proofFingerprint 在 observe 校验器里处理）：
 * - movie code/und 观察（能力 identity-proof-facts/1 在场）：identityFacts 必填，
 *   非规范顺序/重复/越界拒绝（母本§4.1.1）；
 *   形状仍允许 []（那是「这次采集没有版别证据」的合法 wire 值），但**出站方**从 12-02 起
 *   改发显式 none（见 siteDataProfiles.ts）：空数组在云端永远 unknown，
 *   等于把「读不到」和「没这条事实」混成一种写法。
 * - 其余字段：禁止携带 identityFacts。
 */
function validateEvidenceObject(value: unknown, sourceSlot: readonly unknown[], codeObs: boolean, op: string, index: number): void {
  const ef = 'candidate.evidence';
  if (!isPlainObject(value)) {
    throw new SiteDataMutationError('invalid-value', `${ef} must be an object`, { operationIndex: index, field: ef });
  }
  if (typeof value.kind !== 'string' || value.kind.length === 0) {
    throw new SiteDataMutationError('invalid-value', `${ef}.kind required`, { operationIndex: index, field: ef });
  }
  if (typeof value.profile !== 'string' || value.profile.length === 0) {
    throw new SiteDataMutationError('invalid-value', `${ef}.profile required`, { operationIndex: index, field: ef });
  }
  for (const k of Object.keys(value)) {
    if (k !== 'kind' && k !== 'profile' && k !== 'identityFacts') {
      throw new SiteDataMutationError('invalid-value', `unknown evidence field: ${k}`, { operationIndex: index, field: ef });
    }
  }
  const hasFacts = 'identityFacts' in value;
  if (codeObs) {
    if (!hasFacts) {
      throw new SiteDataMutationError('invalid-value', 'code observation requires evidence.identityFacts (send [[factId, "none"]] when nothing was collected)', { operationIndex: index, field: ef });
    }
    validateIdentityFacts(value.identityFacts, op, index);
  } else if (hasFacts) {
    throw new SiteDataMutationError('invalid-value', 'non-code observation must not carry identityFacts', { operationIndex: index, field: ef });
  }
}

// ---------------------------------------------------------------------------
// 单 op 字段闭集校验（4a §1.3 第二列精确键名；未知字段拒绝）
// ---------------------------------------------------------------------------

function opField(op: SiteDataMutationOp, index: number): string {
  return `operations[${index}].${op}`;
}
function checkUnknown(opBody: Record<string, unknown>, allowed: readonly string[], op: string, index: number): void {
  for (const k of Object.keys(opBody)) {
    if (!allowed.includes(k)) {
      throw new SiteDataMutationError('request-shape', `unknown field in ${op}: ${k}`, { operationIndex: index, field: k });
    }
  }
}
function requireField(opBody: Record<string, unknown>, name: string, op: string, index: number): unknown {
  if (!(name in opBody)) {
    throw new SiteDataMutationError('request-shape', `missing field ${name} in ${op}`, { operationIndex: index, field: name });
  }
  return opBody[name];
}

/** observe 中本地状态机填充的字段（入队时补；buildSiteDataMutation 允许缺省）。 */
const OBSERVE_FILLED_FIELDS = ['sampleSeq', 'previousObservationId', 'participationRevision'] as const;

function validateObserve(opBody: Record<string, unknown>, index: number, capabilities: readonly string[]): void {
  const op = 'observe';
  const allowed = [
    'streamId', 'sourceSlot', 'sampleSeq', 'participationRevision', 'previousObservationId',
    'candidate', 'observedAt', 'sourceUpdatedAt', ...OBSERVE_FILLED_FIELDS,
  ];
  checkUnknown(opBody, allowed, op, index);
  if (!isHex32(requireField(opBody, 'streamId', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'streamId must be 128bit random (32-hex)', { operationIndex: index, field: 'streamId' });
  }
  const sourceSlot = requireField(opBody, 'sourceSlot', op, index);
  validateSourceSlot(sourceSlot, op, index);
  if (Array.isArray(sourceSlot)) {
    if (opBody['sampleSeq'] !== undefined && !isPosSafeInt(opBody['sampleSeq'])) {
      throw new SiteDataMutationError('invalid-value', 'sampleSeq must be a positive safe integer', { operationIndex: index, field: 'sampleSeq' });
    }
    const prev = opBody['previousObservationId'];
    if (prev !== undefined && prev !== null && !isHex64(prev)) {
      throw new SiteDataMutationError('invalid-value', 'previousObservationId must be 64-hex or null', { operationIndex: index, field: 'previousObservationId' });
    }
    if (opBody['participationRevision'] !== undefined && !isNonNegSafeInt(opBody['participationRevision'])) {
      throw new SiteDataMutationError('invalid-value', 'participationRevision must be a non-negative safe integer', { operationIndex: index, field: 'participationRevision' });
    }
  }
  const candidate = requireField(opBody, 'candidate', op, index);
  if (!isPlainObject(candidate)) {
    throw new SiteDataMutationError('invalid-value', 'candidate must be an object', { operationIndex: index, field: 'candidate' });
  }
  const cAllowed = ['coverage', 'value', 'valueFingerprint', 'validationVersion', 'evidence', 'proofFingerprint'];
  for (const k of Object.keys(candidate)) {
    if (!cAllowed.includes(k)) {
      throw new SiteDataMutationError('invalid-value', `unknown candidate field: ${k}`, { operationIndex: index, field: `candidate.${k}` });
    }
  }
  if (candidate.coverage !== 'complete') {
    throw new SiteDataMutationError('invalid-value', 'observe coverage must be complete in v1 (code 首版仅 complete，4a §1.3)', { operationIndex: index, field: 'candidate.coverage' });
  }
  const value = candidate.value;
  if (!isPlainObject(value)) {
    throw new SiteDataMutationError('invalid-value', 'candidate.value must be a typed object (无 null 通道，母本§4.3)', { operationIndex: index, field: 'candidate.value' });
  }
  const expectedFp = valueFingerprint(value as JcsValue);
  if (candidate.valueFingerprint !== expectedFp) {
    throw new SiteDataMutationError('invalid-value', 'candidate.valueFingerprint does not match valueFingerprint(value)', { operationIndex: index, field: 'candidate.valueFingerprint' });
  }
  if (!isPosSafeInt(candidate.validationVersion)) {
    throw new SiteDataMutationError('invalid-value', 'candidate.validationVersion must be a positive safe integer', { operationIndex: index, field: 'candidate.validationVersion' });
  }
  const slot = sourceSlot as readonly unknown[];
  const codeObs = isMovieCodeUndSlot(slot) && !shouldOmitProofFields(capabilities);
  const hasProof = 'proofFingerprint' in candidate;
  if (codeObs && !hasProof) {
    throw new SiteDataMutationError('invalid-value', 'code observation requires candidate.proofFingerprint', { operationIndex: index, field: 'candidate.proofFingerprint' });
  }
  if (codeObs && hasProof && !isHex64(candidate.proofFingerprint)) {
    throw new SiteDataMutationError('invalid-value', 'candidate.proofFingerprint must be 64-hex', { operationIndex: index, field: 'candidate.proofFingerprint' });
  }
  if (!codeObs && hasProof) {
    throw new SiteDataMutationError('invalid-value', 'non-code observation must not carry candidate.proofFingerprint（普通字段 signature 第二项为 null，母本§4.1.1）', { operationIndex: index, field: 'candidate.proofFingerprint' });
  }
  validateEvidenceObject(candidate.evidence, slot, codeObs, op, index);
  if (!isNonNegSafeInt(opBody['observedAt'])) {
    throw new SiteDataMutationError('invalid-value', 'observedAt must be a non-negative safe integer (ms)', { operationIndex: index, field: 'observedAt' });
  }
  if (opBody['sourceUpdatedAt'] !== undefined && !isNonNegSafeInt(opBody['sourceUpdatedAt'])) {
    throw new SiteDataMutationError('invalid-value', 'sourceUpdatedAt must be a non-negative safe integer (ms)', { operationIndex: index, field: 'sourceUpdatedAt' });
  }
  void capabilities;
}

function validateEnsureAnchor(opBody: Record<string, unknown>, index: number): void {
  const op = 'ensure-anchor';
  checkUnknown(opBody, ['subject'], op, index);
  validateMovieSiteRef(requireField(opBody, 'subject', op, index), 'subject', op, index);
}

function validateProposeBinding(opBody: Record<string, unknown>, index: number): void {
  const op = 'propose-binding';
  checkUnknown(opBody, ['subject', 'targetWorkKey', 'evidenceType', 'candidateRefs', 'evidenceFingerprint'], op, index);
  const subject = requireField(opBody, 'subject', op, index);
  if (isSiteRef(subject)) validateSiteRef(subject, 'subject', op, index);
  else validateLegacyRef(subject, 'subject', op, index);
  validateWorkKey(requireField(opBody, 'targetWorkKey', op, index), 'targetWorkKey', op, index);
  if (typeof opBody['evidenceType'] !== 'string' || opBody['evidenceType'].length === 0) {
    throw new SiteDataMutationError('invalid-value', 'evidenceType must be a registered non-empty string', { operationIndex: index, field: 'evidenceType' });
  }
  const refs = requireField(opBody, 'candidateRefs', op, index);
  if (!Array.isArray(refs)) {
    throw new SiteDataMutationError('invalid-value', 'candidateRefs must be an array of CandidateKey', { operationIndex: index, field: 'candidateRefs' });
  }
  if (refs.length > SITE_DATA_MAX_CANDIDATE_REFS) {
    throw new SiteDataMutationError('invalid-value', `candidateRefs exceeds ${SITE_DATA_MAX_CANDIDATE_REFS}`, { operationIndex: index, field: 'candidateRefs' });
  }
  const keys = refs.map(ref => validateCandidateKey(ref, 'candidateRefs', op, index));
  bytesSortedUnique(keys.map(k => k), 'candidateRefs', op, index);
  if (!isHex64(requireField(opBody, 'evidenceFingerprint', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'evidenceFingerprint must be 64-hex', { operationIndex: index, field: 'evidenceFingerprint' });
  }
}

function validateDecideBinding(opBody: Record<string, unknown>, index: number): void {
  const op = 'decide-binding';
  checkUnknown(opBody, ['subject', 'mode', 'targetWorkKey', 'baseRevision'], op, index);
  const subject = requireField(opBody, 'subject', op, index);
  if (isSiteRef(subject)) validateSiteRef(subject, 'subject', op, index);
  else validateLegacyRef(subject, 'subject', op, index);
  const mode = requireField(opBody, 'mode', op, index);
  if (mode !== 'bound' && mode !== 'blocked' && mode !== 'auto') {
    throw new SiteDataMutationError('invalid-value', 'mode must be bound/blocked/auto', { operationIndex: index, field: 'mode' });
  }
  const hasTarget = 'targetWorkKey' in opBody;
  if (mode === 'bound' && !hasTarget) {
    throw new SiteDataMutationError('invalid-value', 'mode=bound requires targetWorkKey', { operationIndex: index, field: 'targetWorkKey' });
  }
  if (mode !== 'bound' && hasTarget) {
    throw new SiteDataMutationError('invalid-value', `mode=${mode} must not carry targetWorkKey`, { operationIndex: index, field: 'targetWorkKey' });
  }
  if (hasTarget) validateWorkKey(opBody['targetWorkKey'], 'targetWorkKey', op, index);
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer (0=从未存在)', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateSubscriptionKey(value: unknown, field: string, op: string, index: number): void {
  validateKeyArray(value, field, 'subscription', op, index);
  const sk = value as unknown[];
  if (sk.length !== 4) {
    throw new SiteDataMutationError('invalid-value', 'subscriptionKey must be ["subscription",1,actorSiteRef,"new-works"]', { operationIndex: index, field });
  }
  validateSiteRef(sk[2], `${field}[2]`, op, index);
  if (siteRefKind(sk[2]) !== 'actor') {
    throw new SiteDataMutationError('invalid-value', 'subscriptionKey siteRef must be an actor SiteRef', { operationIndex: index, field });
  }
  if (sk[3] !== 'new-works') {
    throw new SiteDataMutationError('invalid-value', 'subscriptionKey literal must be "new-works"', { operationIndex: index, field });
  }
}

function validatePutSubscription(opBody: Record<string, unknown>, index: number): void {
  const op = 'put-subscription';
  checkUnknown(opBody, ['subscriptionKey', 'enabled', 'displayName', 'avatar', 'baseRevision'], op, index);
  validateSubscriptionKey(requireField(opBody, 'subscriptionKey', op, index), 'subscriptionKey', op, index);
  if (typeof requireField(opBody, 'enabled', op, index) !== 'boolean') {
    throw new SiteDataMutationError('invalid-value', 'enabled must be a boolean (pause=enabled:false 非墓碑)', { operationIndex: index, field: 'enabled' });
  }
  const dn = opBody['displayName'];
  if (dn !== undefined && (typeof dn !== 'string' || utf8Bytes(dn) > SITE_DATA_DISPLAY_NAME_MAX_BYTES)) {
    throw new SiteDataMutationError('invalid-value', `displayName must be a string ≤${SITE_DATA_DISPLAY_NAME_MAX_BYTES}B`, { operationIndex: index, field: 'displayName' });
  }
  const avatar = opBody['avatar'];
  if (avatar !== undefined && (typeof avatar !== 'string' || avatar.length === 0)) {
    throw new SiteDataMutationError('invalid-value', 'avatar must be a registered URL/asset string', { operationIndex: index, field: 'avatar' });
  }
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer (创建用 0)', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateEnsureDiscovery(opBody: Record<string, unknown>, index: number): void {
  const op = 'ensure-discovery';
  checkUnknown(opBody, ['discoveryKey', 'subscriptionRevision', 'releaseDateCandidateKey', 'baseRevision'], op, index);
  validateKeyArray(requireField(opBody, 'discoveryKey', op, index), 'discoveryKey', 'discovery', op, index);
  const dk = opBody['discoveryKey'] as unknown[];
  if (dk.length !== 4) {
    throw new SiteDataMutationError('invalid-value', 'discoveryKey must be ["discovery",1,movieSiteRef,subscriptionKey]', { operationIndex: index, field: 'discoveryKey' });
  }
  validateMovieSiteRef(dk[2], 'discoveryKey[2]', op, index);
  validateSubscriptionKey(dk[3], 'discoveryKey[3]', op, index);
  if (!isPosSafeInt(requireField(opBody, 'subscriptionRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'subscriptionRevision must be a positive safe integer', { operationIndex: index, field: 'subscriptionRevision' });
  }
  const rc = opBody['releaseDateCandidateKey'];
  if (rc !== undefined) validateCandidateKey(rc, 'releaseDateCandidateKey', op, index);
  if (opBody['baseRevision'] !== undefined && !isNonNegSafeInt(opBody['baseRevision'])) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateSetDiscoveryState(opBody: Record<string, unknown>, index: number): void {
  const op = 'set-discovery-state';
  checkUnknown(opBody, ['workKey', 'dimension', 'value', 'baseRevision'], op, index);
  validateWorkKey(requireField(opBody, 'workKey', op, index), 'workKey', op, index);
  const dimension = requireField(opBody, 'dimension', op, index);
  if (dimension !== 'read' && dimension !== 'hidden') {
    throw new SiteDataMutationError('invalid-value', 'dimension must be read/hidden', { operationIndex: index, field: 'dimension' });
  }
  if (typeof requireField(opBody, 'value', op, index) !== 'boolean') {
    throw new SiteDataMutationError('invalid-value', 'value must be a boolean (absence 与显式 false 不同)', { operationIndex: index, field: 'value' });
  }
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateSetDiscoveryStateGroup(opBody: Record<string, unknown>, index: number): void {
  const op = 'set-discovery-state-group';
  checkUnknown(opBody, ['anchorWorkKey', 'dimension', 'value', 'members', 'evidenceDigest', 'decisionDigest', 'resolutionRulesVersion'], op, index);
  validateWorkKey(requireField(opBody, 'anchorWorkKey', op, index), 'anchorWorkKey', op, index);
  const dimension = requireField(opBody, 'dimension', op, index);
  if (dimension !== 'read' && dimension !== 'hidden') {
    throw new SiteDataMutationError('invalid-value', 'dimension must be read/hidden', { operationIndex: index, field: 'dimension' });
  }
  if (typeof requireField(opBody, 'value', op, index) !== 'boolean') {
    throw new SiteDataMutationError('invalid-value', 'value must be a boolean', { operationIndex: index, field: 'value' });
  }
  const members = requireField(opBody, 'members', op, index);
  if (!Array.isArray(members) || members.length < 1 || members.length > SITE_DATA_MAX_STATE_TARGETS) {
    throw new SiteDataMutationError('invalid-value', `members must be a non-empty array ≤${SITE_DATA_MAX_STATE_TARGETS} (完整语义组，母本§3.3)`, { operationIndex: index, field: 'members' });
  }
  const memberKeys: string[] = [];
  members.forEach((m, i) => {
    if (!isPlainObject(m) || !('workKey' in m) || !('baseRevision' in m)) {
      throw new SiteDataMutationError('invalid-value', `members[${i}] must be {workKey,baseRevision}`, { operationIndex: index, field: 'members' });
    }
    for (const k of Object.keys(m)) {
      if (k !== 'workKey' && k !== 'baseRevision') {
        throw new SiteDataMutationError('invalid-value', `unknown members[${i}] field: ${k}`, { operationIndex: index, field: 'members' });
      }
    }
    validateWorkKey(m['workKey'], `members[${i}].workKey`, op, index);
    if (!isNonNegSafeInt(m['baseRevision'])) {
      throw new SiteDataMutationError('invalid-value', `members[${i}].baseRevision must be a non-negative safe integer`, { operationIndex: index, field: 'members' });
    }
    memberKeys.push(keyJsonOf(m['workKey']));
  });
  bytesSortedUnique(memberKeys, 'members', op, index);
  const anchorJson = keyJsonOf(opBody['anchorWorkKey']);
  if (!memberKeys.includes(anchorJson)) {
    throw new SiteDataMutationError('invalid-value', 'anchorWorkKey must be a member', { operationIndex: index, field: 'anchorWorkKey' });
  }
  if (!isHex64(requireField(opBody, 'evidenceDigest', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'evidenceDigest must be 64-hex (完整 SHA256)', { operationIndex: index, field: 'evidenceDigest' });
  }
  if (!isHex64(requireField(opBody, 'decisionDigest', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'decisionDigest must be 64-hex (完整 SHA256)', { operationIndex: index, field: 'decisionDigest' });
  }
  if (!isPosSafeInt(requireField(opBody, 'resolutionRulesVersion', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'resolutionRulesVersion must be a positive safe integer', { operationIndex: index, field: 'resolutionRulesVersion' });
  }
}

function validateWithdrawCandidate(opBody: Record<string, unknown>, index: number): void {
  const op = 'withdraw-candidate';
  checkUnknown(opBody, ['candidateKey', 'baseRevision'], op, index);
  validateCandidateKey(requireField(opBody, 'candidateKey', op, index), 'candidateKey', op, index);
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateRetireDiscovery(opBody: Record<string, unknown>, index: number): void {
  const op = 'retire-discovery';
  checkUnknown(opBody, ['discoveryKey', 'baseRevision'], op, index);
  validateKeyArray(requireField(opBody, 'discoveryKey', op, index), 'discoveryKey', 'discovery', op, index);
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateCancelSubscription(opBody: Record<string, unknown>, index: number): void {
  const op = 'cancel-subscription';
  checkUnknown(opBody, ['subscriptionKey', 'baseRevision'], op, index);
  validateKeyArray(requireField(opBody, 'subscriptionKey', op, index), 'subscriptionKey', 'subscription', op, index);
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer (明确墓碑)', { operationIndex: index, field: 'baseRevision' });
  }
}

function validateSetSourceParticipation(opBody: Record<string, unknown>, index: number): void {
  const op = 'set-source-participation';
  checkUnknown(opBody, ['streamId', 'sourceSlot', 'mode', 'baseRevision', 'headBaseRevision'], op, index);
  if (!isHex32(requireField(opBody, 'streamId', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'streamId must be 32-hex', { operationIndex: index, field: 'streamId' });
  }
  validateSourceSlot(requireField(opBody, 'sourceSlot', op, index), op, index);
  const mode = requireField(opBody, 'mode', op, index);
  if (mode !== 'active' && mode !== 'retired') {
    throw new SiteDataMutationError('invalid-value', 'mode must be active/retired', { operationIndex: index, field: 'mode' });
  }
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be a non-negative safe integer (首条 0 例外，母本§4.5 双 CAS)', { operationIndex: index, field: 'baseRevision' });
  }
  if (!isNonNegSafeInt(requireField(opBody, 'headBaseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'headBaseRevision must be a non-negative safe integer', { operationIndex: index, field: 'headBaseRevision' });
  }
}

function validateRestore(opBody: Record<string, unknown>, index: number): void {
  const op = 'restore';
  checkUnknown(opBody, ['kind', 'key', 'baseRevision', 'intent'], op, index);
  const kind = requireField(opBody, 'kind', op, index);
  if (typeof kind !== 'string' || !(SITE_DATA_RECORD_KINDS as readonly string[]).includes(kind)) {
    throw new SiteDataMutationError('invalid-value', 'kind must be a tombstone-able record kind', { operationIndex: index, field: 'kind' });
  }
  const key = requireField(opBody, 'key', op, index);
  if (!Array.isArray(key) || key.length < 3 || typeof key[0] !== 'string' || key[1] !== 1) {
    throw new SiteDataMutationError('invalid-value', 'key must be a logical key array', { operationIndex: index, field: 'key' });
  }
  if (!isNonNegSafeInt(requireField(opBody, 'baseRevision', op, index))) {
    throw new SiteDataMutationError('invalid-value', 'baseRevision must be the current tombstone revision (non-negative safe integer)', { operationIndex: index, field: 'baseRevision' });
  }
  const intent = opBody['intent'];
  if (intent !== undefined && (typeof intent !== 'string' || utf8Bytes(intent) > SITE_DATA_INTENT_MAX_BYTES)) {
    throw new SiteDataMutationError('invalid-value', `intent must be a string ≤${SITE_DATA_INTENT_MAX_BYTES}B (缺省不携带)`, { operationIndex: index, field: 'intent' });
  }
}

// ---------------------------------------------------------------------------
// precondition 归一（4a §1.3 末段：按 (kind,key) 规范排序去重；同键同版本计 1、异版本拒绝）
// ---------------------------------------------------------------------------

export interface SiteDataPrecondition {
  kind: string;
  key: unknown;
  expectedRevision: number;
}

/** 归一：成员字面 {kind,key,expectedRevision}；校验后按 (kind,key) 规范排序、去重。 */
export function normalizeSiteDataPreconditions(input: readonly SiteDataPrecondition[]): Record<string, unknown>[] {
  const normalized: { kind: string; keyJson: string; key: unknown; expectedRevision: number }[] = [];
  for (const p of input) {
    if (!isPlainObject(p)) {
      throw new SiteDataMutationError('request-shape', 'precondition must be an object {kind,key,expectedRevision}');
    }
    const kind = p['kind'];
    const key = p['key'];
    const rev = p['expectedRevision'];
    if (typeof kind !== 'string' || !(SITE_DATA_RECORD_KINDS as readonly string[]).includes(kind)) {
      throw new SiteDataMutationError('request-shape', `precondition kind must be a record kind literal, got: ${String(kind)}`);
    }
    if (!Array.isArray(key) || key.length < 3 || typeof key[0] !== 'string' || key[1] !== 1) {
      throw new SiteDataMutationError('request-shape', 'precondition key must be a logical key array ["label",1,...]');
    }
    if (!isNonNegSafeInt(rev)) {
      throw new SiteDataMutationError('request-shape', 'precondition expectedRevision must be a non-negative safe integer');
    }
    normalized.push({ kind, keyJson: keyJsonOf(key), key, expectedRevision: rev });
  }
  normalized.sort((a, b) => {
    const ka = a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
    if (ka !== 0) return ka;
    return cmpBytes(new TextEncoder().encode(a.keyJson), new TextEncoder().encode(b.keyJson));
  });
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < normalized.length; i++) {
    if (i > 0 && normalized[i - 1].kind === normalized[i].kind && normalized[i - 1].keyJson === normalized[i].keyJson) {
      if (normalized[i - 1].expectedRevision !== normalized[i].expectedRevision) {
        throw new SiteDataMutationError('request-shape', 'same (kind,key) precondition with different expectedRevision');
      }
      continue; // 同键同版本计 1
    }
    out.push({ kind: normalized[i].kind, key: normalized[i].key, expectedRevision: normalized[i].expectedRevision });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 事务信封（4a §1.4 键名 r1.8-frozen）
// ---------------------------------------------------------------------------

export interface SiteDataMutationEnvelope {
  schemaVersion: 1;
  datasetEpoch: string;
  actionId: string;
  preconditions: Record<string, unknown>[];
  operations: Record<string, unknown>[];
}

export interface SiteDataMutationBuildOptions {
  /** 缺省生成 128bit 随机 actionId（crypto.getRandomValues）。 */
  actionId?: string;
  capabilities?: string[];
}

export function generateSiteDataActionId(): string {
  // 4a §1.2 字面「128bit 随机（64-hex）」：wire 形态按 64-hex 定死（= 32 随机字节，256bit 熵）
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** op 内 baseRevision 类条件字段（计入普通 32 条件预算，母本§3.3）。 */
const OP_CONDITION_FIELDS: Partial<Record<SiteDataMutationOp, readonly string[]>> = {
  'decide-binding': ['baseRevision'],
  'put-subscription': ['baseRevision'],
  'set-discovery-state': ['baseRevision'],
  'withdraw-candidate': ['baseRevision'],
  'retire-discovery': ['baseRevision'],
  'cancel-subscription': ['baseRevision'],
  'set-source-participation': ['baseRevision', 'headBaseRevision'],
  restore: ['baseRevision'],
};
/** op 内引用版本条件字段（observe 的 participationRevision 并入普通 32，4a §1.3）。 */
const OP_REFERENCE_CONDITIONS: Partial<Record<SiteDataMutationOp, readonly string[]>> = {
  observe: ['participationRevision'],
};

/**
 * 普通版本条件计数（母本§3.3）：preconditions 与 op 内 baseRevision/participationRevision
 * 按 (kind,key) 归并、同事务同 stream/slot 同版本去重、异版本拒绝。
 * observe 同 stream/slot 同事务多条：participationRevision 必须一致。
 */
export function countOrdinaryConditions(preconditions: readonly SiteDataPrecondition[], operations: readonly Record<string, unknown>[]): number {
  const keys = new Set<string>();
  for (const p of preconditions) {
    keys.add(`${p.kind}\0${keyJsonOf(p.key)}`);
  }
  // 同事务同 stream/slot 多条 observe 的 participationRevision 异版本 → 拒绝（母本§7.3 第8条）。
  const observeRev = new Map<string, number>();
  for (const op of operations) {
    if (op['op'] === 'observe' && isNonNegSafeInt(op['participationRevision'])) {
      const slotKey = keyJsonOf(op['sourceSlot']);
      const prev = observeRev.get(slotKey);
      if (prev !== undefined && prev !== (op['participationRevision'] as number)) {
        throw new SiteDataMutationError('request-shape', 'same stream/slot observe with different participationRevision in one transaction');
      }
      observeRev.set(slotKey, op['participationRevision'] as number);
    }
  }
  for (const op of operations) {
    const opName = String(op['op']);
    const kind = OP_KIND_BY_OP[opName];
    if (!kind) continue;
    for (const f of OP_CONDITION_FIELDS[opName as SiteDataMutationOp] ?? []) {
      if (isNonNegSafeInt(op[f])) keys.add(`${kind}\0${keyJsonOf(conditionalKeyFor(op, opName))}`);
    }
    for (const f of OP_REFERENCE_CONDITIONS[opName as SiteDataMutationOp] ?? []) {
      if (isNonNegSafeInt(op[f])) keys.add(`participation-ref\0${keyJsonOf(op['sourceSlot'])}`);
    }
  }
  if (keys.size > SITE_DATA_MAX_ORDINARY_CONDITIONS) {
    throw new SiteDataMutationError('condition-limit', `ordinary conditions ${keys.size} exceed ${SITE_DATA_MAX_ORDINARY_CONDITIONS}`);
  }
  return keys.size;
}

/** 各 op 的条件归属 (kind,key)（用于 32 条件归并，母本§3.3 计数语义）。 */
const OP_KIND_BY_OP: Record<string, string> = {
  'decide-binding': 'binding-decision',
  'put-subscription': 'subscription',
  'set-discovery-state': 'discovery-state',
  'withdraw-candidate': 'source-candidate',
  'retire-discovery': 'discovery-edge',
  'cancel-subscription': 'subscription',
  'set-source-participation': 'source-participation',
  restore: '', // restore 的 kind 在 op 内，按 op.kind 归并
};

function conditionalKeyFor(op: Record<string, unknown>, opName: string): JcsValue {
  switch (opName) {
    case 'decide-binding':
      return ['decision', 1, typeof op['subject'] === 'string' ? 'site' : (isSiteRef(op['subject']) ? 'site' : 'legacy'), op['subject']] as JcsValue;
    case 'put-subscription':
    case 'cancel-subscription':
      return op['subscriptionKey'] as JcsValue;
    case 'set-discovery-state':
      return ['discovery-state', 1, op['workKey'], op['dimension']] as JcsValue;
    case 'withdraw-candidate':
      return op['candidateKey'] as JcsValue;
    case 'retire-discovery':
      return op['discoveryKey'] as JcsValue;
    case 'set-source-participation':
      return ['source-participation', 1, op['streamId'], op['sourceSlot']] as JcsValue;
    default:
      return [] as JcsValue;
  }
}

/** 状态目标计数（set-discovery-state 每条计 1；组动作成员计入 ≤64，母本§3.3）。 */
function countStateTargets(operations: readonly Record<string, unknown>[]): number {
  let n = 0;
  for (const op of operations) {
    if (op['op'] === 'set-discovery-state') n += 1;
    if (op['op'] === 'set-discovery-state-group') n += Array.isArray(op['members']) ? op['members'].length : 0;
  }
  if (n > SITE_DATA_MAX_STATE_TARGETS) {
    throw new SiteDataMutationError('condition-limit', `state targets ${n} exceed ${SITE_DATA_MAX_STATE_TARGETS}`);
  }
  return n;
}

/** 业务 after-image 计数（每个 op ≤1 个 image；组动作成员另计 ≤96 总量，母本§3.3）。 */
function countAfterImages(operations: readonly Record<string, unknown>[]): number {
  let n = operations.length;
  for (const op of operations) {
    if (op['op'] === 'set-discovery-state-group' && Array.isArray(op['members'])) {
      n += op['members'].length;
    }
  }
  if (n > SITE_DATA_MAX_AFTER_IMAGES) {
    throw new SiteDataMutationError('condition-limit', `after-images ${n} exceed ${SITE_DATA_MAX_AFTER_IMAGES}`);
  }
  return n;
}

/** 条件块 = JCS([normalizedOrdinaryConditions, groupConditionDescriptors])（母本§3.3 计字节）。 */
function conditionBlockBytes(preconditions: readonly Record<string, unknown>[], operations: readonly Record<string, unknown>[]): number {
  const descriptors = operations
    .filter(op => op['op'] === 'set-discovery-state-group')
    .map(op => ({
      op: op['op'],
      anchorWorkKey: op['anchorWorkKey'],
      dimension: op['dimension'],
      members: op['members'],
      evidenceDigest: op['evidenceDigest'],
      decisionDigest: op['decisionDigest'],
      resolutionRulesVersion: op['resolutionRulesVersion'],
    }));
  return jcsCanonicalBytes([preconditions, descriptors] as JcsValue).length;
}

/** 校验单个 op 对象（字段闭集 + 类型 + 限额，4a §1.3）。 */
export function validateSiteDataOperation(op: Record<string, unknown>, index: number, capabilities: readonly string[] = []): void {
  const opName = op['op'];
  if (typeof opName !== 'string') {
    throw new SiteDataMutationError('request-shape', 'missing op literal', { operationIndex: index });
  }
  if (!(SITE_DATA_MUTATION_OPS as readonly string[]).includes(opName)) {
    throw new SiteDataMutationError('request-shape', `unknown op literal: ${opName}（闭集门禁，服务端 400 site-data-invalid-request）`, { operationIndex: index, field: 'op' });
  }
  // op 字面量本身不属于字段闭集（4a §1.3 第二列只列数据字段），剥离后再做未知字段门禁
  const body: Record<string, unknown> = { ...op };
  delete body['op'];
  switch (opName as SiteDataMutationOp) {
    case 'observe': return validateObserve(body, index, capabilities);
    case 'ensure-anchor': return validateEnsureAnchor(body, index);
    case 'propose-binding': return validateProposeBinding(body, index);
    case 'decide-binding': return validateDecideBinding(body, index);
    case 'put-subscription': return validatePutSubscription(body, index);
    case 'ensure-discovery': return validateEnsureDiscovery(body, index);
    case 'set-discovery-state': return validateSetDiscoveryState(body, index);
    case 'set-discovery-state-group': return validateSetDiscoveryStateGroup(body, index);
    case 'withdraw-candidate': return validateWithdrawCandidate(body, index);
    case 'retire-discovery': return validateRetireDiscovery(body, index);
    case 'cancel-subscription': return validateCancelSubscription(body, index);
    case 'set-source-participation': return validateSetSourceParticipation(body, index);
    case 'restore': return validateRestore(body, index);
  }
}

/**
 * 构建事务信封（4a §1.4）：schemaVersion/datasetEpoch/actionId/preconditions/operations。
 * 客户端不携带 userID/producerDeviceId/serverRevision/changeSeq（本地直接拒绝）。
 */
export function buildSiteDataMutation(
  datasetEpoch: string,
  operations: readonly Record<string, unknown>[],
  preconditions: readonly SiteDataPrecondition[] = [],
  options: SiteDataMutationBuildOptions = {},
): SiteDataMutationEnvelope {
  if (typeof datasetEpoch !== 'string' || datasetEpoch.length === 0) {
    throw new SiteDataMutationError('request-shape', 'datasetEpoch must be a non-empty string');
  }
  const actionId = options.actionId ?? generateSiteDataActionId();
  if (!isHex64(actionId)) {
    throw new SiteDataMutationError('request-shape', 'actionId must be 128bit random (64-hex)');
  }
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > SITE_DATA_MAX_OPERATIONS) {
    throw new SiteDataMutationError('operation-limit', `operations must be 1..${SITE_DATA_MAX_OPERATIONS} (外层 op 上限)`);
  }
  for (let i = 0; i < operations.length; i++) {
    if (!isPlainObject(operations[i])) {
      throw new SiteDataMutationError('request-shape', `operations[${i}] must be an object`, { operationIndex: i });
    }
    for (const f of ENVELOPE_FORBIDDEN_FIELDS) {
      if (f in operations[i]) {
        throw new SiteDataMutationError('request-shape', `forbidden field in operation: ${f}（客户端禁带，4a §1.4）`, { operationIndex: i, field: f });
      }
    }
    validateSiteDataOperation(operations[i], i, options.capabilities ?? []);
  }
  // observe 与同 stream/slot 的 set-source-participation 同事务拒绝（母本§7.3 第8条）。
  for (let i = 0; i < operations.length; i++) {
    for (let j = i + 1; j < operations.length; j++) {
      const a = operations[i];
      const b = operations[j];
      if (a['op'] === 'observe' && b['op'] === 'set-source-participation' || a['op'] === 'set-source-participation' && b['op'] === 'observe') {
        const o = a['op'] === 'observe' ? a : b;
        const p = a['op'] === 'observe' ? b : a;
        if (o['streamId'] === p['streamId'] && keyJsonOf(o['sourceSlot']) === keyJsonOf(p['sourceSlot'])) {
          throw new SiteDataMutationError('request-shape', 'control operation set-source-participation conflicts with observe on same stream/slot in one transaction');
        }
      }
    }
  }
  const normalizedPre = normalizeSiteDataPreconditions(preconditions);
  countOrdinaryConditions(preconditions, operations);
  countStateTargets(operations);
  countAfterImages(operations);
  const condBytes = conditionBlockBytes(normalizedPre, operations);
  if (condBytes > SITE_DATA_MAX_CONDITION_BLOCK_BYTES) {
    throw new SiteDataMutationError('condition-bytes', `condition block ${condBytes}B exceeds ${SITE_DATA_MAX_CONDITION_BLOCK_BYTES}B`);
  }
  const envelope: SiteDataMutationEnvelope = {
    schemaVersion: 1,
    datasetEpoch,
    actionId,
    preconditions: normalizedPre,
    operations: operations.map(op => ({ ...op })),
  };
  const requestBytes = jcsCanonicalBytes(envelope as unknown as JcsValue).length;
  if (requestBytes > SITE_DATA_MAX_REQUEST_BYTES) {
    throw new SiteDataMutationError('request-bytes', `request body ${requestBytes}B exceeds ${SITE_DATA_MAX_REQUEST_BYTES}B（服务端 413 site-data-request-too-large）`);
  }
  return envelope;
}

// ---------------------------------------------------------------------------
// 控制/普通池分类（母本§7.3：混入一个普通操作则整事务按普通池判定）
// ---------------------------------------------------------------------------

export function classifySiteDataActionKind(operations: readonly Record<string, unknown>[]): 'normal' | 'control' {
  for (const op of operations) {
    if (!SITE_DATA_CONTROL_OPS.has(String(op['op']))) return 'normal';
  }
  return 'control';
}

// ---------------------------------------------------------------------------
// 应答校验（4a §1.4 成功应答 r1.8-frozen 键名；slice 5 接收五规则在此基础上扩展）
// ---------------------------------------------------------------------------

const LOGICAL_KEY_LABELS = new Set([
  'site', 'legacy', 'work', 'field', 'source-head', 'source-participation', 'candidate',
  'subscription', 'discovery', 'discovery-state', 'decision', 'suggestion',
]);

/** source-observation 记录键 = observationId 64-hex 字符串（4a §1.2.2）。 */
const OBSERVATION_ID_KEY_RE = /^[0-9a-f]{64}$/;

/**
 * 应答记录结构/预算校验（不核对逻辑键族→kind 归属，那是 slice 5 接收层职责）。
 * 键形式二选一：逻辑键数组 ["label",1,...]；source-observation 为 observationId 字符串。
 */
export function validateSiteDataResponseRecord(rec: unknown): void {
  if (!isPlainObject(rec)) throw new SiteDataMutationError('response-shape', 'response record must be an object');
  if (typeof rec['kind'] !== 'string' || !(SITE_DATA_RECORD_KINDS as readonly string[]).includes(rec['kind'])) {
    throw new SiteDataMutationError('response-shape', `unknown record kind in response: ${String(rec['kind'])}`);
  }
  const key = rec['key'];
  const isObservation = rec['kind'] === 'source-observation';
  if (isObservation) {
    if (typeof key !== 'string' || !OBSERVATION_ID_KEY_RE.test(key)) {
      throw new SiteDataMutationError('response-shape', 'source-observation key must be an observationId (64-hex string)');
    }
  } else if (typeof key === 'string') {
    throw new SiteDataMutationError('response-shape', `${String(rec['kind'])} key must be ["label",1,...] array`);
  } else if (!Array.isArray(key) || key.length < 3 || typeof key[0] !== 'string' || key[1] !== 1 || !LOGICAL_KEY_LABELS.has(key[0])) {
    throw new SiteDataMutationError('response-shape', 'response record key must be ["label",1,...]');
  }
  if (!isSafeInt(rec['revision']) || (rec['revision'] as number) < 1) {
    throw new SiteDataMutationError('response-shape', 'response record revision must be a positive safe integer');
  }
  if (typeof rec['deleted'] !== 'boolean') {
    throw new SiteDataMutationError('response-shape', 'response record deleted must be a boolean');
  }
  if (rec['deleted'] === true) {
    if (rec['payload'] !== null) {
      throw new SiteDataMutationError('response-shape', 'tombstone payload must be null in response envelope');
    }
  } else if (!isPlainObject(rec['payload'])) {
    throw new SiteDataMutationError('response-shape', 'live response record requires an object payload');
  }
  const stats = jcsCanonicalBytes(rec as JcsValue);
  if (stats.length > 65536) {
    throw new SiteDataMutationError('record-budget', `response record ${stats.length}B exceeds 65536B`);
  }
}

export interface SiteDataValidatedResponse {
  schemaVersion: number;
  datasetEpoch: string;
  actionId: string;
  status: 'accepted' | 'noop';
  changeSeq: number;
  records: Record<string, unknown>[];
}

/**
 * 成功应答形状校验（r1.8-frozen 键名；records 逐条结构/预算校验）。
 * noop 应答同样允许携带完整规范记录（4a §1.4 L191：成功应答键集恒含 records:[完整规范记录]；
 * 「纯 noop 不推进 revision/seq」仅约束 revision/seq 不推进，未禁止 noop 携带 records）——
 * 供客户端对账/补齐本地记录，接收层按五规则处理（同 revision 正文一致 → 幂等，见 siteDataReceive 规则 3）。
 */
export function validateSiteDataSuccessResponse(body: unknown, expectedActionId: string): SiteDataValidatedResponse {
  if (!isPlainObject(body)) throw new SiteDataMutationError('response-shape', 'response must be an object');
  if (body['schemaVersion'] !== 1) throw new SiteDataMutationError('response-shape', 'response schemaVersion must be 1');
  if (typeof body['datasetEpoch'] !== 'string') throw new SiteDataMutationError('response-shape', 'response datasetEpoch must be a string');
  if (body['actionId'] !== expectedActionId) throw new SiteDataMutationError('action-id-mismatch', 'response actionId does not match the submitted action');
  if (body['status'] !== 'accepted' && body['status'] !== 'noop') throw new SiteDataMutationError('response-shape', `response status must be accepted/noop, got ${String(body['status'])}`);
  if (!isNonNegSafeInt(body['changeSeq'])) throw new SiteDataMutationError('response-shape', 'response changeSeq must be a non-negative safe integer');
  if (!Array.isArray(body['records'])) throw new SiteDataMutationError('response-shape', 'response records must be an array');
  const records = body['records'] as Record<string, unknown>[];
  // accepted/noop 一视同仁：records 存在时逐条结构/预算校验（不校验长度）。
  for (const rec of records) validateSiteDataResponseRecord(rec);
  return {
    schemaVersion: body['schemaVersion'] as number,
    datasetEpoch: body['datasetEpoch'] as string,
    actionId: body['actionId'] as string,
    status: body['status'] as 'accepted' | 'noop',
    changeSeq: body['changeSeq'] as number,
    records,
  };
}

/**
 * 错误应答（r1.8-frozen）：{message:<code>, details?:{operationIndex,field,reason,conflictCount,currentVersions,more}}。
 * details 可选且键白名单；currentVersions ≤8 条、不含 typed value（服务端职责，客户端只核形状）。
 */
export interface SiteDataErrorResponse {
  code: string;
  operationIndex?: number;
  field?: string;
  reason?: string;
  conflictCount?: number;
  currentVersions?: unknown[];
  more?: boolean;
}

export function validateSiteDataErrorResponse(body: unknown): SiteDataErrorResponse {
  if (!isPlainObject(body) || typeof body['message'] !== 'string' || body['message'].length === 0) {
    throw new SiteDataMutationError('response-shape', 'error response must be {message:<code>}');
  }
  const out: SiteDataErrorResponse = { code: body['message'] };
  if (body['details'] !== undefined) {
    const d = body['details'];
    if (!isPlainObject(d)) throw new SiteDataMutationError('response-shape', 'error details must be an object');
    for (const k of Object.keys(d)) {
      if (!['operationIndex', 'field', 'reason', 'conflictCount', 'currentVersions', 'more'].includes(k)) {
        throw new SiteDataMutationError('response-shape', `unknown error detail field: ${k}`);
      }
    }
    if (d['operationIndex'] !== undefined && !isNonNegSafeInt(d['operationIndex'])) throw new SiteDataMutationError('response-shape', 'details.operationIndex invalid');
    if (d['field'] !== undefined && typeof d['field'] !== 'string') throw new SiteDataMutationError('response-shape', 'details.field invalid');
    if (d['reason'] !== undefined && typeof d['reason'] !== 'string') throw new SiteDataMutationError('response-shape', 'details.reason invalid');
    if (d['conflictCount'] !== undefined && !isNonNegSafeInt(d['conflictCount'])) throw new SiteDataMutationError('response-shape', 'details.conflictCount invalid');
    if (d['currentVersions'] !== undefined) {
      if (!Array.isArray(d['currentVersions']) || d['currentVersions'].length > 8) {
        throw new SiteDataMutationError('response-shape', 'details.currentVersions must be an array ≤8');
      }
    }
    if (d['more'] !== undefined && typeof d['more'] !== 'boolean') throw new SiteDataMutationError('response-shape', 'details.more invalid');
    out.operationIndex = d['operationIndex'] as number | undefined;
    out.field = d['field'] as string | undefined;
    out.reason = d['reason'] as string | undefined;
    out.conflictCount = d['conflictCount'] as number | undefined;
    out.currentVersions = d['currentVersions'] as unknown[] | undefined;
    out.more = d['more'] as boolean | undefined;
  }
  return out;
}

// ---------------------------------------------------------------------------
// observe 出站辅助（母本§4.1.1/§4.4 队尾去重基准 + 能力门）
// ---------------------------------------------------------------------------

/**
 * code 观察判定（母本§4.1.1：identityFacts 范围仅 movie 的 code/und）：
 * sourceSlot 内 siteRef.kind=movie && field=code && locale=und。
 */
export function isMovieCodeUndSlot(sourceSlot: readonly unknown[]): boolean {
  if (!Array.isArray(sourceSlot) || sourceSlot.length !== 5) return false;
  const siteRef = sourceSlot[2];
  return siteRefKind(siteRef) === 'movie' && sourceSlot[3] === 'code' && sourceSlot[4] === 'und';
}

/** 能力缺失 identity-proof-facts/1 时：code 观察按普通字段走，不携带 identityFacts/proofFingerprint（4a §2.3）。 */
export function shouldOmitProofFields(capabilities: readonly string[] | undefined): boolean {
  return !capabilities?.includes(CAPABILITY_IDENTITY_PROOF_FACTS);
}

