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
 *  - evidence={kind:'detail-field', profile:siteId}、validationVersion=1（profile 名恒等于 siteId，
 *    这条耦合由 siteDataProfileName + 跨端向量 siteDataProfileVectors.json 两端钉住；
 *    站点 profile 已随 12-02 注册进服务端 sdEvidenceProfiles，未注册站点仍回 409 registry-changed，
 *    retryable 保留待发）；
 *  - code/und 槽：coverage 强制 complete（服务端首版规则），identityFacts 发**采集层实测到的版别事实**
 *    （siteDataIdentityFacts：javbus.uc / missav.edition，采不到发显式 'none'，**不再发空数组**——
 *    服务端 sdEditionClassFromFacts 只在事实恰好 1 项时判版本，空数组永远 unknown）；能力位
 *    'identity-proof-facts/1' 在场时附 proofFingerprint(slot, 同一份 facts)；能力位缺失则跳过 code 观察
 *    （服务端必 422）；非 code 槽禁携带 facts/proof（4a 禁止项）；
 *  - 不回填历史：proofFingerprint 覆盖 identityFacts，出站值从 [] 改成真事实会让同一 stream/slot/seq 的
 *    正文变化，撞服务端 same-observation-id-diff-body（fork，终态锁回执）。前提是**生产站点数据入库 0 笔**
 *    （12-02 只读核对），因此本次不迁移、不回填、不改历史；服务端用例
 *    TestSiteProfileIdentityFactsForkIsDetected 钉住"旧空事实与新真事实不能共存且报错说得出是哪条"。
 *  - streamId 未注册成功（context.streamId=null）→ observe 挂起不入队。
 * @module features/siteData
 */
