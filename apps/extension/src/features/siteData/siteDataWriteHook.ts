/**
 * @file siteDataWriteHook.ts
 * @description P7b 生产接线第 2 步：三个本地写点（手动状态/自动组快照/来源资料 capture）
 * 写成功后的 site-data 入队钩子。全部 fire-and-forget：任何异常吞掉，绝不影响本地写返回值。
 * 但吞掉不等于无痕：六类不入队情形一律经 siteDataDropCounters 计数，由同步周期末尾
 * 打一条聚合 WARN（只含原因与条数，不含任何业务标识）。
 *
 * 映射口径（4b 未锁定项，全部为接线侧假设，报告列示）：
 *  - 手动/自动状态：VideoStatus('viewed'|'browsed'|'want'|'untracked') 仅 'viewed' 有 v1 协议位
 *    （discovery-state read 维度）：进入 viewed→value=true，离开→false；其余状态与
 *    favorite/listChoices/sourceTarget 无对应 op=协议缺口（报告），不入队；
 *  - 来源 capture：每个 SourceField→一条 observe（单 op 事务，服务端按槽 CAS）；
 *    字段名 coverUrl→coverImage；引擎壳 validateObserve v1 只收 coverage='complete'
 *    （严于 Go planner：非 code 字段 partial 亦被客户端拒）→ partial 字段跳过不入队（缺陷⑨）；
 *    typedValue 为对象包装（4b-TBD 接线侧约定，服务端 code 之外按不透明树重算指纹，注册后需对齐）：
 *      code={raw,normalized,scheme}（4a §1.2.1，Go parseCodeValue 逐字读三键）、
 *      title={text}、releaseDate={date}、durationMinutes={minutes}、coverImage={url}、
 *      实体类={items:[{siteRef,displayName}]}；locale=localeHint 归一到闭集
 *    {zh-Hans,zh-Hant,ja,en,ko,und}，code 槽固定 'und'；
 *  - evidence={kind:'detail-field', profile:siteId}、validationVersion=1（生产注册表现仅
 *    fixture3 → 服务端回 409 registry-changed，retryable 保留待发，注册落地后自动重放）；
 *  - code/und 槽：coverage 强制 complete（服务端首版规则），identityFacts=[]，能力位
 *    'identity-proof-facts/1' 在场时附 proofFingerprint(slot,[])；能力位缺失则跳过 code 观察
 *    （服务端必 422）；非 code 槽禁携带 facts/proof（4a 禁止项）；
 *  - streamId 未注册成功（context.streamId=null）→ observe 挂起不入队。
 * @module features/siteData
 */
import { valueFingerprint, proofFingerprint, type JcsValue } from '@javdb/sync-protocol';
import type { SiteMovieRecord, SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
import type { SourceEntity, SourceField, SourceMovieHead, SourceFieldName } from '../../shared/protocols/sourceMovie';
import { makeSiteDataLogicalKey } from '../../shared/protocols/siteDataPartition';
import { CAPABILITY_IDENTITY_PROOF_FACTS } from './siteDataOperations';
import { getSiteDataSenderForWrite, peekSiteDataRuntimeContext, warmSiteDataRuntime } from './siteDataRuntime';
import { recordSiteDataDrop } from './siteDataDropCounters';
import { getSiteDataRecord } from '../../platform/storage/siteDataDatabase';

/**
 * 丢弃发生时顺手把运行时上下文焐起来：本次变更仍记一次丢弃（没有上下文算不出
 * 分区，无法补记），但紧接着的写不必等到 15 分钟闹钟。
 * 焐热自身出错绝不能反过来打断「本地写已成功」的语义，故整段吞异常。
 */
function warmRuntimeBestEffort(): void {
  try {
    const pending = warmSiteDataRuntime('write-miss');
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch {
    // 焐热失败只是窗口没缩短，丢弃已由计数记录
  }
}

/** 单 action 最大 op 数（4a §6.2 批量上限口径）；导出供本地历史回填器复用同一分批形状。 */
export const SITE_DATA_MAX_OPS_PER_ACTION = 16;
const SOURCE_FIELD_TO_PROTOCOL: Partial<Record<SourceFieldName, string>> = {
  code: 'code', title: 'title', coverUrl: 'coverImage', releaseDate: 'releaseDate', durationMinutes: 'durationMinutes',
  actors: 'actors', directors: 'directors', makers: 'makers', publishers: 'publishers', series: 'series', genres: 'genres',
};

function siteRefArray(ref: { siteId: string; kind: string; externalId: string }): JcsValue[] {
  return ['site', 1, ref.siteId, ref.kind, ref.externalId];
}

/** work 逻辑键（协议数组形状）；导出供回填器构造与实时钩子逐字同键的 discovery-state 记录键。 */
export function workKeyArray(ref: SiteMovieRef): JcsValue[] {
  return ['work', 1, siteRefArray(ref)];
}

/** localeHint → 协议 locale 闭集（Go keys.go localeSet 逐字）。 */
export function siteDataLocaleFromHint(hint: string): string {
  const h = String(hint ?? '').toLowerCase();
  if (!h || h === 'und') return 'und';
  if (h.startsWith('zh-hant') || h === 'zh-tw' || h === 'zh-hk' || h === 'zh-mo') return 'zh-Hant';
  if (h.startsWith('zh')) return 'zh-Hans';
  if (h.startsWith('ja')) return 'ja';
  if (h.startsWith('en')) return 'en';
  if (h.startsWith('ko')) return 'ko';
  return 'und';
}

/** 构造 set-discovery-state(read) 单 op（含 baseRevision 读取）；导出供本地历史回填器复用，保证与实时写钩子逐字同形状。 */
export async function discoveryStateReadOps(ref: SiteMovieRef, value: boolean): Promise<Record<string, unknown> | null> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx) {
    recordSiteDataDrop('no-context');
    warmRuntimeBestEffort();
    return null;
  }
  const workKey = workKeyArray(ref);
  const local = await getSiteDataRecord(ctx.endpoint, makeSiteDataLogicalKey('discovery-state', [workKey, 'read']));
  return { op: 'set-discovery-state', workKey, dimension: 'read', value, baseRevision: local?.revision ?? 0 };
}

