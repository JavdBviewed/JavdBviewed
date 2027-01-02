/**
 * @file backgroundProxy.ts
 * @description 115 v2 后台代理：所有发往 115 的请求统一经账号级请求闸门 reserve/report 后再发出
 * @module features/drive115
 */
// src/features/drive115/v2/backgroundProxy.ts
// 抽离 115 v2 后台代理（解决内容脚本 CORS）
//
// 闸门接入口径（.trellis/spec/shared/drive115-account-gate.md、design.md 5.2）：
// - 每个实际 HTTP 请求（含多端点回退/重试）各自 reserve → fetch → report；
// - bucket 由消息类型（list_files_v2 支持 payload.gateBucket 覆盖）决定；
// - 设备码/扫码状态/换 token 三个登录端点不接数据桶（H-12 例外，保持既有轮询节奏）；
// - 770004（数字/字符串、state 假值）触发账号冷却，剩余端点不再尝试，响应带可识别的 gate 拒绝字段；
// - 预检失败（缺 token/参数）在 reserve 之前返回，不消耗配额。
import {
  extractStreamUrlFromPlayResponse,
  inferDrive115StreamType,
  maskDrive115StreamUrlForLog,
  type Drive115PlaybackEndpointKind,
} from './streamResponse';
import {
  DRIVE115_GATE_REASONS,
  classifyDrive115Response,
  isDrive115GateBucketId,
  isValidDrive115AccountKey,
  resolveDrive115AccountKeyFromSettings,
  type Drive115GateBucketId,
  type Drive115GateClassification,
  type Drive115GateClient,
  type Drive115GateReportInput,
  type Drive115GateReserveDecision,
  type Drive115GateReserveResponse,
} from '../gate/gateProtocol';
import { getDrive115GateService } from '../gate/backgroundGateService';
import { getDrive115GateMessageClient } from '../gate/gateMessageClient';
import { getSettings } from '../../../utils/storage';

function logDrive115Proxy(message: string, data?: any): void {
  try {
    if (data !== undefined) console.info(`[115Proxy] ${message}`, data);
    else console.info(`[115Proxy] ${message}`);
  } catch {}
}

/**
 * 以宿主全局（WorkerGlobalScope / self）为 this 调用 fetch。
 *
 * MV3 Service Worker 中个别环境下在模块内裸调 `fetch(...)` 会丢失宿主 this 绑定并抛
 * `TypeError: Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation`。
 * 该后台代理运行在 Service Worker，是 115 open API 的主执行路径（dashboard 经
 * chrome.runtime 转发到此），必须统一经由此处绑定宿主全局再调用。
 *
 * 这是本文件唯一的原始 fetch 出口：
 * - 数据请求走 proxyGatedFetch → executeDrive115GatedRequest（先 reserve 后 report）
 * - 三个登录端点走 authNativeFetch（H-12 明示例外，不接数据桶）
 */
function nativeFetch(input: any, init?: any): Promise<Response> {
  const target = (globalThis as any).fetch;
  return Function.prototype.apply.call(target, globalThis, init === undefined ? [input] : [input, init]);
}

/**
 * 登录端点专用（不入数据桶）：设备码、扫码状态轮询、换取 token。
 * 只有这三个端点的调用允许绕过数据闸门（H-12），源码防漏测试按此白名单校验。
 */
function authNativeFetch(input: any, init?: any): Promise<Response> {
  return nativeFetch(input, init);
}

/**
 * 将底层平台错误翻译成可读文案，避免把
 * "Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation"
 * 这类底层细节直接透传到界面卡片。
 */
function friendlyRequestError(e: any, fallback = ''): string {
  const msg = e instanceof Error ? e.message : String(e || '');
  if (/illegal invocation/i.test(msg)) {
    return '当前运行环境无法发起该请求（后台代理异常），请稍后重试或检查扩展后台是否正常';
  }
  if (/failed to fetch|networkerror|load failed|network request failed|timed? ?out|timeout/i.test(msg)) {
    return '网络异常，无法连接 115 服务，请稍后重试';
  }
  return msg || fallback;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error ?? '') || '未知错误';
}

// ---------------------------------------------------------------------------
// 账号级请求闸门：block 形状、client 解析、每请求 reserve/report
// ---------------------------------------------------------------------------

export interface Drive115GateBlock {
  /** 拒绝原因（770004-cooldown / request-spacing / bucket-backoff / daily-budget / gate-unavailable ...） */
  reason: string;
  /** 可重试时间（Unix 毫秒）；0 表示未知 */
  retryAt: number;
  /** 供调用方识别的错误码：770004 冷却为 '770004-cooldown'，其余为 reason */
  code: string;
  message: string;
  cooldownUntil?: number;
  cooldownStreak?: number;
  probe?: boolean;
}

