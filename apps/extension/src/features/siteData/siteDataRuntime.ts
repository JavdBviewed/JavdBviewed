/**
 * @file siteDataRuntime.ts
 * @description P7b 生产接线：site-data 运行时——endpoint 解析、capabilities/stream 持久化、
 * 同步循环（bootstrap→changes 拉取→outbox flush）、ACK 接收器与云闹钟挂线。
 *  - 身份 = cloudSync 会话只读复用（loadCloudSettings/loadCloudSession；不写旧域任何状态）；
 *  - 防回声（简报第 4 步）：远端变更只落 site-data 新域 records/opaque 分区，
 *    不回写 javdb_multisite_v1 三 store；写钩子只挂在三 store 本地写路径，
 *    因此 apply 路径天然不会再次入队，无需 origin 标记；
 *  - instanceId：服务端 capabilities 下发 "default"（非十进制），TS endpoint 校验要求
 *    /^[1-9][0-9]*$/——该字段仅参与本地分区 id/endpointKey 派生（请求信封不含它），
 *    此处非十进制统一映射 "1"（协议缺陷清单第 1 条的接线侧绕行）；
 *  - datasetEpoch/capabilities 缓存 chrome.storage.local（TTL 6h）；streamId 每
 *    (endpointKey, epoch) 一个，落 stream 缓存 + producerStreams 行，注册成功前不发 observe；
 *  - 拉取失败分诊：bootstrap-required→快照；cursor-reset-required/epoch-mismatch→repair；
 *    auth→recoverCloudAuthSession 尽力恢复（下次闹钟续跑）；transport-unknown→静默等下轮；
 *  - 写路径可见性：runSiteDataSyncCycle 成功后置 in-memory context；无 context（未配置/
 *    未登录/capabilities 不可得）时写钩子静默跳过——离线/接线前的本地写由
 *    localBackupBackfill（4b）在闹钟循环中一次性回填，site-data-sync 分支触发。
 * @module features/siteData
 */
import { type JcsValue } from '@javdb/sync-protocol';
import { loadCloudSettings, normalizeCloudBaseUrl } from '../cloudSync/cloudSettingsStorage';
import { loadCloudSession } from '../cloudSync/chromeTokenStore';
import { recoverCloudAuthSession } from '../cloudSync/cloudAuthRecovery';
import { normalizeCloudUrl, siteDataEndpointKey, type SiteDataCloudEndpoint } from '../../shared/protocols/siteDataPartition';
import { createSiteDataFetchTransport, type SiteDataFetchTransport } from './siteDataFetchTransport';
import { SiteDataMutationSender, type SiteDataSendOutcome, type SiteDataTransportResponse } from './siteDataMutation';
import { BUILT_IN_ADAPTED_SITE_IDS, SiteDataBootstrapError, SiteDataBootstrapPuller, classifySiteDataPullRecords, type SiteDataPullWireRecord } from './siteDataBootstrap';
import { applySiteDataDownlinkRecords } from './siteDataSourceApply';
import { decideSiteDataAckReceive, type SiteDataAckReceiveContext } from './siteDataReceive';
import type { SiteDataValidatedResponse } from './siteDataOperations';
import {
  countSiteDataPendingControlActions,
  ensureSiteDataPartition,
  purgeSiteDataEndpointsExcept,
  readSiteDataReceiveSnapshot,
  receiveSiteDataResponseRecords,
  registerSiteDataProducerStream,
  removeSiteDataAction,
  storeSiteDataReceipt,
  type SiteDataReceiveWireRecord,
} from '../../platform/storage/siteDataDatabase';
import { recordSiteDataPurgeNotice } from './siteDataPurgeNotice';
import { formatSiteDataDrops, takeSiteDataDrops } from './siteDataDropCounters';

export const SITE_DATA_SYNC_ALARM = 'site-data-sync';
export const SITE_DATA_SYNC_PERIOD_MINUTES = 15;