/** 手动单片状态写成功钩子（siteMovieStore.updateSiteMovie）。 */
export async function noteSiteMovieStateChange(input: { ref: SiteMovieRef; previous: SiteMovieRecord | undefined; next: SiteMovieRecord }): Promise<void> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx) {
    recordSiteDataDrop('no-context');
    warmRuntimeBestEffort();
    return;
  }
  // 钩子内部异常一律吞：本地写已成功，入队失败只影响上云（下轮/回填兜底）。
  if (input.ref.kind !== 'movie') {
    recordSiteDataDrop('kind-not-movie');
    return;
  }
  const wasViewed = input.previous?.status === 'viewed';
  const isViewed = input.next.status === 'viewed';
  if (wasViewed === isViewed) return; // 同值重写按设计不入队，不计丢弃
  const op = await discoveryStateReadOps(input.ref, isViewed);
  if (!op) {
    recordSiteDataDrop('null-op');
    return;
  }
  const sender = getSiteDataSenderForWrite();
  if (!sender) {
    recordSiteDataDrop('no-sender');
    return;
  }
  try {
    await sender.enqueueAction([op], [], ctx.capabilities);
  } catch (error) {
    recordSiteDataDrop('enqueue-threw');
    throw error;
  }
}

/** 自动组快照写成功钩子（automaticMovieStateStore.writeAutomaticMovieSnapshot）：逐成员比较状态跃迁。 */
export async function noteAutomaticGroupTransitions(ref: SiteMovieRef, next: SiteMovieRecord[], current: AutomaticMovieSnapshot | null): Promise<void> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx || !current) return; // 无快照可比时不记丢弃（没有跃迁发生）
  const ops: Record<string, unknown>[] = [];
  let nonMovieMembers = 0;
  for (let i = 0; i < next.length; i++) {
    const member = current.members[i];
    if (!member) continue;
    const wasViewed = member.state?.status === 'viewed';
    const isViewed = next[i]?.status === 'viewed';
    if (wasViewed === isViewed || member.ref.kind !== 'movie') {
      if (wasViewed !== isViewed && member.ref.kind !== 'movie') nonMovieMembers += 1;
      continue;
    }
    const op = await discoveryStateReadOps(member.ref, isViewed);
    if (op) ops.push(op);
  }
  if (nonMovieMembers > 0) recordSiteDataDrop('kind-not-movie', nonMovieMembers);
  const sender = getSiteDataSenderForWrite();
  if (!sender) {
    if (ops.length > 0) recordSiteDataDrop('no-sender', ops.length);
    return;
  }
  if (ops.length === 0) return;
  for (let i = 0; i < ops.length; i += SITE_DATA_MAX_OPS_PER_ACTION) {
    const chunk = ops.slice(i, i + SITE_DATA_MAX_OPS_PER_ACTION);
    try {
      await sender.enqueueAction(chunk, [], ctx.capabilities);
    } catch (error) {
      recordSiteDataDrop('enqueue-threw', chunk.length);
      throw error;
    }
  }
}