const GATE_REJECT_MESSAGES: Record<string, string> = {
  [DRIVE115_GATE_REASONS.COOLDOWN_770004]: '115 账号访问达到上限（770004），已暂停请求，请稍后重试',
  [DRIVE115_GATE_REASONS.PROBE_IN_FLIGHT]: '115 账号正在恢复探测，请稍后重试',
  [DRIVE115_GATE_REASONS.REQUEST_SPACING]: '115 接口请求过于频繁，请稍后重试',
  [DRIVE115_GATE_REASONS.BUCKET_BACKOFF]: '115 接口暂时受限，请稍后重试',
  [DRIVE115_GATE_REASONS.DAILY_BUDGET]: '今日 115 请求额度已用完，请明日再试',
  'gate-unavailable': '115 请求闸门不可用，已暂停请求',
  'invalid-account': '115 账号标识无效，无法放行请求',
  'invalid-bucket': '115 接口桶配置无效',
  'invalid-lease': '115 请求许可无效',
  'storage-error': '115 请求闸门状态读取失败，已暂停请求',
};

/** 由拒绝原因构造统一 block；770004 冷却的 code 固定为 '770004-cooldown' */
export function drive115GateBlockForReason(
  reason: string,
  extra?: { retryAt?: number; cooldownUntil?: number; cooldownStreak?: number; probe?: boolean },
): Drive115GateBlock {
  const normalized = reason || 'gate-unavailable';
  const block: Drive115GateBlock = {
    reason: normalized,
    retryAt: typeof extra?.retryAt === 'number' && Number.isFinite(extra.retryAt) ? extra.retryAt : 0,
    code: normalized === DRIVE115_GATE_REASONS.COOLDOWN_770004 ? '770004-cooldown' : normalized,
    message: GATE_REJECT_MESSAGES[normalized] || '115 请求闸门拒绝了本次请求',
  };
  if (extra && typeof extra.cooldownUntil === 'number') block.cooldownUntil = extra.cooldownUntil;
  if (extra && typeof extra.cooldownStreak === 'number') block.cooldownStreak = extra.cooldownStreak;
  if (extra?.probe) block.probe = true;
  return block;
}

function drive115GateDecisionToBlock(decision: Drive115GateReserveDecision): Drive115GateBlock {
  return drive115GateBlockForReason(decision.reason || 'gate-unavailable', {
    retryAt: decision.retryAt || decision.cooldownUntil || 0,
    cooldownUntil: decision.cooldownUntil,
    cooldownStreak: decision.cooldownStreak,
    probe: decision.probe,
  });
}

function drive115GateReserveFailureBlock(response: unknown): Drive115GateBlock {
  const raw = response as { reason?: unknown; error?: unknown } | null | undefined;
  const reason = typeof raw?.reason === 'string' && raw.reason ? raw.reason : 'gate-unavailable';
  return drive115GateBlockForReason(reason, { retryAt: 0 });
}

/** 115 业务返回 770004（或 state 假值）时，冷却已写入；返回可识别的账号冷却 block */
function drive115GateAccountLimitBlock(cooldownUntil?: number, cooldownStreak?: number): Drive115GateBlock {
  return drive115GateBlockForReason(DRIVE115_GATE_REASONS.COOLDOWN_770004, {
    retryAt: typeof cooldownUntil === 'number' && cooldownUntil > 0 ? cooldownUntil : 0,
    cooldownUntil: typeof cooldownUntil === 'number' && cooldownUntil > 0 ? cooldownUntil : 0,
    cooldownStreak,
  });
}

/** 把 gate block 展开为响应字段（仅失败响应携带，成功响应形状保持不变） */
export function drive115GateBlockedFields(block: Drive115GateBlock): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    gateBlocked: true,
    reason: block.reason,
    retryAt: block.retryAt,
    code: block.code,
    gateReason: block.reason,
    gateRetryAt: block.retryAt,
  };
  if (typeof block.cooldownUntil === 'number') fields.cooldownUntil = block.cooldownUntil;
  if (typeof block.cooldownStreak === 'number') fields.cooldownStreak = block.cooldownStreak;
  if (block.probe) fields.probe = true;
  return fields;
}

/** 判断一个代理/直连失败响应是否属于闸门拒绝（调用方不得回退直连或重试） */
export function isDrive115GateBlockedResponse(response: unknown): boolean {
  if (!response || typeof response !== 'object') return false;
  const raw = response as Record<string, unknown>;
  return raw.gateBlocked === true || raw.gateRejected === true || raw.code === '770004-cooldown';
}