import { valueFingerprint, proofFingerprint, type JcsValue } from '@javdb/sync-protocol';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
import type { SourceEntity, SourceField, SourceMovieHead, SourceFieldName } from '../../shared/protocols/sourceMovie';
import { actorKey, type ActorRef, type SourceDiscoveredWork, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
import { makeSiteDataLogicalKey } from '../../shared/protocols/siteDataPartition';
import { CAPABILITY_IDENTITY_PROOF_FACTS } from './siteDataOperations';
import { siteDataIdentityFacts, siteDataProfileName } from './siteDataProfiles';
import { getSiteDataSenderForWrite, peekSiteDataRuntimeContext, warmSiteDataRuntime, registerSiteDataReplayFlush } from './siteDataRuntime';
import { recordSiteDataDrop } from './siteDataDropCounters';
import {
  markSiteDataReplay,
  markSiteDataReplayTarget,
  requeueSiteDataReplayEntries,
  takeSiteDataReplayEntries,
  type ReplayEntry,
} from './siteDataReplayQueue';
import { getSiteDataRecord, listSiteDataActions } from '../../platform/storage/siteDataDatabase';
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';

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

/** actor SiteRef（协议数组形状）；订阅键与发现边的共同成员。 */
function actorSiteRefArray(ref: ActorRef): JcsValue[] {
  return siteRefArray({ ...ref, kind: 'actor' });
}

/** SubscriptionKey = ["subscription",1,actorSiteRef,"new-works"]（Go keys.go NewSubscriptionKey 逐字）。 */
export function sourceSubscriptionKeyArray(ref: ActorRef): JcsValue[] {
  return ['subscription', 1, actorSiteRefArray(ref), 'new-works'];
}

/** DiscoveryKey = ["discovery",1,movieSiteRef,subscriptionKey]（Go keys.go NewDiscoveryKey 逐字）。 */
export function sourceDiscoveryKeyArray(movieRef: SiteMovieRef, actorRef: ActorRef): JcsValue[] {
  return ['discovery', 1, siteRefArray(movieRef), sourceSubscriptionKeyArray(actorRef)];
}

/**
 * 订阅/发现写钩子串行队列：与既有 siteMovieStore 的 fire-and-forget 写点一致，本地写先成功，
 * 这里只串行化入队与“待发去重检查”，避免同一订阅的连续写入在异步窗口里各查一次 pending
 * 后各入一条重复任务。任务失败不阻塞后续任务。
 */
let sourceCloudHookQueue: Promise<void> = Promise.resolve();
function serializeSourceHook<T>(task: () => Promise<T>): Promise<T> {
  const next = sourceCloudHookQueue.then(task, task);
  sourceCloudHookQueue = next.then(() => undefined, () => undefined);
  return next;
}

/** 读本地 site-data 镜像记录的当前 revision 作为服务端 CAS baseRevision（无记录=0=从未存在）。 */
async function mirroredBaseRevision(endpoint: Parameters<typeof getSiteDataRecord>[0], kind: string, members: readonly JcsValue[]): Promise<number> {
  const local = await getSiteDataRecord(endpoint, makeSiteDataLogicalKey(kind, members));
  return local?.revision ?? 0;
}

/** 待发 outbox 里是否已有满足条件的同形操作；读不到队列时按“无重复”处理（仍交给入队路径）。 */
async function hasPendingSourceOp(
  endpoint: Parameters<typeof listSiteDataActions>[0],
  matches: (op: Record<string, unknown>) => boolean,
): Promise<boolean> {
  return (await lastPendingSourceOp(endpoint, matches)) !== undefined;
}

async function lastPendingSourceOp(
  endpoint: Parameters<typeof listSiteDataActions>[0],
  matches: (op: Record<string, unknown>) => boolean,
): Promise<Record<string, unknown> | undefined> {
  try {
    const rows = await listSiteDataActions(endpoint, {});
    let last: Record<string, unknown> | undefined;
    for (const row of rows) {
      let operations: unknown;
      try {
        operations = (JSON.parse(row.requestJson) as { operations?: unknown }).operations;
      } catch {
        continue;
      }
      if (!Array.isArray(operations)) continue;
      for (const op of operations) {
        if (op && typeof op === 'object' && matches(op as Record<string, unknown>)) last = op as Record<string, unknown>;
      }
    }
    return last;
  } catch {
    // 待发队列暂不可读：不在这里把待上云的变更当重复丢掉。
  }
  return undefined;
}

type SourceHookCtx = { endpoint: Parameters<typeof getSiteDataRecord>[0]; capabilities: string[] };
type SourceHookSender = { enqueueAction: (ops: Record<string, unknown>[], preconditions: [], capabilities: string[]) => Promise<unknown> };

async function enqueueSourceOps(ctx: SourceHookCtx, sender: SourceHookSender, ops: Record<string, unknown>[]): Promise<void> {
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

function subscriptionProtocolFields(sub: SourceSubscription): { enabled: boolean; displayName: string } {
  // 本地 removed 已由 changeSubscription 落成 enabled=false；协议 put-subscription 只有 enabled，
  // 没有 removed/url 字段，故只比较与协议有关的用户可改项，扫描进度/更新时间不触发回写。
  return { enabled: sub.enabled && sub.removedAt === undefined, displayName: sub.name };
}

async function buildSourceSubscriptionOps(ctx: SourceHookCtx, sub: SourceSubscription): Promise<Record<string, unknown>[]> {
  const { enabled, displayName } = subscriptionProtocolFields(sub);
  const subscriptionKey = sourceSubscriptionKeyArray(sub.ref);
  const members: JcsValue[] = [actorSiteRefArray(sub.ref), 'new-works'];
  const baseRevision = await mirroredBaseRevision(ctx.endpoint, 'subscription', members);
  if (await hasPendingSourceOp(ctx.endpoint, op => op['op'] === 'put-subscription'
    && JSON.stringify(op['subscriptionKey']) === JSON.stringify(subscriptionKey)
    && op['enabled'] === enabled && op['displayName'] === displayName)) {
    return [];
  }
  return [{
    op: 'put-subscription', subscriptionKey, enabled, displayName, baseRevision,
  }];
}

function markSourceSubscriptionReplay(sub: SourceSubscription): void {
  markSiteDataReplayTarget('subscription', { siteId: sub.ref.siteId, kind: 'actor', externalId: sub.ref.externalId });
}

/** 订阅本地写成功钩子（sourceSubscriptionStore.updateSourceSubscription / commitSourceDiscoveryPage）。 */
export function noteSourceSubscriptionChange(input: { previous?: SourceSubscription; next: SourceSubscription }): Promise<void> {
  return serializeSourceHook(async () => {
    if (input.previous) {
      const before = subscriptionProtocolFields(input.previous);
      const after = subscriptionProtocolFields(input.next);
      if (before.enabled === after.enabled && before.displayName === after.displayName) return;
    }
    const ctx = peekSiteDataRuntimeContext();
    if (!ctx) {
      recordSiteDataDrop('no-context');
      markSourceSubscriptionReplay(input.next);
      warmRuntimeBestEffort();
      return;
    }
    const sender = getSiteDataSenderForWrite();
    if (!sender) {
      recordSiteDataDrop('no-sender');
      markSourceSubscriptionReplay(input.next);
      return;
    }
    try {
      const ops = await buildSourceSubscriptionOps(ctx, input.next);
      if (ops.length > 0) await enqueueSourceOps(ctx, sender, ops);
    } catch (error) {
      markSourceSubscriptionReplay(input.next);
      throw error;
    }
  });
}

export interface SourceDiscoveryWorkChange {
  previous?: SourceDiscoveredWork;
  next: SourceDiscoveredWork;
}

function explicitStateChoices(work: SourceDiscoveredWork): Partial<Record<'isRead' | 'isHidden', boolean>> {
  if (work.stateChoices) return work.stateChoices;
  // 旧记录没有 stateChoices 时与 readDiscoveryChoices 一致：做过状态操作或值为 true 视为明确选择。
  return {
    ...(work.stateRevision > 0 || work.isRead ? { isRead: work.isRead } : {}),
    ...(work.stateRevision > 0 || work.isHidden ? { isHidden: work.isHidden } : {}),
  };
}

function discoveryStateChanges(previous: SourceDiscoveredWork | undefined, next: SourceDiscoveredWork): Array<{ field: 'isRead' | 'isHidden'; dimension: 'read' | 'hidden'; value: boolean }> {
  const changes: Array<{ field: 'isRead' | 'isHidden'; dimension: 'read' | 'hidden'; value: boolean }> = [];
  const fields: Array<{ field: 'isRead' | 'isHidden'; dimension: 'read' | 'hidden' }> = [
    { field: 'isRead', dimension: 'read' },
    { field: 'isHidden', dimension: 'hidden' },
  ];
  for (const { field, dimension } of fields) {
    const before = previous?.[field];
    const after = next[field];
    const previousExplicit = previous !== undefined && Object.hasOwn(explicitStateChoices(previous), field);
    const nextExplicit = Object.hasOwn(explicitStateChoices(next), field);
    // 值变化必发；值相同但首次出现“明确选择”（显式 false 与 absence 不同）也发。
    // 同值重复写（已有明确选择且值未变）不发，避免重复任务。
    if (previous === undefined) {
      if (nextExplicit) changes.push({ field, dimension, value: after });
    } else if (before !== after || (!previousExplicit && nextExplicit)) {
      changes.push({ field, dimension, value: after });
    }
  }
  return changes;
}

async function buildDiscoveryStateOp(ctx: SourceHookCtx, workKey: JcsValue[], dimension: 'read' | 'hidden', value: boolean): Promise<Record<string, unknown> | null> {
  const baseRevision = await mirroredBaseRevision(ctx.endpoint, 'discovery-state', [workKey, dimension]);
  // 同一键在待发队列里的最后一个值已经等于目标值时不再追加重复任务；反向/不同值仍入队。
  const pending = await lastPendingSourceOp(ctx.endpoint, op => op['op'] === 'set-discovery-state'
    && JSON.stringify(op['workKey']) === JSON.stringify(workKey)
    && op['dimension'] === dimension);
  if (pending && pending['value'] === value) return null;
  return { op: 'set-discovery-state', workKey, dimension, value, baseRevision };
}

async function buildDiscoveryStateChanges(ctx: SourceHookCtx, changes: SourceDiscoveryWorkChange[]): Promise<Record<string, unknown>[]> {
  const ops: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const { previous, next } of changes) {
    for (const { dimension, value } of discoveryStateChanges(previous, next)) {
      const workKey = workKeyArray(next.movie.ref);
      const keySig = JSON.stringify([workKey, dimension]);
      if (seen.has(keySig)) continue;
      seen.add(keySig);
      const op = await buildDiscoveryStateOp(ctx, workKey, dimension, value);
      if (op) ops.push(op);
    }
  }
  return ops;
}

function markSourceDiscoveryStateReplay(changes: SourceDiscoveryWorkChange[]): void {
  for (const { next } of changes) {
    markSiteDataReplayTarget('discovery-state', { siteId: next.movie.ref.siteId, kind: 'movie', externalId: next.movie.ref.externalId });
  }
}

function markSourceDiscoveryReplay(changes: SourceDiscoveryWorkChange[]): void {
  for (const { next } of changes) {
    markSiteDataReplayTarget('discovery', { siteId: next.movie.ref.siteId, kind: 'movie', externalId: next.movie.ref.externalId });
  }
}

/** 发现作品已读/隐藏状态变化钩子（sourceSubscriptionStore.updateSourceDiscovery / commitSourceDiscoveryPage、分组状态写）。 */
export function noteSourceDiscoveryStateChanges(input: { changes: SourceDiscoveryWorkChange[] }): Promise<void> {
  return serializeSourceHook(async () => {
    if (input.changes.length === 0) return;
    const ctx = peekSiteDataRuntimeContext();
    if (!ctx) {
      recordSiteDataDrop('no-context');
      markSourceDiscoveryStateReplay(input.changes);
      warmRuntimeBestEffort();
      return;
    }
    const sender = getSiteDataSenderForWrite();
    if (!sender) {
      recordSiteDataDrop('no-sender');
      markSourceDiscoveryStateReplay(input.changes);
      return;
    }
    try {
      const ops = await buildDiscoveryStateChanges(ctx, input.changes);
      if (ops.length > 0) await enqueueSourceOps(ctx, sender, ops);
    } catch (error) {
      markSourceDiscoveryStateReplay(input.changes);
      throw error;
    }
  });
}

async function buildDiscoveryWorkOps(ctx: SourceHookCtx, changes: SourceDiscoveryWorkChange[], subscriptionRef: ActorRef, subscriptionRevision: number): Promise<Record<string, unknown>[]> {
  const subscriptionKey = sourceSubscriptionKeyArray(subscriptionRef);
  const ops: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const { next } of changes) {
    const movieRef = next.movie.ref;
    const discoveryKey = sourceDiscoveryKeyArray(movieRef, subscriptionRef);
    const keySig = JSON.stringify(discoveryKey);
    if (seen.has(keySig)) continue;
    seen.add(keySig);
    const baseRevision = await mirroredBaseRevision(ctx.endpoint, 'discovery', [siteRefArray(movieRef), subscriptionKey]);
    if (await hasPendingSourceOp(ctx.endpoint, op => op['op'] === 'ensure-discovery'
      && JSON.stringify(op['discoveryKey']) === keySig
      && op['subscriptionRevision'] === subscriptionRevision)) {
      continue;
    }
    ops.push({
      op: 'ensure-discovery', discoveryKey, subscriptionRevision, baseRevision,
    });
  }
  return ops;
}