/** typedValue 对象包装（形状=4b-TBD 接线侧约定，见文件头注释；服务端 code 外不透明按树算指纹）。 */
function typedFieldValue(head: SourceMovieHead, field: SourceFieldName, src: SourceField): JcsValue | null {
  if (field === 'code') {
    const raw = String(src.value ?? '');
    return { raw, normalized: String(head.identity?.code ?? raw), scheme: String(head.identity?.scheme ?? 'und') };
  }
  if (typeof src.value === 'number') {
    if (field === 'durationMinutes') return { minutes: src.value };
    return null; // 数字只归 durationMinutes；其余字段形状未定不发。
  }
  if (typeof src.value === 'string') {
    if (field === 'title') return { text: src.value };
    if (field === 'releaseDate') return { date: src.value };
    if (field === 'coverUrl') return { url: src.value }; // 协议字段名经 SOURCE_FIELD_TO_PROTOCOL 映射为 coverImage。
    return { text: src.value }; // 其余文本字段统一 {text}（4a §5 文本类，M2 注册前接线侧约定）。
  }
  if (Array.isArray(src.value)) {
    const items = (src.value as SourceEntity[]).map(e => ({ siteRef: siteRefArray(e.ref), displayName: e.name }));
    return { items };
  }
  return null;
}

/** 回填器回传：'done' 已处理；'skipped-no-stream' observe 挂起；'skipped-no-context' 未接线。 */
export type SourceHeadHookResult = 'done' | 'skipped-no-context' | 'skipped-no-stream';

/** 来源资料 capture 写成功钩子（sourceMovieStore.captureSourceMovies）：每个新 head 逐字段 observe。 */
export async function noteSourceHeadCaptured(
  head: SourceMovieHead,
  opts: { surfaceCapacityError?: boolean } = {},
): Promise<SourceHeadHookResult> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx) {
    recordSiteDataDrop('no-context');
    warmRuntimeBestEffort();
    return 'skipped-no-context';
  }
  const sender = getSiteDataSenderForWrite();
  if (!sender) {
    recordSiteDataDrop('no-sender');
    return 'skipped-no-stream';
  }
  if (!ctx.streamId) {
    // stream 未注册：observe 挂起（母本§4.1 注册前不发观察）。
    recordSiteDataDrop('no-stream');
    return 'skipped-no-stream';
  }
  const proofCapable = ctx.capabilities.includes(CAPABILITY_IDENTITY_PROOF_FACTS);
  for (const [field, src] of Object.entries(head.fields) as [SourceFieldName, SourceField][]) {
    const protoField = SOURCE_FIELD_TO_PROTOCOL[field];
    if (!protoField || !src) continue;
    const isCode = field === 'code';
    if (src.coverage !== 'complete') continue; // 引擎壳 v1 校验 coverage 必 complete（严于 Go，缺陷⑨）：partial 跳过。
    if (isCode && !proofCapable) continue; // code/und 必带 facts/proof 链；能力位缺失时服务端必 422，跳过。
    const locale = isCode ? 'und' : siteDataLocaleFromHint(head.localeHint);
    const sourceSlot: JcsValue[] = ['field', 1, siteRefArray(head.ref), protoField, locale];
    const value = typedFieldValue(head, field, src);
    if (value === null) continue;
    const valueFp = valueFingerprint(value);
    const evidence: { kind: string; profile: string; identityFacts?: [string, string | boolean][] } = { kind: 'detail-field', profile: head.ref.siteId };
    let proof: string | undefined;
    if (isCode) {
      evidence.identityFacts = [];
      proof = proofFingerprint(sourceSlot, []);
    }
    try {
      await sender.enqueueObserve({
        streamId: ctx.streamId,
        sourceSlot,
        coverage: src.coverage,
        value,
        valueFingerprint: valueFp,
        validationVersion: 1,
        evidence,
        ...(proof !== undefined ? { proofFingerprint: proof } : {}),
        observedAt: head.observedAt,
        capabilities: ctx.capabilities,
      });
    } catch (error) {
      // outbox-capacity/stream-retired/endpoint-missing：本地写已成功，队列问题下轮自愈（报告项）。
      // 回填器传入 surfaceCapacityError 时上抛 outbox-capacity，由调用方保存断点续跑。
      recordSiteDataDrop('enqueue-threw');
      if (opts.surfaceCapacityError && (error as { code?: string })?.code === 'outbox-capacity') throw error;
    }
  }
  return 'done';
}