function gateBlockedResponse(
  block: Drive115GateBlock,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { success: false, message: block.message, ...drive115GateBlockedFields(block), ...extra };
}

/** 解析当前 115 账号键（appId:uid；缺 uid 时回落本地占位键）。读取失败返回 null（fail-closed） */
export async function resolveDrive115GateAccountKey(): Promise<string | null> {
  try {
    const settings = await getSettings();
    const info = resolveDrive115AccountKeyFromSettings(settings);
    return isValidDrive115AccountKey(info.accountKey) ? info.accountKey : null;
  } catch {
    return null;
  }
}

export interface Drive115GateReportSummary {
  cooldownUntil: number;
  cooldownStreak: number;
}

/** report 失败不阻塞主流程（闸门服务自身有队列/持久化），但必须尝试回报 */
async function drive115GateReportSafely(
  gate: Drive115GateClient,
  input: Drive115GateReportInput,
): Promise<Drive115GateReportSummary | undefined> {
  try {
    const response = await gate.report(input);
    if (response && response.success === true && response.decision && response.decision.status) {
      const status = response.decision.status;
      return {
        cooldownUntil: typeof status.cooldownUntil === 'number' ? status.cooldownUntil : 0,
        cooldownStreak: typeof status.cooldownStreak === 'number' ? status.cooldownStreak : 0,
      };
    }
  } catch (error) {
    logDrive115Proxy('gate report failed', { client: input.client, error: errorText(error) });
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 闸门客户端解析（后台单例 / 页面消息 / 单测注入）
// ---------------------------------------------------------------------------

let testGateClient: Drive115GateClient | null = null;

/** 单测注入：传 null 恢复真实闸门 */
export function setDrive115V2GateClientForTests(client: Drive115GateClient | null): void {
  testGateClient = client;
}

function isDrive115BackgroundWorkerContext(): boolean {
  try {
    if (typeof window !== 'undefined') return false;
    const scopeCtor = (globalThis as any).ServiceWorkerGlobalScope;
    return typeof scopeCtor === 'function' && (globalThis as any) instanceof scopeCtor;
  } catch {
    return false;
  }
}

/**
 * 解析调用方应使用的闸门客户端：
 * - 后台内部上下文（Service Worker 或显式 skipBackgroundProxy）：直接调后台单例，避免 self-message 失效；
 * - 页面/内容脚本：经 runtime 消息请求后台单例；
 * - 单测注入优先。
 */
export function resolveDrive115V2GateClient(options: { backgroundInternal?: boolean } = {}): Drive115GateClient {
  if (testGateClient) return testGateClient;
  const backgroundInternal = options.backgroundInternal === true || isDrive115BackgroundWorkerContext();
  if (!backgroundInternal
    && typeof chrome !== 'undefined'
    && !!chrome.runtime?.id
    && typeof chrome.runtime.sendMessage === 'function') {
    return getDrive115GateMessageClient();
  }
  return getDrive115GateService();
}

/** 后台代理侧客户端：直接使用后台单例（可在单测注入） */
export function getDrive115V2GateClient(): Drive115GateClient {
  return testGateClient ?? getDrive115GateService();
}

/**
 * 单测专用：放行型假闸门（每次 reserve 都许可、report 恒成功）。
 * 供既有 v2 用例保留「多端点连续请求」原断言；新闸门用例应注入记录型/真实闸门。
 */
export function createDrive115AllowAllGateClientForTests(): Drive115GateClient {
  let seq = 0;
  const emptyStatus = { cooldownUntil: 0, cooldownStreak: 0 } as any;
  return {
    async reserve(input) {
      seq += 1;
      return {
        success: true,
        decision: {
          allowed: true,
          reason: 'allowed',
          retryAt: 0,
          now: Date.now(),
          accountKey: input.accountKey || 'test:test',
          bucket: input.bucket,
          leaseId: `test-lease-${seq}`,
          nextAllowedAt: 0,
          cooldownUntil: 0,
          cooldownStreak: 0,
          probe: false,
          source: 'local' as const,
        },
      };
    },
    async report(input) {
      return {
        success: true,
        decision: {
          accepted: true,
          applied: true,
          idempotent: false,
          outcomeKind: input.kind || (input.ok ? 'success' : 'transient'),
          now: Date.now(),
          accountKey: input.accountKey || 'test:test',
          bucket: input.bucket,
          status: emptyStatus,
          source: 'local' as const,
        },
      };
    },
    async status() {
      return { success: true, status: emptyStatus };
    },
    async merge() {
      return { success: true, status: emptyStatus };
    },
  };
}

// ---------------------------------------------------------------------------
// 单个物理 HTTP 请求的闸门执行器（一次 reserve → fetch → 一次 report）
// ---------------------------------------------------------------------------

export type Drive115GatedRequestResult =
  | { blocked: true; block: Drive115GateBlock; classification?: Drive115GateClassification; raw?: any }
  | { blocked: false; networkError: unknown }
  | {
      blocked: false;
      status: number;
      ok: boolean;
      statusText: string;
      body: any;
      classification: Drive115GateClassification;
      cooldownUntil: number;
    };

export interface Drive115GatedRequestInput {
  url: string;
  init?: any;
  bucket: Drive115GateBucketId;
  /** 调用方标识（日志/诊断用） */
  client: string;
  fetchImpl: (input: any, init?: any) => Promise<any>;
  gate: Drive115GateClient;
}

/**
 * 执行一次受闸门保护的 115 HTTP 请求：
 * 1. 解析账号键；2. reserve（被拒绝/异常时不发 HTTP，返回 gate block）；
 * 3. 发请求；4. 响应按 classifyDrive115Response 分类后带 leaseId report；
 * 5. 770004 冷却时返回 gate block（调用方不得再发后续端点/回退）。
 * 每次调用只对应一个物理 HTTP 请求，调用方不得在外部重复 reserve/report。
 */
export async function executeDrive115GatedRequest(
  input: Drive115GatedRequestInput,
): Promise<Drive115GatedRequestResult> {
  const accountKey = await resolveDrive115GateAccountKey();
  if (!accountKey) {
    return { blocked: true, block: drive115GateBlockForReason('gate-unavailable', { retryAt: 0 }) };
  }
  const gate = input.gate;
  let reserve: Drive115GateReserveResponse | undefined;
  try {
    reserve = await gate.reserve({ accountKey, bucket: input.bucket, client: input.client });
  } catch (error) {
    logDrive115Proxy('gate reserve failed', { client: input.client, error: errorText(error) });
    return { blocked: true, block: drive115GateBlockForReason('gate-unavailable', { retryAt: 0 }) };
  }
  if (!reserve || reserve.success !== true) {
    return { blocked: true, block: drive115GateReserveFailureBlock(reserve) };
  }
  const decision = reserve.decision;
  if (!decision || !decision.allowed) {
    return {
      blocked: true,
      block: decision ? drive115GateDecisionToBlock(decision) : drive115GateBlockForReason('gate-unavailable', { retryAt: 0 }),
    };
  }
  if (typeof decision.leaseId !== 'string' || !decision.leaseId) {
    return { blocked: true, block: drive115GateBlockForReason('invalid-lease', { retryAt: 0 }) };
  }
  const leaseId = decision.leaseId;

  let response: any;
  try {
    response = await input.fetchImpl(input.url, input.init);
  } catch (networkError) {
    // 网络层失败也要回报（桶级普通失败退避），但不触发账号冷却
    await drive115GateReportSafely(gate, {
      accountKey,
      bucket: input.bucket,
      leaseId,
      ok: false,
      kind: 'transient',
      client: input.client,
    });
    return { blocked: false, networkError };
  }

  const status = typeof response?.status === 'number' && Number.isFinite(response.status) ? response.status : 0;
  let body: any;
  let parsed = false;
  try {
    body = await response.json();
    parsed = true;
  } catch {
    parsed = false;
  }
  const classification = classifyDrive115Response({
    httpStatus: status > 0 ? status : undefined,
    body: parsed ? body : undefined,
  });
  const report = await drive115GateReportSafely(gate, {
    accountKey,
    bucket: input.bucket,
    leaseId,
    ok: classification.ok,
    httpStatus: status > 0 ? status : undefined,
    code: classification.code || undefined,
    kind: classification.kind,
    client: input.client,
  });
  if (classification.kind === 'account-limit') {
    return {
      blocked: true,
      block: drive115GateAccountLimitBlock(report?.cooldownUntil, report?.cooldownStreak),
      classification,
      raw: parsed ? body : undefined,
    };
  }
  return {
    blocked: false,
    status: response?.status ?? 0,
    ok: !!response?.ok,
    statusText: response?.statusText ?? '',
    body: parsed ? body : {},
    classification,
    cooldownUntil: report?.cooldownUntil ?? 0,
  };
}

// ---------------------------------------------------------------------------
// 后台代理分支实现
// ---------------------------------------------------------------------------

function proxyGatedFetch(input: {
  url: string;
  init?: any;
  bucket: Drive115GateBucketId;
  client: string;
}): Promise<Drive115GatedRequestResult> {
  return executeDrive115GatedRequest({
    url: input.url,
    init: input.init,
    bucket: input.bucket,
    client: input.client,
    fetchImpl: nativeFetch,
    gate: getDrive115V2GateClient(),
  });
}

async function handleAddTaskUrls(message: any): Promise<any> {
  const payload = message.payload || {};
  const accessToken = String(payload.accessToken || '').trim();
  const urls = String(payload.urls || '');
  const wp_path_id = payload.wp_path_id;
  const base = String(payload.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  const correlationId = String(payload.correlationId || '').trim();
  const taskId = String(payload.taskId || '').trim();
  if (!accessToken || !urls) {
    return { success: false, message: '缺少 accessToken 或 urls' };
  }

  const fd = new FormData();
  fd.set('urls', urls);
  if (wp_path_id !== undefined) fd.set('wp_path_id', String(wp_path_id));

  const fetchStartedAt = Date.now();
  const slowWarnMs = 10000;
  const slowWarnTimer = setTimeout(() => {
    logDrive115Proxy('add_task_urls still pending', {
      taskId,
      correlationId,
      waitedMs: Date.now() - fetchStartedAt,
      wp_path_id: wp_path_id ?? 'root',
    });
  }, slowWarnMs);

  logDrive115Proxy('add_task_urls fetch start', {
    taskId,
    correlationId,
    wp_path_id: wp_path_id ?? 'root',
    startedAt: fetchStartedAt,
  });

  const result = await proxyGatedFetch({
    url: `${base}/open/offline/add_task_urls`,
    init: {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
      },
      body: fd,
    },
    bucket: 'download-playback',
    client: 'backgroundProxy.add_task_urls_v2',
  });
  clearTimeout(slowWarnTimer);

  if (result.blocked) {
    logDrive115Proxy('add_task_urls gate blocked', {
      taskId,
      correlationId,
      reason: result.block.reason,
      retryAt: result.block.retryAt,
    });
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    logDrive115Proxy('add_task_urls fetch error', {
      taskId,
      correlationId,
      durationMs: Date.now() - fetchStartedAt,
      error: errorText(result.networkError),
    });
    return { success: false, message: friendlyRequestError(result.networkError, '后台请求失败') };
  }

  const raw = result.body;
  const ok = result.classification.ok;
  const data = (raw && (raw.data || raw.result)) || undefined;
  logDrive115Proxy('add_task_urls fetch done', {
    taskId,
    correlationId,
    ok,
    status: result.status,
    durationMs: Date.now() - fetchStartedAt,
  });
  return { success: ok, message: raw?.message || raw?.error, raw, data };
}

async function handleRefreshToken(message: any): Promise<any> {
  const rt = String(message?.payload?.refreshToken || '').trim();
  const refreshBase = 'https://passportapi.115.com';
  if (!rt) {
    return { success: false, message: '缺少 refresh_token' };
  }
  const fd = new URLSearchParams();
  fd.set('refresh_token', rt);
  const result = await proxyGatedFetch({
    url: `${refreshBase}/open/refreshToken`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
      body: fd.toString(),
    },
    bucket: 'auth-refresh',
    client: 'backgroundProxy.refresh_token_v2',
  });
  if (result.blocked) {
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    return { success: false, message: friendlyRequestError(result.networkError, '后台刷新请求失败') };
  }
  return { success: result.classification.ok, raw: result.body };
}

async function handleAuthDeviceCode(message: any): Promise<any> {
  const clientId = String(message?.payload?.clientId || '').trim();
  const codeChallenge = String(message?.payload?.codeChallenge || '').trim();
  const codeChallengeMethod = String(message?.payload?.codeChallengeMethod || 'sha256').trim() || 'sha256';
  if (!clientId || !codeChallenge) {
    return { success: false, message: '缺少 client_id 或 code_challenge' };
  }
  const fd = new URLSearchParams();
  fd.set('client_id', clientId);
  fd.set('code_challenge', codeChallenge);
  fd.set('code_challenge_method', codeChallengeMethod);
  const res = await authNativeFetch('https://passportapi.115.com/open/authDeviceCode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
    body: fd.toString(),
  });
  const raw = await res.json().catch(() => ({} as any));
  const ok = !!(raw?.data?.uid) || (typeof raw?.state === 'boolean' ? raw.state : res.ok);
  return { success: ok, message: raw?.message || raw?.error, raw };
}

