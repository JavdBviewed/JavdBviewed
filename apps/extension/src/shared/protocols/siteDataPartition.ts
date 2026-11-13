/**
 * @file siteDataPartition.ts
 * @description 3.0 新域本地分区基础：规范 Cloud 地址、分区绑定、逻辑键规范编码与记录预算（母本§2.1/§9.2，4a §1.1/§2.4）
 * 本模块无 chrome 依赖，仅依赖 @javdb/sync-protocol 的 JCS 原语。
 */
import { jcsCanonicalBytes, jcsCanonicalize, type JcsValue } from '@javdb/sync-protocol';

/** 新域 schemaVersion（4a §2.3：精确匹配，不做窗口）。 */
export const SITE_DATA_SCHEMA_VERSION = 1;

/** 逻辑键规范字节上限（母本§2.1：整个逻辑键 ≤4096B）。 */
export const SITE_DATA_LOGICAL_KEY_MAX_BYTES = 4096;
/** 单条规范记录（含信封）预算（母本§2.1.2：64KiB / 8192 节点 / 深度32）。 */
export const SITE_DATA_RECORD_MAX_BYTES = 65536;
export const SITE_DATA_RECORD_MAX_NODES = 8192;
export const SITE_DATA_RECORD_MAX_DEPTH = 32;

/** 本地 outbox 限额（母本§7.4 建议值，4a §8-3 待实测；各取先达到者，换 epoch 不重置）。 */
export const SITE_DATA_OUTBOX_NORMAL_MAX_BYTES = 64 * 1024 * 1024;
export const SITE_DATA_OUTBOX_NORMAL_MAX_ACTIONS = 4096;
export const SITE_DATA_OUTBOX_CONTROL_MAX_BYTES = 8 * 1024 * 1024;
export const SITE_DATA_OUTBOX_CONTROL_MAX_ACTIONS = 512;

/** 10 种 record.kind 闭集（母本§3，r1.8-frozen）。 */
export const SITE_DATA_RECORD_KINDS = [
  'source-candidate',
  'source-observation',
  'source-head',
  'source-participation',
  'site-anchor',
  'binding-suggestion',
  'binding-decision',
  'subscription',
  'discovery-edge',
  'discovery-state',
] as const;
export type SiteDataRecordKind = (typeof SITE_DATA_RECORD_KINDS)[number];

export class SiteDataPartitionError extends Error {
  constructor(public readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SiteDataPartitionError';
  }
}

/**
 * 规范 Cloud 地址（母本§9.2 本地分区绑定第 1 要素）：
 * http(s) 绝对 URL，去尾部斜杠，保留端口（默认端口按 URL 标准省略）。
 */
