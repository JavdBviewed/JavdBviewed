/**
 * @file siteDataBootstrap.ts
 * @description 3.0 新域受控 bootstrap 与 changes 增量拉取（4a §1.6/§3.2/§4.5，母本§9.1/§7.2.1）：
 * - 受控 bootstrap：POST /v1/site-data/bootstrap → 落盘会话（bootstrapId/epoch/watermark=H）→
 *   页循环 GET /v1/site-data/bootstrap/{id}?pageToken= → 逐页：strict JSON → 形状校验 →
 *   五规则判定（复用 slice 5 decideSiteDataReceive，含镜像修复）+ opaque 路由 → 单事务提交；
 *   末页（nextPageToken===null）：transport cursor = changesCursor（=H）+ bootstrap 完成标记同事务；
 *   末页合法空可完成（D11）；空数据集（POST 应答 pageToken=null）零页直接完成。
 * - changes 增量：GET /v1/site-data/changes?cursor=transport → 单事务不拆页 → 逐记录五规则 + opaque →
 *   整页原子提交成功才把 transport cursor 推进到 nextCursor（坏页零写、游标不动，从原 cursor 重拉，
 *   服务端同页重试内容相同，4a §1.6）。
 * - opaque 路由（4a §6.1 第 1 行）：服务端已注册而客户端未适配的站点 → 完整规范记录 + 依赖 + 墓碑
 *   按信封/键结构存入 opaque 区，同事务持久化后游标才推进；不写站点 consumer 完成标记（不消费、
 *   不渲染未知 URL、不调该站动作）；opaque 预算不足 → 停止推进并明确容量，不淘汰未消费数据。
 * - 409 cursor-reset-required：先核当前 epoch（capabilities）；同 epoch 仅受控 bootstrap 修复
 *   游标/镜像，保留有效 pending 及原 action/stream；epoch 确已变化才隔离旧 pending 再受控 bootstrap
 *   （4a §3.2/§4.3）。
 * - ACK 水位永不推进 transport cursor（slice 5 ACK 路径职责；本模块只处理拉取，母本§7.2.1 游标段）。
 * - 无真实网络：transport 可注入（测试用内存实现，生产接线在后续集成切片）。
 */