async function handlePollAuthStatus(message: any): Promise<any> {
  const uid = String(message?.payload?.uid || '').trim();
  const time = String(message?.payload?.time || '').trim();
  const sign = String(message?.payload?.sign || '').trim();
  if (!uid || !time || !sign) {
    return { success: false, message: '缺少 uid、time 或 sign' };
  }
  const url = new URL('https://qrcodeapi.115.com/get/status/');
  url.searchParams.set('uid', uid);
  url.searchParams.set('time', time);
  url.searchParams.set('sign', sign);
  const res = await authNativeFetch(url.toString(), {
    method: 'GET',
    headers: { 'Accept': 'application/json' },
  });
  const raw = await res.json().catch(() => ({} as any));
  const ok = raw?.state !== undefined || (typeof raw?.code === 'number') || res.ok;
  return { success: !!ok, message: raw?.message || raw?.error, raw };
}

async function handleExchangeDeviceCode(message: any): Promise<any> {
  const uid = String(message?.payload?.uid || '').trim();
  const codeVerifier = String(message?.payload?.codeVerifier || '').trim();
  if (!uid || !codeVerifier) {
    return { success: false, message: '缺少 uid 或 code_verifier' };
  }
  const fd = new URLSearchParams();
  fd.set('uid', uid);
  fd.set('code_verifier', codeVerifier);
  const res = await authNativeFetch('https://passportapi.115.com/open/deviceCodeToToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
    body: fd.toString(),
  });
  const raw = await res.json().catch(() => ({} as any));
  const token = raw?.data || raw;
  const ok = !!token?.access_token || (typeof raw?.state === 'boolean' ? raw.state : res.ok);
  return { success: !!ok, message: raw?.message || raw?.error, raw };
}