export function normalizeCloudUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new SiteDataPartitionError('invalid-cloud-url', 'empty cloud url');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SiteDataPartitionError('invalid-cloud-url', `not a url: ${input}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SiteDataPartitionError('invalid-cloud-url', `protocol not http(s): ${parsed.protocol}`);
  }
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

/** 新域本地分区绑定（母本§9.2：规范 Cloud 地址 + instanceId + accountId + schemaVersion + datasetEpoch）。 */
export interface SiteDataCloudEndpoint {
  /** 规范 Cloud 地址（normalizeCloudUrl 输出，不得含尾部斜杠）。 */
  canonicalCloudUrl: string;
  /** 服务端实例标识（非零正十进制整数字面）。 */
  instanceId: string;
  accountId: string;
  /** 恒为 SITE_DATA_SCHEMA_VERSION。 */
  schemaVersion: number;
  /** 当前账号 epoch（不透明字符串；生成算法 4b-TBD）。 */
  datasetEpoch: string;
  /** producer 流与待发动作另绑 deviceId（母本§9.2）。 */
  deviceId: string;
}

function validateEndpointFields(endpoint: SiteDataCloudEndpoint): void {
  if (endpoint.schemaVersion !== SITE_DATA_SCHEMA_VERSION) {
    throw new SiteDataPartitionError('schema-version', `new-domain schemaVersion must be ${SITE_DATA_SCHEMA_VERSION}`);
  }
  if (normalizeCloudUrl(endpoint.canonicalCloudUrl) !== endpoint.canonicalCloudUrl) {
    throw new SiteDataPartitionError('non-canonical-cloud-url', `cloud url not canonical: ${endpoint.canonicalCloudUrl}`);
  }
  if (!/^[1-9][0-9]*$/.test(endpoint.instanceId)) {
    throw new SiteDataPartitionError('instance-id', `instanceId must be positive decimal literal: ${endpoint.instanceId}`);
  }
  if (!endpoint.accountId) throw new SiteDataPartitionError('account-id', 'accountId required');
  if (!endpoint.datasetEpoch) throw new SiteDataPartitionError('dataset-epoch', 'datasetEpoch required');
  if (!endpoint.deviceId) throw new SiteDataPartitionError('device-id', 'deviceId required');
}

/**
 * 分区 id = JCS(["id",1,canonicalCloudUrl,instanceId,accountId,schemaVersion,datasetEpoch])。
 * 六元组逐字相同 → 同分区；epoch 变化 → 新分区，旧分区完整保留不删除（4a §2.4/§9.4）。
 */
export function siteDataPartitionId(endpoint: SiteDataCloudEndpoint): string {
  validateEndpointFields(endpoint);
  return jcsCanonicalize(['id', 1, endpoint.canonicalCloudUrl, endpoint.instanceId, endpoint.accountId, endpoint.schemaVersion, endpoint.datasetEpoch]);
}

/**
 * endpoint 键 = JCS(["endpoint",1,canonicalCloudUrl,instanceId,accountId,deviceId])，不含 epoch：
 * 本地 outbox 容量按「同一连接/账号/设备」跨 epoch 合计，换 epoch 不能绕本地限额（母本§7.4，4a §8-3）。
 */
export function siteDataEndpointKey(endpoint: SiteDataCloudEndpoint): string {
  validateEndpointFields(endpoint);
  return jcsCanonicalize(['endpoint', 1, endpoint.canonicalCloudUrl, endpoint.instanceId, endpoint.accountId, endpoint.deviceId]);
}

// ---------------------------------------------------------------------------
// 逻辑键（4a §1.1，r1.8-frozen 结构）
// ---------------------------------------------------------------------------

interface LogicalKeySpec {
  memberCount: number;
  /** 字面成员约束：位置 → 允许字面集合。 */
  literals?: Array<{ index: number; values: readonly string[] }>;
}

const LOGICAL_KEY_SPECS: Record<string, LogicalKeySpec> = {
  site: { memberCount: 3 },
  legacy: { memberCount: 2, literals: [{ index: 0, values: ['video'] }] },
  work: { memberCount: 1 },
  field: { memberCount: 3 },
  'source-head': { memberCount: 2 },
  'source-participation': { memberCount: 2 },
  candidate: { memberCount: 3, literals: [{ index: 1, values: ['complete', 'partial'] }] },
  subscription: { memberCount: 2, literals: [{ index: 1, values: ['new-works'] }] },
  discovery: { memberCount: 2 },
  'discovery-state': { memberCount: 2, literals: [{ index: 1, values: ['read', 'hidden'] }] },
  decision: { memberCount: 2, literals: [{ index: 0, values: ['site', 'legacy'] }] },
  suggestion: { memberCount: 3 },
};

export interface SiteDataLogicalKey {
  label: string;
  members: readonly JcsValue[];
  /** JCS 规范文本（数组形式 ["label",1,...members]）。 */
  keyJson: string;
  /** 逻辑键规范 UTF-8 字节（母本§2.1：数据库唯一键用其规范 UTF-8 字节）。 */
  keyBytes: Uint8Array;
  /** keyBytes 的小写 hex（IDB 主键位的安全编码；与 keyBytes 一一对应）。 */
  keyHex: string;
  sizeBytes: number;
}

/** 按 4a §1.1 表构造逻辑键并做结构/限额校验；成员序即传输序。 */
export function makeSiteDataLogicalKey(label: string, members: readonly JcsValue[]): SiteDataLogicalKey {
  const spec = LOGICAL_KEY_SPECS[label];
  if (!spec) throw new SiteDataPartitionError('unknown-logical-key', `unknown logical key label: ${label}`);
  if (members.length !== spec.memberCount) {
    throw new SiteDataPartitionError('logical-key-members', `${label} expects ${spec.memberCount} members, got ${members.length}`);
  }
  for (const literal of spec.literals ?? []) {
    const value = members[literal.index];
    if (typeof value !== 'string' || !literal.values.includes(value)) {
      throw new SiteDataPartitionError('logical-key-literal', `${label}[${literal.index}] must be one of ${literal.values.join('/')}`);
    }
  }
  const array: JcsValue = [label, 1, ...members];
  const keyBytes = jcsCanonicalBytes(array);
  if (keyBytes.length > SITE_DATA_LOGICAL_KEY_MAX_BYTES) {
    throw new SiteDataPartitionError('logical-key-too-large', `logical key ${keyBytes.length}B exceeds ${SITE_DATA_LOGICAL_KEY_MAX_BYTES}B`);
  }
  return {
    label,
    members: [...members],
    keyJson: jcsCanonicalize(array),
    keyBytes,
    keyHex: bytesToHex(keyBytes),
    sizeBytes: keyBytes.length,
  };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/**
 * source-observation 记录键 = observationId 字符串本身（4a §1.2.2「记录键用 observationId（字符串）」）。
 * 非逻辑键数组：本地唯一键位取其 UTF-8 规范字节 hex；前缀 'o:' 与逻辑键数组的规范字节 hex
 * （JCS 数组恒以 '['=0x5b 起始，keyHex 必以 '5b' 开头）显式区分，保持一一对应。
 */
export function observationIdKeyHex(observationId: string): string {
  return `o:${bytesToHex(new TextEncoder().encode(observationId))}`;
}

/** 构造 source-observation 本地键（observationId 必须 64-hex；wire 键即该字符串）。 */
export function makeSiteDataObservationKey(observationId: string): SiteDataLogicalKey {
  if (!/^[0-9a-f]{64}$/.test(observationId)) {
    throw new SiteDataPartitionError('observation-id', `observationId must be 64-hex, got ${observationId}`);
  }
  const keyBytes = new TextEncoder().encode(observationId);
  return {
    label: 'observation-id',
    members: [observationId],
    keyJson: observationId,
    keyBytes,
    keyHex: observationIdKeyHex(observationId),
    sizeBytes: keyBytes.length,
  };
}

// ---------------------------------------------------------------------------
// 记录信封与预算（4a §1.2，r1.8-frozen）
// ---------------------------------------------------------------------------

export interface SiteDataRecord {
  schemaVersion: 1;
  kind: SiteDataRecordKind;
  key: SiteDataLogicalKey;
  /** 创建从 1 起；墓碑不等于 0。 */
  revision: number;
  deleted: boolean;
  /** 活记录必填；墓碑保留原值。 */
  payload: JcsValue | null;
  /** 本地写入时间戳（本地字段，不进 wire 信封）。 */
  updatedAt: number;
}

/** 记录信封 = 传输形状 {kind,key,revision,deleted,payload}（母本§6）；source-observation 的键为 observationId 字符串。 */
export function siteDataRecordEnvelope(record: SiteDataRecord): JcsValue {
  return {
    kind: record.kind,
    key: record.kind === 'source-observation'
      ? (record.key.members[0] as string)
      : [record.key.label, 1, ...record.key.members],
    revision: record.revision,
    deleted: record.deleted,
    payload: record.payload ?? null,
  };
}

export interface JcsStats {
  /** 规范 UTF-8 字节数。 */
  bytes: number;
  /** 容器嵌套峰值（与 strictJson 同口径：每值/每容器/每对象成员名各 1 节点）。 */
  depth: number;
  nodes: number;
}

/** JCS 规范字节/深度/节点计数（与 strictJson 限额同口径，母本§2.1.2）。 */
export function jcsStats(value: JcsValue): JcsStats {
  const state = { peak: 0, nodes: 0 };
  walkJcs(value, 0, state);
  return { bytes: jcsCanonicalBytes(value).length, depth: state.peak, nodes: state.nodes };
}

function walkJcs(value: JcsValue, containerDepth: number, state: { peak: number; nodes: number }): void {
  state.nodes += 1;
  if (Array.isArray(value)) {
    const next = containerDepth + 1;
    if (next > state.peak) state.peak = next;
    for (const item of value) walkJcs(item, next, state);
  } else if (value !== null && typeof value === 'object') {
    const next = containerDepth + 1;
    if (next > state.peak) state.peak = next;
    for (const entry of Object.entries(value)) {
      state.nodes += 1;
      walkJcs(entry[1], next, state);
    }
  }
}

/** 整记录（含信封）预算与完整性检查（母本§2.1.2/§6）。 */
export function validateSiteDataRecordBudget(record: SiteDataRecord): void {
  if (record.schemaVersion !== SITE_DATA_SCHEMA_VERSION) {
    throw new SiteDataPartitionError('schema-version', 'record schemaVersion mismatch');
  }
  if (!(SITE_DATA_RECORD_KINDS as readonly string[]).includes(record.kind)) {
    throw new SiteDataPartitionError('record-kind', `unknown record kind: ${record.kind}`);
  }
  if (!Number.isInteger(record.revision) || record.revision < 1) {
    throw new SiteDataPartitionError('revision', `revision must be a positive safe integer, got ${record.revision}`);
  }
  if (!record.deleted && record.payload === null) {
    throw new SiteDataPartitionError('payload-required', 'live record requires payload');
  }
  const stats = jcsStats(siteDataRecordEnvelope(record));
  if (stats.bytes > SITE_DATA_RECORD_MAX_BYTES) {
    throw new SiteDataPartitionError('record-budget', `record ${stats.bytes}B exceeds ${SITE_DATA_RECORD_MAX_BYTES}B`);
  }
  if (stats.nodes > SITE_DATA_RECORD_MAX_NODES) {
    throw new SiteDataPartitionError('record-budget', `record ${stats.nodes} nodes exceeds ${SITE_DATA_RECORD_MAX_NODES}`);
  }
  if (stats.depth > SITE_DATA_RECORD_MAX_DEPTH) {
    throw new SiteDataPartitionError('record-budget', `record depth ${stats.depth} exceeds ${SITE_DATA_RECORD_MAX_DEPTH}`);
  }
}

// ---------------------------------------------------------------------------
// opaque 区（4a §6.1 第 1 行：未知 site 完整规范记录 + 依赖引用 + 墓碑）
// ---------------------------------------------------------------------------

/**
 * 未适配站点收到的完整规范记录，原样保留（母本§6.1：不渲染未知 URL、不调该站动作）。
 * record 为完整信封对象（含 kind/key/revision/deleted/payload）。
 */
export interface SiteDataOpaqueRecord {
  schemaVersion: 1;
  /** 记录键内站点 id（只作展示与重放定位，不据此过滤）。 */
  siteId: string;
  record: JcsValue;
  /** 提交该记录的 transport cursor（同事务推进的依据）。 */
  cursor: string;
  committedAt: number;
}