const RUNTIME_CACHE_KEY = 'site_data_runtime_cache_v1';
const STREAM_CACHE_KEY = 'site_data_stream_cache_v1';
const CAPABILITIES_TTL_MS = 6 * 60 * 60 * 1000;

/** 写路径运行时上下文：同步循环成功解析后设置；null = 本会话不同步（钩子静默跳过）。 */
export interface SiteDataRuntimeContext {
  endpoint: SiteDataCloudEndpoint;
  capabilities: string[];
  /** 生产流 id（注册成功才有；缺 = observe 挂起，state 类 op 不受影响）。 */
  streamId: string | null;
  updatedAt: number;
}

interface CapabilitiesMeta {
  datasetEpoch: string;
  instanceId: string;
  capabilities: string[];
  cachedAt: number;
}

let activeContext: SiteDataRuntimeContext | null = null;
let cycleInFlight: Promise<SiteDataSyncCycleSummary> | null = null;
const senderByEndpoint = new Map<string, { datasetEpoch: string; sender: SiteDataMutationSender }>();

export function peekSiteDataRuntimeContext(): SiteDataRuntimeContext | null {
  return activeContext;
}

export function clearSiteDataRuntimeContext(): void {
  activeContext = null;
  senderByEndpoint.clear();
}

function bytesToHex32(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/** 写路径取 sender（hooks 复用）：按 (endpointKey, epoch) 缓存，epoch 切换自然换新 sender。 */
export function getSiteDataSender(endpoint: SiteDataCloudEndpoint, transport: SiteDataFetchTransport): SiteDataMutationSender {
  const key = siteDataEndpointKey(endpoint);
  const hit = senderByEndpoint.get(key);
  if (hit && hit.datasetEpoch === endpoint.datasetEpoch) return hit.sender;
  const sender = new SiteDataMutationSender(endpoint, transport, { onAcked: createAckReceiver(endpoint) });
  senderByEndpoint.set(key, { datasetEpoch: endpoint.datasetEpoch, sender });
  return sender;
}

/** 钩子侧 sender（无需重复传参）。 */
export function getSiteDataSenderForWrite(): SiteDataMutationSender | null {
  if (!activeContext) return null;
  return getSiteDataSender(activeContext.endpoint, sharedTransport());
}

function sharedTransport(): SiteDataFetchTransport {
  return createSiteDataFetchTransport({
    getCanonicalBaseUrl: async () => {
      try {
        const settings = await loadCloudSettings();
        const base = normalizeCloudBaseUrl(settings.baseUrl ?? '');
        return base ? normalizeCloudUrl(base) : '';
      } catch {
        return '';
      }
    },
    getAccessToken: async () => (await loadCloudSession())?.accessToken ?? null,
  });
}

async function readCacheTable(key: string): Promise<Record<string, unknown>> {
  const raw = await chrome.storage.local.get(key);
  const value = raw[key];
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

async function resolveEndpoint(transport: SiteDataFetchTransport): Promise<{ endpoint: SiteDataCloudEndpoint; capabilities: string[] } | null> {
  const settings = await loadCloudSettings();
  const base = normalizeCloudBaseUrl(settings.baseUrl ?? '');
  if (!base) return null;
  let canonical = '';
  try {
    canonical = normalizeCloudUrl(base);
  } catch {
    return null;
  }
  const session = await loadCloudSession();
  const accountId = String(session?.userId ?? '').trim();
  const deviceId = String(settings.deviceId ?? '').trim();
  if (!accountId || !deviceId) return null; // 未登录/无设备身份：不同步（登录恢复归 cloudSync 域）。
  const identityKey = `${canonical}|${accountId}|${deviceId}`;
  const table = await readCacheTable(RUNTIME_CACHE_KEY);
  const cached = table[identityKey] as CapabilitiesMeta | undefined;
  const fresh = cached && Date.now() - cached.cachedAt < CAPABILITIES_TTL_MS ? cached : null;
  let meta: CapabilitiesMeta | null = fresh ?? null;
  if (!meta) {
    const fetched = await fetchCapabilitiesMeta(transport);
    if (fetched) {
      meta = { ...fetched, cachedAt: Date.now() };
      await chrome.storage.local.set({ [RUNTIME_CACHE_KEY]: { ...table, [identityKey]: meta } });
    } else if (cached) {
      meta = cached; // 过期但不可达：保守沿用旧 epoch（服务端 epoch 校验会拦截错配，repair 路径兜底）。
    }
  }
  if (!meta?.datasetEpoch) return null;
  // 协议缺陷①绕行：instanceId 仅参与本地派生（信封不含），服务端非十进制时映射 "1"。
  const instanceId = /^[1-9][0-9]*$/.test(meta.instanceId) ? meta.instanceId : '1';
  const endpoint: SiteDataCloudEndpoint = {
    canonicalCloudUrl: canonical,
    instanceId,
    accountId,
    schemaVersion: 1,
    datasetEpoch: meta.datasetEpoch,
    deviceId,
  };
  return { endpoint, capabilities: meta.capabilities };
}

async function fetchCapabilitiesMeta(transport: SiteDataFetchTransport): Promise<Omit<CapabilitiesMeta, 'cachedAt'> | null> {
  let res: SiteDataTransportResponse;
  try {
    res = await transport.getCapabilities();
  } catch {
    return null;
  }
  if (res.outcomeUnknown || res.status !== 200) return null;
  try {
    const body = JSON.parse(new TextDecoder().decode(res.bodyBytes)) as Record<string, unknown>;
    const datasetEpoch = typeof body.datasetEpoch === 'string' ? body.datasetEpoch : '';
    if (!datasetEpoch) return null;
    const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((c): c is string => typeof c === 'string') : [];
    const instanceId = typeof body.instanceId === 'string' ? body.instanceId : '';
    return { datasetEpoch, instanceId, capabilities };
  } catch {
    return null;
  }
}

/** stream 注册：每 (endpointKey, epoch) 稳定一个 32hex 流；注册成功才授予写路径。 */
async function ensureProducerStream(endpoint: SiteDataCloudEndpoint, transport: SiteDataFetchTransport): Promise<string | null> {
  const table = await readCacheTable(STREAM_CACHE_KEY);
  const key = `${siteDataEndpointKey(endpoint)}|${endpoint.datasetEpoch}`;
  let streamId = typeof table[key] === 'string' && /^[0-9a-f]{32}$/.test(String(table[key])) ? String(table[key]) : '';
  if (!streamId) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    streamId = bytesToHex32(bytes);
  }
  const res = await transport.registerStream({ datasetEpoch: endpoint.datasetEpoch, streamId });
  if (res.status !== 200) return null; // 401/409（异设备占用/epoch 不符）：observe 挂起，state op 不受影响。
  await registerSiteDataProducerStream(endpoint, streamId);
  await chrome.storage.local.set({ [STREAM_CACHE_KEY]: { ...table, [key]: streamId } });
  return streamId;
}

function toWireRecords(response: SiteDataValidatedResponse): SiteDataPullWireRecord[] {
  return response.records.map(rec => ({
    kind: String(rec['kind'] ?? ''),
    key: rec['key'],
    revision: Number(rec['revision']),
    deleted: Boolean(rec['deleted']),
    payload: rec['payload'],
  }));
}

/** ACK 接收器（简报第 4 步）：成功/终态回执与记录落库、outbox 移除同事务；未知站点走 opaque。 */
export function createAckReceiver(endpoint: SiteDataCloudEndpoint): (actionId: string, requestJson: string, outcome: SiteDataSendOutcome) => Promise<void> {
  return async (actionId, requestJson, outcome) => {
    if (outcome.status === 'terminal') {
      await storeSiteDataReceipt(endpoint, actionId, { outcome: 'terminal', code: outcome.code, details: outcome.details ?? null });
      await removeSiteDataAction(endpoint, actionId);
      return;
    }
    if (outcome.status !== 'acked') return; // pump 只对 acked/terminal 调 onAcked；防御。
    const response = outcome.receipt as SiteDataValidatedResponse;
    if (!response || typeof response !== 'object' || !Array.isArray(response.records) || typeof response.status !== 'string') {
      throw new Error('site-data-ack-receipt-shape'); // 抛错 = sender 保留原 action 退避重试（零半写）。
    }
    let operations: Record<string, unknown>[] = [];
    try {
      const envelope = JSON.parse(requestJson) as { operations?: unknown };
      if (Array.isArray(envelope.operations)) operations = envelope.operations as Record<string, unknown>[];
    } catch {
      throw new Error('site-data-ack-request-json');
    }
    const wire = toWireRecords(response);
    const cursor = `ack:${actionId}`;
    const cls = classifySiteDataPullRecords(wire, new Set<string>(BUILT_IN_ADAPTED_SITE_IDS), cursor);
    const snapshot = await readSiteDataReceiveSnapshot(endpoint, cls.adapted.map(rec => rec.keyHex));
    const pendingControlActions = await countSiteDataPendingControlActions(endpoint);
    const ctx: SiteDataAckReceiveContext = {
      response: { ...response, records: cls.adapted as unknown as Record<string, unknown>[] },
      operations,
      locals: snapshot.locals,
      slots: snapshot.slots,
      pendingControlActions,
    };
    const decision = decideSiteDataAckReceive(ctx);
    await receiveSiteDataResponseRecords(endpoint, {
      records: cls.adapted as unknown as SiteDataReceiveWireRecord[],
      locals: snapshot.locals,
      dispositions: decision.dispositions,
      participationUpdates: decision.participationUpdates,
      receipt: response,
      actionId,
      removeActionId: actionId,
      opaque: cls.opaque,
      firstAckFenced: decision.firstAckFenced,
    });
    await applySiteDataDownlinkRecords(decision.dispositions.flatMap(d => d.status === 'save' && d.record ? [d.record] : []));
  };
}

export interface SiteDataSyncCycleSummary {
  skipped: 'not-configured' | null;
  streamId: string | null;
  pull: { bootstrapPages: number; pullPages: number; saved: number; opaque: number } | null;
  pullError: string | null;
  sent: { acked: number; terminal: number; retryable: number; authBlocked: boolean } | null;
  sendError: string | null;
  /** 冷窗口丢弃的补做条数；没登记补做实现时为 null，异常时 -1。 */
  replayed: number | null;
}

/** 补做实现的登记槽（见 siteDataWriteHook.installSiteDataReplayFlush 的成环说明）。 */
let replayFlush: (() => Promise<number>) | null = null;

export function registerSiteDataReplayFlush(fn: (() => Promise<number>) | null): void {
  replayFlush = fn;
}

/** 丢弃计数收口：一条聚合 WARN（不含任何业务标识）；取走即清零，两条周期出口都要走。 */
async function flushSiteDataDrops(): Promise<void> {
  // 计数落在共享存储里（见 siteDataDropCounters 头注释）：内存态按 JS 上下文隔离，
  // 曾在真机上出现「丢弃确实发生、周期也在跑、但 WARN 一条没出」，故必须 await 取全上下文视角。
  const drops = formatSiteDataDrops(await takeSiteDataDrops());
  if (drops) console.warn(`[siteData] ${drops}`);
}

/** 一个完整同步周期（互斥：在飞周期直接复用）。 */
export function runSiteDataSyncCycle(): Promise<SiteDataSyncCycleSummary> {
  if (!cycleInFlight) {
    cycleInFlight = executeSyncCycle().finally(() => { cycleInFlight = null; });
  }
  return cycleInFlight;
}

/** 写钩子触发的焐热最小间隔（毫秒）：一次丢弃之后同批的多次写不应各打一次网络。 */
export const SITE_DATA_WARMUP_MIN_INTERVAL_MS = 10_000;

let warmupInFlight: Promise<SiteDataSyncCycleSummary> | null = null;
let lastWarmupAttemptAt = 0;

/**
 * 主动焐热运行时上下文。
 *
 * 背景：`activeContext` 只在**一个周期跑成功之后**才置位（见 executeSyncCycle），
 * 而它是 service worker 的内存态——SW 冷启到首个周期之间、以及空闲休眠到
 * 下一次闹钟之间（默认 15 分钟），用户此刻的状态标记会整条被 `no-context` 丢弃。
 * 计数改造让它「看得见」，本函数负责把窗口本身缩短。
 *
 * 语义：ctx 已在位则什么都不做；已有周期在飞则复用；`write-miss` 触发带节流，
 * 避免一次丢弃引发的连续写各打一次网络。失败不抛——周期自身的分诊已经处理过
 * 登录态与端点问题，这里再抛只会把异常塞回存储写路径。
 */
export function warmSiteDataRuntime(
  reason: 'sw-start' | 'write-miss',
  now: () => number = Date.now,
): Promise<SiteDataSyncCycleSummary | null> {
  if (activeContext) return Promise.resolve(null);
  if (warmupInFlight) return warmupInFlight;
  if (reason === 'write-miss' && now() - lastWarmupAttemptAt < SITE_DATA_WARMUP_MIN_INTERVAL_MS) {
    return Promise.resolve(null);
  }
  lastWarmupAttemptAt = now();
  warmupInFlight = runSiteDataSyncCycle().finally(() => { warmupInFlight = null; });
  return warmupInFlight;
}

async function executeSyncCycle(): Promise<SiteDataSyncCycleSummary> {
  const summary: SiteDataSyncCycleSummary = { skipped: null, streamId: null, pull: null, pullError: null, sent: null, sendError: null, replayed: null };
  const transport = sharedTransport();
  const resolved = await resolveEndpoint(transport);
  if (!resolved) {
    activeContext = null;
    summary.skipped = 'not-configured';
    // 提前返回也要收口：周期没跑成时，写钩子的丢弃同样需要可见（工单 2026-11-25-ticket-site-data-status-tx §6）
    await flushSiteDataDrops();
    return summary;
  }
  const { endpoint, capabilities } = resolved;
  await ensureSiteDataPartition(endpoint);
  const streamId = await ensureProducerStream(endpoint, transport);
  activeContext = { endpoint, capabilities, streamId, updatedAt: Date.now() };
  summary.streamId = streamId;

  // 滞留清理（工单 2026-11-25-ticket-site-data-outbox-stranding）：换地址/换账号/换设备后，
  // 旧服务端身份的待发队列既不会被发送也不会被隔离，永久滞留且界面上看不见。
  // 当前身份确认之后就地丢弃旧身份状态，并留一条聚合 WARN（不含任何业务标识）。
  const purged = await purgeSiteDataEndpointsExcept(endpoint);
  if (purged.removedEndpoints > 0) {
    console.warn(
      `[siteData] 清理失效服务端身份的本地状态: hosts=${purged.staleHosts.join('|') || 'unknown'} `
      + `endpoints=${purged.removedEndpoints} partitions=${purged.removedPartitions} `
      + `actions=${purged.removedActions} pending=${purged.strandedPending} records=${purged.removedRecords}`,
    );
    // WARN 只有开着 DevTools 才看得见；这条摘要落盘给设置页展示（只含主机名与条数）
    await recordSiteDataPurgeNotice(purged);
  }

  // 冷窗口丢弃的补做（工单 2026-11-25-ticket-site-data-cold-window-drop §5 后半）：
  // 放在当前身份确认之后、拉取之前，这样补出来的待发能搭上本轮的发送步骤。
  if (replayFlush) {
    try {
      const replayed = await replayFlush();
      summary.replayed = replayed;
      if (replayed > 0) console.warn(`[siteData] 补做冷窗口丢弃的状态变更: 条数=${replayed}`);
    } catch {
      summary.replayed = -1; // 补做是旁路，出问题不许带崩周期
    }
  }

  // 写钩子的静默丢弃在此收口成一条日志（工单 2026-11-25-ticket-site-data-write-hook-silent-drop）：
  // 六类不入队情形在生产完全同形，之前只能靠插诊断件分辨是哪条断的。
  await flushSiteDataDrops();

  const puller = new SiteDataBootstrapPuller({ endpoint, transport });
  try {
    const state = await puller.readState();
    let bootstrapPages = 0;
    let bootstrappedThisCycle = false;
    if (state.transportCursor === undefined && !state.bootstrapCompletion) {
      // 含零页完成：bootstrap 提交即推进 transport cursor，本轮必须继续拉 changes。
      bootstrapPages = (await puller.runBootstrap()).pages;
      bootstrappedThisCycle = true;
    }
    const changes = state.transportCursor !== undefined || bootstrappedThisCycle
      ? await puller.pullChanges()
      : { pages: 0, stopped: 'empty' as const, outcomes: [] };
    let saved = 0;
    let opaque = 0;
    for (const outcome of changes.outcomes) { saved += outcome.savedCount; opaque += outcome.opaqueCount; }
    summary.pull = { bootstrapPages, pullPages: changes.pages, saved, opaque };
  } catch (error) {
    summary.pull = null;
    if (error instanceof SiteDataBootstrapError) {
      summary.pullError = error.code;
      if (error.code === 'bootstrap-required') {
        try { await puller.runBootstrap(); summary.pullError = null; } catch (e2) { summary.pullError = e2 instanceof SiteDataBootstrapError ? e2.code : 'bootstrap-failed'; }
      } else if (error.code === 'cursor-reset-required' || error.code === 'epoch-mismatch') {
        try { await puller.repairCursorViaBootstrap(); summary.pullError = null; } catch (e2) { summary.pullError = e2 instanceof SiteDataBootstrapError ? e2.code : 'repair-failed'; }
      } else if (error.code === 'auth') {
        // 尽力恢复会话（cloudSync 恢复器内部有跨上下文独占与退避）；本轮放弃拉取。
        try { await recoverCloudAuthSession('site-data-sync'); } catch { /* 静默：下次闹钟继续 */ }
      }
      // transport-unknown / opaque-capacity / pull-error：不动游标，等下轮。
    } else {
      summary.pullError = 'pull-exception';
    }
  }

  try {
    const sender = getSiteDataSender(endpoint, transport);
    const outcomes = await sender.pump(8);
    let acked = 0;
    let terminal = 0;
    let retryable = 0;
    for (const item of outcomes) {
      if (item.outcome.status === 'acked') acked += 1;
      else if (item.outcome.status === 'terminal') terminal += 1;
      else retryable += 1;
    }
    summary.sent = { acked, terminal, retryable, authBlocked: sender.blocked };
  } catch {
    summary.sendError = 'pump-exception';
  }
  return summary;
}

/** 云闹钟挂线（bootstrap step 'site-data-sync' 调用；幂等覆盖同名闹钟）。 */
export function setupSiteDataSyncAlarm(): void {
  try {
    chrome.alarms.create(SITE_DATA_SYNC_ALARM, { periodInMinutes: SITE_DATA_SYNC_PERIOD_MINUTES, delayInMinutes: 1 });
  } catch { /* alarms 不可用时静默（手动同步路径仍可用）。 */ }
}

export async function handleSiteDataSyncAlarm(): Promise<void> {
  await runSiteDataSyncCycle();
}