async function handleListFiles(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  const query = message?.payload?.query || {};
  const gateBucketRaw = message?.payload?.gateBucket;
  const bucket: Drive115GateBucketId = isDrive115GateBucketId(gateBucketRaw) ? gateBucketRaw : 'file-ops';
  if (!accessToken) {
    return { success: false, message: '缺少 access_token' };
  }

  const url = new URL(`${base}/open/ufile/files`);
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      url.searchParams.set(key, String(value));
    }
  });

  const result = await proxyGatedFetch({
    url: url.toString(),
    init: {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
      },
    },
    bucket,
    client: 'backgroundProxy.list_files_v2',
  });
  if (result.blocked) {
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    return { success: false, message: friendlyRequestError(result.networkError, '后台文件列表请求失败') };
  }
  const raw = result.body;
  return {
    success: result.classification.ok,
    message: raw?.message || raw?.error,
    raw,
    data: raw?.data,
    path: raw?.path,
  };
}

async function handleGetQuotaInfo(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  if (!accessToken) {
    return { success: false, message: '缺少 access_token' };
  }
  const result = await proxyGatedFetch({
    url: `${base}/open/offline/get_quota_info`,
    init: {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
      },
    },
    bucket: 'download-playback',
    client: 'backgroundProxy.get_quota_info_v2',
  });
  if (result.blocked) {
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    return { success: false, message: friendlyRequestError(result.networkError, '后台配额请求失败') };
  }
  return { success: result.classification.ok, raw: result.body };
}