import { jcsCanonicalBytes, strictParse, type JcsValue } from '@javdb/sync-protocol';
import type { SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import { SiteDataPartitionError } from '../../shared/protocols/siteDataPartition';
import { decideSiteDataReceive, siteDataKeyForReceivedRecord } from './siteDataReceive';
import { applySiteDataDownlinkRecords } from './siteDataSourceApply';
import {
  validateSiteDataErrorResponse,
  validateSiteDataResponseRecord,
} from './siteDataOperations';
import type { SiteDataTransportResponse } from './siteDataMutation';
import * as db from '../../platform/storage/siteDataDatabase';
import { VIDEO_SITE_IDS } from '../siteSupport/domain/dataKinds';

// ---------------------------------------------------------------------------
// 限额与本地默认（4a §1.6 字面：页 ≤100 条/1MiB；changes 页 ≤2MiB；通用回包 2MiB）
// ---------------------------------------------------------------------------

export const SITE_DATA_BOOTSTRAP_PAGE_MAX_RECORDS = 100;
export const SITE_DATA_BOOTSTRAP_PAGE_MAX_BYTES = 1048576; // 1MiB（4a §1.6 bootstrap 页）
export const SITE_DATA_CHANGES_PAGE_MAX_BYTES = 2097152; // 2MiB（4a §1.6 changes 页）
export const SITE_DATA_PULL_RESPONSE_MAX_BYTES = 2097152; // 2MiB 通用回包
/** opaque 区本地字节预算：契约只要求「明确容量 + 不淘汰未消费数据」（4a §6.1），未给字面值 → 本地实现默认。 */
export const SITE_DATA_OPAQUE_DEFAULT_MAX_BYTES = 32 * 1024 * 1024;

/**
 * 本构建已适配站点 siteId 闭集（4a §6.1「注册扩展不是协议破坏」）：
 * 从站点名册派生（`features/siteSupport/domain/dataKinds.ts` 的 `VIDEO_SITE_IDS` = 名册里带
 * 影片数据的站点），与 features/siteSupport/adapters 内建 adapter 的 siteId 字面一致。
 * **新增影片站只需在站点名册登记种类**，这里自动跟随，不再需要手动往本集合补一项——
 * 以前「忘了加→该站记录全落 opaque 区不消费」的坑由 `siteIdentitySingleSource.test.ts` 的
 * 「名册 = 已适配站点集合」用例当场拦住。
 */
export const BUILT_IN_ADAPTED_SITE_IDS: readonly string[] = VIDEO_SITE_IDS;

/** LegacyRef 种子（旧域 video 身份）= 核心域，不是「未适配站点」：按已适配路由处理。 */
const LEGACY_SITE_ID = 'legacy';

// ---------------------------------------------------------------------------
// 错误与 transport
// ---------------------------------------------------------------------------

export class SiteDataBootstrapError extends Error {
  constructor(public readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SiteDataBootstrapError';
  }
}

export interface SiteDataPullTransport {
  /** POST /v1/site-data/bootstrap（空 body；账号取自会话）。 */
  postBootstrap(): Promise<SiteDataTransportResponse>;
  /** GET /v1/site-data/bootstrap/{id}?pageToken=（同页重试幂等，服务端保证同页内容相同）。 */
  getBootstrapPage(bootstrapId: string, pageToken: string): Promise<SiteDataTransportResponse>;
  /** GET /v1/site-data/changes?cursor=（cursor 缺省 = 起始位；单事务不拆页）。 */
  getChanges(cursor?: string): Promise<SiteDataTransportResponse>;
  /** GET /v1/site-data/capabilities（cursor-reset 修复时核当前 epoch 用；可选实现）。 */
  getCapabilities?(): Promise<SiteDataTransportResponse>;
}

// ---------------------------------------------------------------------------
// 记录 → siteId 路由（4a §6.1 第 1 行「按信封/键结构」）
// ---------------------------------------------------------------------------

/** SiteRef 五成员字面校验（4a §1.1）；失败 = 记录 schema 违规（整页拒绝，同 slice 5 record-schema 族）。 */
function requireSiteRef(value: unknown, what: string): string {
  if (!Array.isArray(value) || value[0] !== 'site' || value[1] !== 1 || value.length !== 5
    || typeof value[2] !== 'string' || value[2].length === 0) {
    throw new SiteDataPartitionError('record-schema', `${what}: SiteRef must be ["site",1,siteId,kind,externalId]`);
  }
  return value[2];
}

/** SourceSlot 五成员 → 其 SiteRef 的 siteId（4a §1.1 ["field",1,siteRef,field,locale]）。 */
function siteIdFromSourceSlot(value: unknown, what: string): string {
  if (!Array.isArray(value) || value[0] !== 'field' || value[1] !== 1 || value.length !== 5) {
    throw new SiteDataPartitionError('record-schema', `${what}: SourceSlot must be ["field",1,siteRef,field,locale]`);
  }
  return requireSiteRef(value[2], `${what}: sourceSlot.siteRef`);
}

/**
 * 从记录键结构（source-observation 取信封 payload.sourceSlot）提取站点身份：
 * 返回 siteId，或 LEGACY_SITE_ID（LegacyRef 种子 = 核心域）。结构不符 = record-schema（整页拒绝）。
 */
export function siteIdFromSiteDataRecord(kind: string, key: unknown, payload: unknown): string {
  switch (kind) {
    case 'site-anchor':
      // key = movie SiteRef（5 成员直列）
      return requireSiteRef(key, 'site-anchor key');
    case 'source-candidate': {
      // key = ["candidate",1,sourceSlot,coverage,valueFingerprint]
      if (!Array.isArray(key) || key[0] !== 'candidate' || key[1] !== 1 || key.length !== 5) {
        throw new SiteDataPartitionError('record-schema', 'source-candidate key must be ["candidate",1,sourceSlot,coverage,valueFingerprint]');
      }
      return siteIdFromSourceSlot(key[2], 'source-candidate key.sourceSlot');
    }
    case 'source-observation': {
      // key = observationId 字符串（站点身份不在键内）→ 信封 payload.sourceSlot
      if (typeof key !== 'string') {
        throw new SiteDataPartitionError('record-schema', 'source-observation key must be an observationId string');
      }
      const slot = (payload as { sourceSlot?: unknown } | null | undefined)?.sourceSlot;
      return siteIdFromSourceSlot(slot, 'source-observation payload.sourceSlot');
    }
    case 'source-head':
    case 'source-participation': {
      // key = ["source-head"|"source-participation",1,streamId,sourceSlot]
      if (!Array.isArray(key) || key[0] !== kind || key[1] !== 1 || key.length !== 4) {
        throw new SiteDataPartitionError('record-schema', `${kind} key must be ["${kind}",1,streamId,sourceSlot]`);
      }
      return siteIdFromSourceSlot(key[3], `${kind} key.sourceSlot`);
    }
    case 'subscription': {
      // key = ["subscription",1,actorSiteRef,"new-works"]
      if (!Array.isArray(key) || key[0] !== 'subscription' || key[1] !== 1 || key.length !== 4) {
        throw new SiteDataPartitionError('record-schema', 'subscription key must be ["subscription",1,actorSiteRef,"new-works"]');
      }
      return requireSiteRef(key[2], 'subscription key.actorSiteRef');
    }
    case 'discovery-edge': {
      // key = ["discovery",1,movieSiteRef,subscriptionKey]
      if (!Array.isArray(key) || key[0] !== 'discovery' || key[1] !== 1 || key.length !== 4) {
        throw new SiteDataPartitionError('record-schema', 'discovery-edge key must be ["discovery",1,movieSiteRef,subscriptionKey]');
      }
      return requireSiteRef(key[2], 'discovery-edge key.movieSiteRef');
    }
    case 'discovery-state': {
      // key = ["discovery-state",1,workKey,"read"|"hidden"]；workKey = ["work",1,seedRef]
      if (!Array.isArray(key) || key[0] !== 'discovery-state' || key[1] !== 1 || key.length !== 4) {
        throw new SiteDataPartitionError('record-schema', 'discovery-state key must be ["discovery-state",1,workKey,"read"|"hidden"]');
      }
      const seedRef = (Array.isArray(key[2]) && key[2][0] === 'work' && key[2][1] === 1) ? key[2][2] : undefined;
      if (Array.isArray(seedRef) && seedRef[0] === 'site') return requireSiteRef(seedRef, 'discovery-state workKey.seedRef');
      if (Array.isArray(seedRef) && seedRef[0] === 'legacy') return LEGACY_SITE_ID;
      throw new SiteDataPartitionError('record-schema', 'discovery-state workKey seedRef must be a SiteRef or LegacyRef');
    }
    case 'binding-suggestion': {
      // key = ["suggestion",1,subjectRef,targetWorkKey,evidenceFingerprint]
      if (!Array.isArray(key) || key[0] !== 'suggestion' || key[1] !== 1 || key.length !== 5) {
        throw new SiteDataPartitionError('record-schema', 'binding-suggestion key must be ["suggestion",1,subjectRef,targetWorkKey,evidenceFingerprint]');
      }
      const subjectRef = key[2];
      if (Array.isArray(subjectRef) && subjectRef[0] === 'site') return requireSiteRef(subjectRef, 'binding-suggestion key.subjectRef');
      if (Array.isArray(subjectRef) && subjectRef[0] === 'legacy') return LEGACY_SITE_ID;
      throw new SiteDataPartitionError('record-schema', 'binding-suggestion subjectRef must be a SiteRef or LegacyRef');
    }
    case 'binding-decision': {
      // key = ["decision",1,"site"|"legacy",subjectRef]
      if (!Array.isArray(key) || key[0] !== 'decision' || key[1] !== 1 || key.length !== 4) {
        throw new SiteDataPartitionError('record-schema', 'binding-decision key must be ["decision",1,"site"|"legacy",subjectRef]');
      }
      if (key[1] === 1 && key[2] === 'site') return requireSiteRef(key[3], 'binding-decision key.subjectRef');
      if (key[2] === 'legacy') return LEGACY_SITE_ID;
      throw new SiteDataPartitionError('record-schema', 'binding-decision subject member must be "site" or "legacy"');
    }
    default:
      throw new SiteDataPartitionError('record-schema', `no site routing for record kind: ${kind}`);
  }
}

// ---------------------------------------------------------------------------
// 拉取记录分类：已适配（含 legacy）走五规则；未适配站点 → opaque
// ---------------------------------------------------------------------------

export interface SiteDataPullWireRecord {
  kind: string;
  key: unknown;
  revision: number;
  deleted: boolean;
  payload: unknown;
}

export interface SiteDataPullClassification {
  /** 已适配（含 legacy 核心域）记录：五规则 → records 区（keyHex 预解析，schema 先拒）。 */
  adapted: (SiteDataPullWireRecord & { keyHex: string })[];
  /** 未适配站点记录：完整规范信封 → opaque 区（同事务持久化后游标才推进，4a §6.1）。 */
  opaque: { siteId: string; record: JcsValue; cursor: string }[];
}

/**
 * 逐记录路由（changes/bootstrap 不按客户端已知 site 过滤，母本§6.1：两区都收下，只是去处不同）。
 * 任一记录键结构违规 = record-schema 整页拒绝（schema 先拒，不做 strip-then-compare 掩盖）。
 */
export function classifySiteDataPullRecords(
  records: readonly SiteDataPullWireRecord[],
  adaptedSiteIds: ReadonlySet<string>,
  cursor: string,
): SiteDataPullClassification {
  const adapted: SiteDataPullClassification['adapted'] = [];
  const opaque: SiteDataPullClassification['opaque'] = [];
  for (const rec of records) {
    const siteId = siteIdFromSiteDataRecord(rec.kind, rec.key, rec.payload);
    if (siteId === LEGACY_SITE_ID || adaptedSiteIds.has(siteId)) {
      const keyHex = siteDataKeyForReceivedRecord(rec.kind, rec.key).keyHex;
      adapted.push({ ...rec, keyHex });
    } else {
      opaque.push({ siteId, record: rec as unknown as JcsValue, cursor });
    }
  }
  return { adapted, opaque };
}

// ---------------------------------------------------------------------------
// 应答 strict 解析 + 形状校验（入口次序：原始字节 → 限额 → strict token → schema，4a §2.1.1）
// ---------------------------------------------------------------------------

function isNonNegSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function strictParsePullBody(res: SiteDataTransportResponse, maxBytes: number): unknown {
  if (res.outcomeUnknown) {
    throw new SiteDataBootstrapError('transport-unknown', 'pull transport outcome unknown; do not advance cursor');
  }
  if (res.bodyBytes.length > maxBytes) {
    throw new SiteDataBootstrapError('page-too-large', `page ${res.bodyBytes.length}B exceeds ${maxBytes}B`);
  }
  let parsed: { value?: unknown };
  try {
    parsed = strictParse(res.bodyBytes, { maxDepth: 32, maxNodes: 65536, maxBytes });
  } catch (e) {
    throw new SiteDataBootstrapError('page-parse', `strict json fail: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parsed.value;
}

/**
 * 非 2xx 拉取应答 → 契约错误码路由（4a §4.3 错误码全表拉取相关行）。
 * 2xx = 正常返回（void）；非 2xx = 抛错。声明 void 而非 never：TS 5.9 对「bare never 调用语句」
 * 后的 type guard 收窄有已知误判（守卫后 body 仍报 unknown），void 语义同样准确。
 */
function routePullError(res: SiteDataTransportResponse, context: string): void {
  if (res.outcomeUnknown) {
    throw new SiteDataBootstrapError('transport-unknown', `${context}: transport outcome unknown; keep cursor`);
  }
  if (res.status >= 200 && res.status < 300) return undefined as never;
  let code = `http-${res.status}`;
  let reason: string | undefined;
  try {
    const parsed = strictParse(res.bodyBytes, { maxDepth: 32, maxNodes: 65536, maxBytes: SITE_DATA_PULL_RESPONSE_MAX_BYTES });
    const err = validateSiteDataErrorResponse(parsed.value);
    code = err.code;
    reason = err.reason;
  } catch {
    // 错误形状不可解析：按 HTTP 状态保守分类（不推进游标）。
  }
  let mapped: string;
  if (res.status === 401 || res.status === 403) mapped = 'auth';
  else if (res.status === 410 && code === 'site-data-bootstrap-expired') mapped = 'bootstrap-expired';
  else if (res.status === 404 && code === 'site-data-bootstrap-not-found') mapped = 'bootstrap-not-found';
  else if (res.status === 409 && code === 'site-data-cursor-reset-required') mapped = 'cursor-reset-required';
  else if (res.status === 409 && code === 'site-data-epoch-mismatch') mapped = 'epoch-mismatch';
  else if (res.status === 409 && code === 'site-data-capacity-exceeded') mapped = 'bootstrap-capacity';
  else mapped = 'pull-error';
  throw new SiteDataBootstrapError(mapped, `${context} ${res.status} ${code}${reason ? ` (${reason})` : ''}`);
}

/** POST /v1/site-data/bootstrap 应答形状（4a §1.6 键名 4a-new）。 */
export function parseSiteDataBootstrapInit(res: SiteDataTransportResponse, expectedEpoch: string): {
  bootstrapId: string;
  epoch: string;
  watermark: string;
  pageToken: string | null;
} {
  routePullError(res, 'bootstrap');
  const body = strictParsePullBody(res, SITE_DATA_PULL_RESPONSE_MAX_BYTES);
  if (!isPlainObject(body)) throw new SiteDataBootstrapError('bootstrap-shape', 'bootstrap response must be an object');
  const bootstrapId = body['bootstrapId'];
  const datasetEpoch = body['datasetEpoch'];
  const watermark = body['watermark'];
  const pageToken = body['pageToken'];
  const pageSize = body['pageSize'];
  if (typeof bootstrapId !== 'string' || bootstrapId.length === 0) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'bootstrapId required');
  }
  // epoch 先核（4a §3.2「先核当前 epoch」）：不匹配 → 零写（会话不落盘）。
  if (datasetEpoch !== expectedEpoch) {
    throw new SiteDataBootstrapError('epoch-mismatch', `bootstrap epoch ${String(datasetEpoch)} does not match current ${expectedEpoch}`);
  }
  if (typeof watermark !== 'string' || watermark.length === 0) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'watermark (H) required');
  }
  if (pageToken !== null && typeof pageToken !== 'string') {
    throw new SiteDataBootstrapError('bootstrap-shape', 'pageToken must be a string or null');
  }
  if (pageSize !== undefined && !isNonNegSafeInt(pageSize)) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'pageSize must be a non-negative safe integer');
  }
  return { bootstrapId, epoch: datasetEpoch as string, watermark: watermark as string, pageToken: pageToken as string | null };
}

export interface SiteDataBootstrapPage {
  bootstrapId: string;
  epoch: string;
  watermark: string;
  records: SiteDataPullWireRecord[];
  nextPageToken: string | null;
  /** 末页必填且 = H（4a §1.6 changesCursor(末页=H)）。 */
  changesCursor: string | null;
}

/** GET /v1/site-data/bootstrap/{id} 页形状（4a §1.6：页 ≤100 条/1MiB；同页重试内容相同）。 */
export function parseSiteDataBootstrapPage(
  res: SiteDataTransportResponse,
  session: { bootstrapId: string; epoch: string; watermark: string },
): SiteDataBootstrapPage {
  routePullError(res, 'bootstrap-page');
  const body = strictParsePullBody(res, SITE_DATA_BOOTSTRAP_PAGE_MAX_BYTES);
  if (!isPlainObject(body)) throw new SiteDataBootstrapError('bootstrap-shape', 'bootstrap page must be an object');
  if (body['bootstrapId'] !== session.bootstrapId) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'page bootstrapId does not match session');
  }
  if (body['epoch'] !== session.epoch) {
    throw new SiteDataBootstrapError('epoch-mismatch', `page epoch ${String(body['epoch'])} does not match session ${session.epoch}`);
  }
  if (body['watermark'] !== session.watermark) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'page watermark does not match session H');
  }
  const records = body['records'];
  if (!Array.isArray(records) || records.length > SITE_DATA_BOOTSTRAP_PAGE_MAX_RECORDS) {
    throw new SiteDataBootstrapError('bootstrap-shape', `page records must be an array ≤${SITE_DATA_BOOTSTRAP_PAGE_MAX_RECORDS}`);
  }
  const wire: SiteDataPullWireRecord[] = [];
  for (const rec of records) {
    if (!isPlainObject(rec)) throw new SiteDataBootstrapError('bootstrap-shape', 'page record must be an object');
    try {
      validateSiteDataResponseRecord(rec);
    } catch {
      throw new SiteDataBootstrapError('record-schema', `page record invalid: ${rec && typeof rec === 'object' ? String(rec['kind']) : ''}`);
    }
    wire.push({
      kind: String(rec['kind']),
      key: rec['key'],
      revision: Number(rec['revision']),
      deleted: Boolean(rec['deleted']),
      payload: rec['payload'],
    });
  }
  const nextPageToken = body['nextPageToken'];
  if (nextPageToken !== null && typeof nextPageToken !== 'string') {
    throw new SiteDataBootstrapError('bootstrap-shape', 'nextPageToken must be a string or null');
  }
  const changesCursor = body['changesCursor'];
  const isFinal = nextPageToken === null;
  if (isFinal) {
    // 末页必填且 = H（changesCursor(末页=H)）；合法空页同样必须携带（D11 空数据合法完成）。
    if (typeof changesCursor !== 'string' || changesCursor.length === 0) {
      throw new SiteDataBootstrapError('bootstrap-shape', 'final page requires changesCursor = H');
    }
    if (changesCursor !== session.watermark) {
      throw new SiteDataBootstrapError('bootstrap-shape', `final page changesCursor ${changesCursor} does not equal H ${session.watermark}`);
    }
  } else if (changesCursor !== undefined && changesCursor !== null && changesCursor !== session.watermark) {
    throw new SiteDataBootstrapError('bootstrap-shape', 'non-final page changesCursor must be absent or equal H');
  }
  return {
    bootstrapId: session.bootstrapId,
    epoch: session.epoch,
    watermark: session.watermark,
    records: wire,
    nextPageToken: nextPageToken as string | null,
    changesCursor: isFinal ? (changesCursor as string) : null,
  };
}

export interface SiteDataChangesPage {
  cursor: string;
  nextCursor: string;
  epoch: string;
  changeSeqs: number[];
  records: SiteDataPullWireRecord[];
}

/** GET /v1/site-data/changes 应答形状（4a §1.6：按事务 changeSeq 增量、单事务不拆页、页 ≤2MiB）。 */
export function parseSiteDataChangesPage(res: SiteDataTransportResponse, expectedCursor: string, expectedEpoch: string): SiteDataChangesPage {
  routePullError(res, 'changes');
  const body = strictParsePullBody(res, SITE_DATA_CHANGES_PAGE_MAX_BYTES);
  if (!isPlainObject(body)) throw new SiteDataBootstrapError('changes-shape', 'changes response must be an object');
  if (typeof body['cursor'] !== 'string' || body['cursor'] !== expectedCursor) {
    throw new SiteDataBootstrapError('changes-cursor-mismatch', `response cursor ${String(body['cursor'])} does not match requested ${expectedCursor}`);
  }
  if (body['epoch'] !== expectedEpoch) {
    throw new SiteDataBootstrapError('epoch-mismatch', `changes epoch ${String(body['epoch'])} does not match current ${expectedEpoch}`);
  }
  const nextCursor = body['nextCursor'];
  if (typeof nextCursor !== 'string' || nextCursor.length === 0) {
    throw new SiteDataBootstrapError('changes-shape', 'nextCursor required (空响应推进游标被禁，母本§9.1)');
  }
  const changes = body['changes'];
  if (!Array.isArray(changes)) throw new SiteDataBootstrapError('changes-shape', 'changes must be an array');
  const changeSeqs: number[] = [];
  const records: SiteDataPullWireRecord[] = [];
  for (const change of changes) {
    if (!isPlainObject(change)) throw new SiteDataBootstrapError('changes-shape', 'change entry must be an object');
    if (!isNonNegSafeInt(change['changeSeq'])) throw new SiteDataBootstrapError('changes-shape', 'changeSeq must be a non-negative safe integer');
    changeSeqs.push(change['changeSeq'] as number);
    const recs = change['records'];
    if (!Array.isArray(recs)) throw new SiteDataBootstrapError('changes-shape', 'change records must be an array');
    for (const rec of recs) {
      if (!isPlainObject(rec)) throw new SiteDataBootstrapError('changes-shape', 'change record must be an object');
      try {
        validateSiteDataResponseRecord(rec);
      } catch {
        throw new SiteDataBootstrapError('record-schema', `change record invalid: ${String(rec['kind'])}`);
      }
      records.push({
        kind: String(rec['kind']),
        key: rec['key'],
        revision: Number(rec['revision']),
        deleted: Boolean(rec['deleted']),
        payload: rec['payload'],
      });
    }
  }
  // 防御性停滞检查：有事务却 cursor 不前进 = 无限重放（契约要求连续 cursor 按 changeSeq 增量推进）。
  if (records.length > 0 && nextCursor === expectedCursor) {
    throw new SiteDataBootstrapError('changes-cursor-stalled', 'non-empty changes page did not advance cursor');
  }
  return { cursor: expectedCursor, nextCursor, epoch: expectedEpoch, changeSeqs, records };
}

// ---------------------------------------------------------------------------
// 拉取器：受控 bootstrap + changes 增量 + cursor-reset 修复
// ---------------------------------------------------------------------------

export interface SiteDataBootstrapOptions {
  endpoint: SiteDataCloudEndpoint;
  transport: SiteDataPullTransport;
  /** 本构建已适配 siteId 集合；缺省 = 内建三站。 */
  adaptedSiteIds?: readonly string[];
  /** opaque 区字节预算；缺省 = 本地默认（明确容量，不淘汰）。 */
  opaqueMaxBytes?: number;
  /** 410/404 受控重启次数上限（默认 1；服务端实例 ≤2/TTL 30min 为最终约束）。 */
  maxRestarts?: number;
  now?: () => number;
}

export interface SiteDataBootstrapOutcome {
  /** 完成后的 transport cursor（= H / changesCursor），后续 changes 从此位拉。 */
  changesCursor: string;
  pages: number;
  savedCount: number;
  idempotentCount: number;
  skippedLower: number;
  opaqueCount: number;
}

export interface SiteDataPullPageOutcome {
  nextCursor: string;
  changeSeqs: number[];
  savedCount: number;
  idempotentCount: number;
  skippedLower: number;
  opaqueCount: number;
}

export class SiteDataBootstrapPuller {
  private readonly adaptedSet: ReadonlySet<string>;

  constructor(private readonly opts: SiteDataBootstrapOptions) {
    this.adaptedSet = new Set(opts.adaptedSiteIds ?? BUILT_IN_ADAPTED_SITE_IDS);
  }

  /** 当前分区拉取状态（只读诊断：transport cursor / bootstrap 会话 / 完成标记）。 */
  async readState(): Promise<{
    transportCursor: string | undefined;
    bootstrap: db.SiteDataBootstrapSession | undefined;
    bootstrapCompletion: { epoch: string; watermark: string; completedAt: number } | undefined;
  }> {
    const { endpoint } = this.opts;
    const [transportCursor, bootstrap, bootstrapCompletion] = await Promise.all([
      db.getSiteDataCursor(endpoint, 'transport'),
      db.readSiteDataBootstrapSession(endpoint),
      db.readSiteDataBootstrapCompletion(endpoint),
    ]);
    return { transportCursor, bootstrap, bootstrapCompletion };
  }

  /**
   * 受控 bootstrap（4a §1.6/§3.2）：POST 落会话 → 页循环五规则+opaque 单事务提交 →
   * 末页 cursor=H + 完成标记同事务。410/404 → 清会话受控重启（丢本轮临时页，不清旧库）。
   * 已有镜像时 = 修复：五规则对既有本地记录逐条对照（更高 rev 保留本地、同 rev 同正文幂等、
   * 同 rev 异正文完整性错误整页拒绝）；outbox 全程不触碰（staging 不覆盖 outbox）。
   */
  async runBootstrap(): Promise<SiteDataBootstrapOutcome> {
    let restarts = 0;
    for (;;) {
      try {
        return await this.bootstrapOnce();
      } catch (e) {
        if (e instanceof SiteDataBootstrapError && (e.code === 'bootstrap-expired' || e.code === 'bootstrap-not-found')) {
          await db.clearSiteDataBootstrapSession(this.opts.endpoint);
          if (restarts >= (this.opts.maxRestarts ?? 1)) throw e;
          restarts += 1;
          continue;
        }
        throw e;
      }
    }
  }

  private async bootstrapOnce(): Promise<SiteDataBootstrapOutcome> {
    const { endpoint } = this.opts;
    const init = parseSiteDataBootstrapInit(await this.opts.transport.postBootstrap(), endpoint.datasetEpoch);
    await db.commitSiteDataBootstrapSession(endpoint, init);

    // 空数据集：pageToken=null → 零页直接完成（D11 合法完成）：cursor=H + 完成标记同事务。
    if (init.pageToken === null) {
      await db.commitSiteDataPullPage(endpoint, {
        dispositions: [],
        cursor: init.watermark,
        bootstrapCompletion: { epoch: endpoint.datasetEpoch, watermark: init.watermark },
        now: this.now(),
      });
      return { changesCursor: init.watermark, pages: 0, savedCount: 0, idempotentCount: 0, skippedLower: 0, opaqueCount: 0 };
    }

    let pageToken = init.pageToken as string;
    let pages = 0;
    let savedCount = 0;
    let idempotentCount = 0;
    let skippedLower = 0;
    let opaqueCount = 0;
    for (;;) {
      const page = parseSiteDataBootstrapPage(
        await this.opts.transport.getBootstrapPage(init.bootstrapId, pageToken),
        { bootstrapId: init.bootstrapId, epoch: endpoint.datasetEpoch, watermark: init.watermark },
      );
      const isFinal = page.nextPageToken === null;
      const pageCursor = isFinal ? (page.changesCursor as string) : pageToken;
      const { adapted, opaque } = classifySiteDataPullRecords(page.records, this.adaptedSet, pageCursor);
      await this.checkOpaqueCapacity(opaque);
      const snapshot = await db.readSiteDataReceiveSnapshot(endpoint, adapted.map(rec => rec.keyHex));
      const decision = decideSiteDataReceive({
        records: adapted,
        locals: snapshot.locals,
        slots: snapshot.slots,
        now: this.now(),
      });
      // 末页：transport cursor = changesCursor（=H）+ bootstrap 完成标记，与记录写入同事务（母本§9.2）。
      await db.commitSiteDataPullPage(endpoint, {
        dispositions: decision.dispositions,
        opaque,
        participationUpdates: decision.participationUpdates,
        cursor: isFinal ? page.changesCursor as string : undefined,
        bootstrapCompletion: isFinal ? { epoch: endpoint.datasetEpoch, watermark: init.watermark } : undefined,
        now: this.now(),
      });
      // 记录已确认落库后，把云端订阅/发现记录回写到本地业务 store（不回滚已提交的记录）。
      await applySiteDataDownlinkRecords(decision.dispositions.flatMap(d => d.status === 'save' && d.record ? [d.record] : []), this.now());
      pages += 1;
      savedCount += decision.savedCount;
      idempotentCount += decision.idempotentCount;
      skippedLower += decision.skippedLower.length;
      opaqueCount += opaque.length;
      if (isFinal) {
        return { changesCursor: page.changesCursor as string, pages, savedCount, idempotentCount, skippedLower, opaqueCount };
      }
      pageToken = page.nextPageToken as string;
    }
  }

  /**
   * 拉一个 changes 页（4a §1.6/§3.2）：读 transport cursor → GET → 形状/epoch 校验 →
   * 五规则 + opaque → 整页原子提交并推进 cursor。任何失败 = 零写、cursor 不动（从原 cursor 重拉）。
   * 无 transport cursor（未 bootstrap / 被清）→ bootstrap-required（先受控 bootstrap，母本§9.2）。
   */
  async pullChangesPage(): Promise<SiteDataPullPageOutcome> {
    const { endpoint } = this.opts;
    const cursor = await db.getSiteDataCursor(endpoint, 'transport');
    if (cursor === undefined) {
      throw new SiteDataBootstrapError('bootstrap-required', 'no transport cursor; run controlled bootstrap first (母本§9.2)');
    }
    const page = parseSiteDataChangesPage(await this.opts.transport.getChanges(cursor), cursor, endpoint.datasetEpoch);
    const { adapted, opaque } = classifySiteDataPullRecords(page.records, this.adaptedSet, page.nextCursor);
    await this.checkOpaqueCapacity(opaque);
    const snapshot = await db.readSiteDataReceiveSnapshot(endpoint, adapted.map(rec => rec.keyHex));
    const decision = decideSiteDataReceive({
      records: adapted,
      locals: snapshot.locals,
      slots: snapshot.slots,
      now: this.now(),
    });
    await db.commitSiteDataPullPage(endpoint, {
      dispositions: decision.dispositions,
      opaque,
      participationUpdates: decision.participationUpdates,
      cursor: page.nextCursor,
      now: this.now(),
    });
    await applySiteDataDownlinkRecords(decision.dispositions.flatMap(d => d.status === 'save' && d.record ? [d.record] : []), this.now());
    return {
      nextCursor: page.nextCursor,
      changeSeqs: page.changeSeqs,
      savedCount: decision.savedCount,
      idempotentCount: decision.idempotentCount,
      skippedLower: decision.skippedLower.length,
      opaqueCount: opaque.length,
    };
  }

  /**
   * 多页 changes 拉取：逐页提交推进，直到空页（追平，D11 空数据合法）或 maxPages 上限。
   * 中途任何页失败 → 抛错，cursor 停在最后一个成功页，重拉从该 cursor 继续。
   */
  async pullChanges(maxPages = 50): Promise<{ pages: number; stopped: 'empty' | 'max-pages'; outcomes: SiteDataPullPageOutcome[] }> {
    const outcomes: SiteDataPullPageOutcome[] = [];
    for (let i = 0; i < maxPages; i++) {
      const outcome = await this.pullChangesPage();
      outcomes.push(outcome);
      if (outcome.changeSeqs.length === 0) {
        return { pages: outcomes.length, stopped: 'empty', outcomes };
      }
    }
    return { pages: outcomes.length, stopped: 'max-pages', outcomes };
  }

  /**
   * cursor-reset-required 受控修复（4a §3.2/§4.3）：先核当前 epoch（capabilities；不可得时保守按
   * 同 epoch 处理，由后续写 409 epoch-mismatch 触发隔离）：
   * - 同 epoch：保留有效 pending 及原 action/stream（outbox 原样），受控 bootstrap 修复游标/镜像；
   * - epoch 已变化：新分区下隔离旧 pending（不清空、不自动贴新 epoch），再受控 bootstrap。
   * 完成后 transport cursor = 新 H。
   */
  async repairCursorViaBootstrap(): Promise<{
    serverEpoch: string;
    epochChanged: boolean;
    isolatedActions: number;
    bootstrap: SiteDataBootstrapOutcome;
  }> {
    const { endpoint } = this.opts;
    const serverEpoch = await this.fetchServerEpoch();
    const epochChanged = serverEpoch !== endpoint.datasetEpoch;
    if (epochChanged) {
      // 新 epoch 分区上下文：ensure 新分区 + 旧分区 pending 标 isolated（4a §2.4/§3.2）。
      const newEndpoint: SiteDataCloudEndpoint = { ...endpoint, datasetEpoch: serverEpoch };
      const isolatedActions = await db.isolateSiteDataActions(newEndpoint);
      const repaired = new SiteDataBootstrapPuller({ ...this.opts, endpoint: newEndpoint });
      const bootstrap = await repaired.runBootstrap();
      return { serverEpoch, epochChanged: true, isolatedActions, bootstrap };
    }
    const bootstrap = await this.runBootstrap();
    return { serverEpoch, epochChanged: false, isolatedActions: 0, bootstrap };
  }

  /** capabilities 核 epoch（4a §4.2 路由 #1 的 datasetEpoch 字段；410/不可得 → 回落到本地当前 epoch）。 */
  private async fetchServerEpoch(): Promise<string> {
    const { endpoint, transport } = this.opts;
    if (!transport.getCapabilities) return endpoint.datasetEpoch;
    let res: SiteDataTransportResponse;
    try {
      res = await transport.getCapabilities();
    } catch {
      return endpoint.datasetEpoch;
    }
    if (res.status < 200 || res.status >= 300 || res.outcomeUnknown) return endpoint.datasetEpoch;
    try {
      const body = strictParsePullBody(res, SITE_DATA_PULL_RESPONSE_MAX_BYTES);
      if (isPlainObject(body) && typeof body['datasetEpoch'] === 'string') return body['datasetEpoch'];
    } catch {
      // 形状不可解析：保守回落。
    }
    return endpoint.datasetEpoch;
  }

  /** opaque 预算预检（4a §6.1：预算不足停止推进并明确容量，不淘汰未消费数据；整页零写）。 */
  private async checkOpaqueCapacity(opaque: readonly { siteId: string; record: JcsValue }[]): Promise<void> {
    if (opaque.length === 0) return;
    const max = this.opts.opaqueMaxBytes ?? SITE_DATA_OPAQUE_DEFAULT_MAX_BYTES;
    const existing = await db.listSiteDataOpaque(this.opts.endpoint);
    let bytes = 0;
    for (const row of existing) bytes += jcsCanonicalBytes(row.record.record as JcsValue).length;
    for (const item of opaque) bytes += jcsCanonicalBytes(item.record).length;
    if (bytes > max) {
      throw new SiteDataBootstrapError('opaque-capacity', `opaque store ${bytes}B would exceed ${max}B; stop advancing cursor, do not evict unconsumed data`);
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}