/** 新增/更新发现作品钩子：为每条发现边发 ensure-discovery（附订阅 revision 与发现边镜像 revision）。 */
export function noteSourceDiscoveryWorks(input: { changes: SourceDiscoveryWorkChange[]; subscriptionRef: ActorRef; subscriptionRevision: number }): Promise<void> {
  return serializeSourceHook(async () => {
    if (input.changes.length === 0) return;
    if (!Number.isSafeInteger(input.subscriptionRevision) || input.subscriptionRevision < 1) return;
    const ctx = peekSiteDataRuntimeContext();
    if (!ctx) {
      recordSiteDataDrop('no-context');
      markSourceDiscoveryReplay(input.changes);
      warmRuntimeBestEffort();
      return;
    }
    const sender = getSiteDataSenderForWrite();
    if (!sender) {
      recordSiteDataDrop('no-sender');
      markSourceDiscoveryReplay(input.changes);
      return;
    }
    try {
      const ops = await buildDiscoveryWorkOps(ctx, input.changes, input.subscriptionRef, input.subscriptionRevision);
      if (ops.length > 0) await enqueueSourceOps(ctx, sender, ops);
    } catch (error) {
      markSourceDiscoveryReplay(input.changes);
      throw error;
    }
  });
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
export async function noteSiteMovieStateChange(input: { ref: SiteMovieRef; previous: SiteMovieRecord | undefined; next: SiteMovieRecord | undefined }): Promise<void> {
  const ctx = peekSiteDataRuntimeContext();
  if (!ctx) {
    recordSiteDataDrop('no-context');
    // 窗口里丢掉的这次标记不能只留计数：登记下来，等下一个周期用当前真值补做。
    markSiteDataReplay(input.ref);
    warmRuntimeBestEffort();
    return;
  }
  // 钩子内部异常一律吞：本地写已成功，入队失败只影响上云（下轮/回填兜底）。
  if (input.ref.kind !== 'movie') {
    recordSiteDataDrop('kind-not-movie');
    return; // 协议缺口，补做也算不出 op，不登记
  }
  const wasViewed = input.previous?.status === 'viewed';
  const isViewed = input.next?.status === 'viewed';
  if (wasViewed === isViewed) return; // 同值重写按设计不入队，不计丢弃
  const op = await discoveryStateReadOps(input.ref, isViewed);
  if (!op) {
    recordSiteDataDrop('null-op');
    markSiteDataReplay(input.ref); // ctx 在构造 op 时刚好失效，同样等下一轮补
    return;
  }
  const sender = getSiteDataSenderForWrite();
  if (!sender) {
    recordSiteDataDrop('no-sender');
    markSiteDataReplay(input.ref);
    return;
  }
  try {
    await sender.enqueueAction([op], [], ctx.capabilities);
  } catch (error) {
    recordSiteDataDrop('enqueue-threw');
    markSiteDataReplay(input.ref);
    throw error;
  }
}

/**
 * 补做冷窗口里被丢弃的状态标记（工单 2026-11-25-ticket-site-data-cold-window-drop §5 后半）。
 *
 * 口径：**不回放旧值**，而是在补做时刻重读本机当前状态再算 op——来回切换会收敛成最后真值，
 * 重复补做无害（服务端按 revision/CAS 收敛）。本机已删除的行没有真值，直接放弃登记。
 * 上下文或发送器还没就位时把名单原样放回，等下一个周期；绝不在这里抛。
 *
 * @param readStatus 由调用方注入的本机读函数（站点库自己 import 本模块，反向 import 会成环）
 * @returns 实际补做入队的 op 条数
 */
export async function flushSiteDataReplay(
  readStatus: (ref: SiteMovieRef) => Promise<SiteMovieRecord | undefined>,
): Promise<number> {
  const entries = await takeSiteDataReplayEntries();
  if (entries.length === 0) return 0;
  const ctx = peekSiteDataRuntimeContext();
  const sender = ctx ? getSiteDataSenderForWrite() : null;
  if (!ctx || !sender) {
    await requeueSiteDataReplayEntries(entries);
    return 0;
  }
  const jobs: { entry: ReplayEntry; op: Record<string, unknown> }[] = [];
  const pushOps = (entry: ReplayEntry, ops: Array<Record<string, unknown> | null>): void => {
    for (const op of ops) if (op) jobs.push({ entry, op });
  };
  for (const entry of entries) {
    const movieRef: SiteMovieRef = { siteId: entry.siteId, kind: 'movie', externalId: entry.externalId };
    try {
      if (entry.target === undefined) {
        if (entry.kind !== 'movie') continue;
        const record = await readStatus(movieRef);
        if (!record) continue;
        pushOps(entry, [await discoveryStateReadOps(movieRef, record.status === 'viewed')]);
      } else if (entry.target === 'subscription') {
        const actorRef: ActorRef = { siteId: entry.siteId, kind: 'actor', externalId: entry.externalId };
        const db = await openMultisiteDatabase();
        const sub = await db.get('sourceSubscriptions', actorKey(actorRef));
        if (!sub) continue;
        pushOps(entry, await buildSourceSubscriptionOps(ctx, sub));
      } else {
        const db = await openMultisiteDatabase();
        const work = await db.get('sourceWorks', siteMovieKey(movieRef));
        if (!work) continue;
        if (entry.target === 'discovery-state') {
          const choices = explicitStateChoices(work);
          const ops: Array<Record<string, unknown> | null> = [];
          if (choices.isRead !== undefined) ops.push(await buildDiscoveryStateOp(ctx, workKeyArray(movieRef), 'read', choices.isRead));
          if (choices.isHidden !== undefined) ops.push(await buildDiscoveryStateOp(ctx, workKeyArray(movieRef), 'hidden', choices.isHidden));
          pushOps(entry, ops);
        } else {
          for (const source of work.sources) {
            const sub = await db.get('sourceSubscriptions', actorKey(source.ref));
            if (!sub || !Number.isSafeInteger(sub.revision) || sub.revision < 1) continue;
            const discoveryKey = sourceDiscoveryKeyArray(movieRef, source.ref);
            const keySig = JSON.stringify(discoveryKey);
            const baseRevision = await mirroredBaseRevision(ctx.endpoint, 'discovery', [siteRefArray(movieRef), sourceSubscriptionKeyArray(source.ref)]);
            if (await hasPendingSourceOp(ctx.endpoint, op => op['op'] === 'ensure-discovery'
              && JSON.stringify(op['discoveryKey']) === keySig
              && op['subscriptionRevision'] === sub.revision)) continue;
            jobs.push({ entry, op: {
              op: 'ensure-discovery', discoveryKey, subscriptionRevision: sub.revision, baseRevision,
            } });
          }
        }
      }
    } catch {
      // 读失败/构造失败的条目按无真值跳过，等用户下一次真实写入；不让单条坏数据拖垮整轮补做。
      continue;
    }
  }
  let enqueued = 0;
  for (let i = 0; i < jobs.length; i += SITE_DATA_MAX_OPS_PER_ACTION) {
    const chunk = jobs.slice(i, i + SITE_DATA_MAX_OPS_PER_ACTION);
    try {
      await sender.enqueueAction(chunk.map(job => job.op), [], ctx.capabilities);
      enqueued += chunk.length;
    } catch {
      // 入队抛错：剩下的放回名单，别让补做本身变成第二次静默丢失
      const remaining = new Map<string, ReplayEntry>();
      for (const job of jobs.slice(i)) {
        const key = `${job.entry.target ?? ''}\u0000${job.entry.siteId}\u0000${job.entry.kind}\u0000${job.entry.externalId}`;
        if (!remaining.has(key)) remaining.set(key, job.entry);
      }
      await requeueSiteDataReplayEntries([...remaining.values()]); // 含正在失败的这批
      break;
    }
  }
  return enqueued;
}

/** 装配口：站点库在自己的模块初始化时登记补做实现，避免 siteDataRuntime 反向 import 本文件成环。 */
export function installSiteDataReplayFlush(
  readStatus: (ref: SiteMovieRef) => Promise<SiteMovieRecord | undefined>,
): void {
  if (typeof registerSiteDataReplayFlush !== 'function') return; // 被 mock 掉 runtime 的测试环境里跳过
  registerSiteDataReplayFlush(() => flushSiteDataReplay(readStatus));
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
    const evidence: { kind: string; profile: string; identityFacts?: [string, string | boolean][] } = {
      kind: 'detail-field',
      profile: siteDataProfileName(head.ref.siteId),
    };
    let proof: string | undefined;
    if (isCode) {
      // 采到的版别事实原样发出去；采不到发显式 'none'（不是空数组，见 siteDataProfiles.ts）。
      const facts = siteDataIdentityFacts(head.ref.siteId, head.identity?.facts);
      evidence.identityFacts = facts;
      // proofFingerprint 覆盖 identityFacts：这里必须与上面发出去的同一份，否则服务端重算不符 422。
      proof = proofFingerprint(sourceSlot, facts);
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