async function handleDeleteFiles(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  const fileIds = Array.isArray(message?.payload?.fileIds)
    ? message.payload.fileIds.map((id: unknown) => String(id || '').trim()).filter(Boolean)
    : [];
  if (!accessToken || !fileIds.length) {
    return { success: false, message: '缺少 accessToken 或 fileIds' };
  }
  const endpoints = [`${base}/open/rb/delete`, `${base}/open/ufile/delete`];
  let lastMsg = '删除接口均不可用';
  let lastRaw: any;
  let lastEndpoint: string | undefined;
  let attemptedBeforeBlock = false;

  for (const url of endpoints) {
    const fd = new FormData();
    fd.set('file_id', fileIds.join(','));
    fd.set('file_ids', fileIds.join(','));
    const result = await proxyGatedFetch({
      url,
      init: {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        body: fd,
      },
      bucket: 'file-ops',
      client: 'backgroundProxy.delete_files_v2',
    });
    if (result.blocked) {
      if (attemptedBeforeBlock) {
        return {
          success: false,
          message: lastMsg,
          ...(lastRaw !== undefined ? { raw: lastRaw } : {}),
          ...(lastEndpoint ? { endpoint: lastEndpoint } : {}),
        };
      }
      return gateBlockedResponse(result.block, {
        ...(result.raw !== undefined ? { raw: result.raw } : {}),
        endpoint: url,
      });
    }
    attemptedBeforeBlock = true;
    if ('networkError' in result) {
      lastMsg = friendlyRequestError(result.networkError, '后台删除请求失败');
      // 与既有终态形状一致：网络失败的末次端点不携带更早端点的 raw/endpoint
      lastRaw = undefined;
      lastEndpoint = undefined;
      continue;
    }
    const raw = result.body;
    lastRaw = raw;
    lastEndpoint = url;
    const ok = result.classification.ok && result.ok;
    if (ok) {
      return { success: true, raw, endpoint: url };
    }
    lastMsg = raw?.message || raw?.error || `删除失败 (${result.status})`;
  }
  return {
    success: false,
    message: lastMsg,
    ...(lastRaw !== undefined ? { raw: lastRaw } : {}),
    ...(lastEndpoint ? { endpoint: lastEndpoint } : {}),
  };
}

async function handleVideoPlay(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const pickCode = String(message?.payload?.pickCode || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  if (!accessToken || !pickCode) {
    return { success: false, message: '缺少 accessToken 或 pickCode' };
  }
  const endpoints: Array<{ url: string; kind: Drive115PlaybackEndpointKind; init: () => RequestInit }> = [
    // 直链视频优先走 POST downurl，再回退 /open/video/play 的 HLS
    {
      url: `${base}/open/ufile/downurl`,
      kind: 'downurl',
      init: () => {
        const body = new FormData();
        body.set('pick_code', pickCode);
        return { method: 'POST', body };
      },
    },
    {
      url: `${base}/open/video/play?pick_code=${encodeURIComponent(pickCode)}`,
      kind: 'video_play',
      init: () => ({ method: 'GET' }),
    },
    {
      url: `${base}/open/video/play?pickcode=${encodeURIComponent(pickCode)}`,
      kind: 'video_play',
      init: () => ({ method: 'GET' }),
    },
    // POST /open/video/play（FormData）= 115 开放平台不存在端点，网关恒定回假错误，已删
  ];

  const extractUrl = (json: unknown): string | undefined => extractStreamUrlFromPlayResponse(json);
  let firstBizMsg = '';
  let lastResponse: { raw: any; endpoint: string; message: string } | null = null;
  let lastWasNetworkError = false;
  let attemptedBeforeBlock = false;

  for (const endpoint of endpoints) {
    const result = await proxyGatedFetch({
      url: endpoint.url,
      init: {
        ...endpoint.init(),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      },
      bucket: 'download-playback',
      client: 'backgroundProxy.video_play_v2',
    });
    if (result.blocked) {
      logDrive115Proxy(`取流结果：${endpoint.url.split('?')[0]}，gate-blocked，reason=${result.block.reason}`);
      if (attemptedBeforeBlock) {
        if (firstBizMsg) {
          return lastResponse && !lastWasNetworkError
            ? { success: false, message: firstBizMsg, raw: lastResponse.raw, endpoint: lastResponse.endpoint }
            : { success: false, message: firstBizMsg };
        }
        if (lastWasNetworkError) {
          return { success: false, message: '后台取流请求失败' };
        }
        if (lastResponse) {
          return {
            success: false,
            message: lastResponse.message || '响应中无播放地址',
            raw: lastResponse.raw,
            endpoint: lastResponse.endpoint,
          };
        }
      }
      return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
    }
    attemptedBeforeBlock = true;
    if ('networkError' in result) {
      logDrive115Proxy(`取流结果：${endpoint.url.split('?')[0]}，status=network-error，bizMsg=-`);
      lastWasNetworkError = true;
      continue;
    }
    lastWasNetworkError = false;
    const raw = result.body;
    // bizMsg=真实业务错误：json 解析成功且 state===false 时取 message/error 非空值（首个非空优先，
    // 最相关=端点 1 的 pick_code/文件业务错误）
    const bizMsg = raw && typeof raw === 'object' && raw.state === false
      ? String(raw.message || raw.error || '').trim()
      : '';
    if (bizMsg && !firstBizMsg) firstBizMsg = bizMsg;
    const ok = result.classification.ok && result.ok;
    const streamUrl = ok ? extractUrl(raw) : undefined;
    if (streamUrl) {
      const streamType = inferDrive115StreamType({
        url: streamUrl,
        raw,
        endpointKind: endpoint.kind,
        endpoint: endpoint.url,
      });
      const debugSafeUrl = maskDrive115StreamUrlForLog(streamUrl);
      return { success: true, streamUrl, streamType, raw, endpoint: endpoint.url, debugSafeUrl };
    }
    logDrive115Proxy(`取流结果：${endpoint.url.split('?')[0]}，status=${result.status}，bizMsg=${bizMsg ? bizMsg.slice(0, 200) : '-'}`);
    lastResponse = {
      raw,
      endpoint: endpoint.url,
      message: firstBizMsg ? '' : (raw?.message || raw?.error || '响应中无播放地址'),
    };
  }

  if (firstBizMsg) {
    return lastResponse && !lastWasNetworkError
      ? { success: false, message: firstBizMsg, raw: lastResponse.raw, endpoint: lastResponse.endpoint }
      : { success: false, message: firstBizMsg };
  }
  if (lastWasNetworkError) {
    return { success: false, message: '后台取流请求失败' };
  }
  if (lastResponse) {
    return {
      success: false,
      message: lastResponse.message || '响应中无播放地址',
      raw: lastResponse.raw,
      endpoint: lastResponse.endpoint,
    };
  }
  return { success: false, message: '后台取流请求失败' };
}

async function handleDeleteTask(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const hash = String(message?.payload?.info_hash || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  if (!accessToken || !hash) {
    return { success: false, message: '缺少 accessToken 或 info_hash' };
  }
  const fd = new FormData();
  fd.set('info_hash', hash);
  fd.set('del_source_file', String(message?.payload?.del_source_file || 0));
  const result = await proxyGatedFetch({
    url: `${base}/open/offline/del_task`,
    init: {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      body: fd,
    },
    bucket: 'download-playback',
    client: 'backgroundProxy.del_task_v2',
  });
  if (result.blocked) {
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    return { success: false, message: friendlyRequestError(result.networkError, '后台删除任务请求失败') };
  }
  const raw = result.body;
  return { success: result.classification.ok, message: raw?.message || raw?.error, raw };
}

async function handleClearTasks(message: any): Promise<any> {
  const accessToken = String(message?.payload?.accessToken || '').trim();
  const base = String(message?.payload?.baseUrl || 'https://proapi.115.com').replace(/\/$/, '');
  const flag = message?.payload?.flag ?? 1;
  if (!accessToken) {
    return { success: false, message: '缺少 accessToken' };
  }
  const fd = new FormData();
  fd.set('flag', String(flag));
  const result = await proxyGatedFetch({
    url: `${base}/open/offline/clear_task`,
    init: {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      body: fd,
    },
    bucket: 'download-playback',
    client: 'backgroundProxy.clear_task_v2',
  });
  if (result.blocked) {
    return gateBlockedResponse(result.block, result.raw !== undefined ? { raw: result.raw } : {});
  }
  if ('networkError' in result) {
    return { success: false, message: friendlyRequestError(result.networkError, '后台清空任务请求失败') };
  }
  const raw = result.body;
  return { success: result.classification.ok, message: raw?.message || raw?.error, raw };
}

export function installDrive115V2Proxy(): void {
  try {
    // 避免重复注册
    // @ts-ignore
    const __drive115_v2_proxy_flag = (globalThis as any).__drive115_v2_proxy_flag;
    if (!__drive115_v2_proxy_flag && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      // @ts-ignore
      (globalThis as any).__drive115_v2_proxy_flag = true;
      chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse): boolean | void => {
        if (!message || typeof message !== 'object') return false;
        let handler: ((msg: any) => Promise<any>) | null = null;
        switch (message.type) {
          case 'drive115.add_task_urls_v2':
            handler = handleAddTaskUrls;
            break;
          case 'drive115.refresh_token_v2':
            handler = handleRefreshToken;
            break;
          case 'drive115.auth_device_code_v2':
            handler = handleAuthDeviceCode;
            break;
          case 'drive115.poll_auth_status_v2':
            handler = handlePollAuthStatus;
            break;
          case 'drive115.exchange_device_code_v2':
            handler = handleExchangeDeviceCode;
            break;
          case 'drive115.list_files_v2':
            handler = handleListFiles;
            break;
          case 'drive115.get_quota_info_v2':
            handler = handleGetQuotaInfo;
            break;
          case 'drive115.delete_files_v2':
            handler = handleDeleteFiles;
            break;
          case 'drive115.video_play_v2':
            handler = handleVideoPlay;
            break;
          case 'drive115.del_task_v2':
            handler = handleDeleteTask;
            break;
          case 'drive115.clear_task_v2':
            handler = handleClearTasks;
            break;
          default:
            // 未匹配任何 115 v2 消息类型
            return false;
        }
        void handler(message).then(
          (response) => sendResponse(response),
          (error) => sendResponse({ success: false, message: friendlyRequestError(error, '后台请求失败') }),
        );
        return true; // 异步响应
      });
    }
  } catch (e) {
    // 静默
  }
}
