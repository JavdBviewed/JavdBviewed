/**
 * @file messageSources.ts
 * @description 拉取两个来源的消息：官方 Server 与用户自建 Cloud；两者互不阻塞
 * @module features/messageCenter
 */
import { buildServerApiUrl } from '../../../platform/network';
import {
  createExtensionCloudClient,
  loadCloudSession,
  loadCloudSettings,
  type CloudConnectionSettings,
} from '../../cloudSync';
import { parseMessagesResponse } from '../domain/parseMessagesResponse';
import type { SourceCursorMap, SourceFetchOutcome, SourceMessagesPayload } from '../domain/types';

const MESSAGES_PATH = '/v1/messages';
/** Cloud 提供的官方消息转发端点：鉴权与我的云相同，返回结构与官方 Server 同构 */
const OFFICIAL_RELAY_PATH = '/v1/official-messages';
/** 单次请求超时：超时按来源失败处理，不拖住面板 */
export const MESSAGE_REQUEST_TIMEOUT_MS = 8000;

/**
 * 取当前扩展版本号（manifest.version），供 Server 按目标版本过滤消息。
 * 非扩展运行时（如单测环境未提供 manifest）返回空串，此时请求不带 version 参数。
 */
function resolveExtensionVersion(): string {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.getManifest) return '';
    return chrome.runtime.getManifest()?.version || '';
  } catch {
    return '';
  }
}

/**
 * 直连官方 Server：复用现有 server endpoint 解析（`buildServerApiUrl`，与 /v1/config 同一条基址/容灾链）。
 * 每次按 since=0 拉全量：服务端返回的就是权威快照，本地缓存直接替换，
 * 撤回与硬删除都能在下次刷新时立刻反映出来。
 */
async function fetchOfficialFromServer(version: string, since: number): Promise<SourceMessagesPayload> {
  const query: Record<string, string | number> = { since };
  if (version) query.version = version;
  const url = await buildServerApiUrl(MESSAGES_PATH, query);
  const raw = await requestJson(url, { timeoutMs: MESSAGE_REQUEST_TIMEOUT_MS });
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('官方消息格式不对');
  return payload;
}

/**
 * 官方消息的云转发：直连失败后走用户自己的 Cloud，Bearer 用 cloud session token。
 * 没配置 Cloud 地址或没登录时返回 null（调用方按直连失败处理）；请求/解析失败直接抛错。
 * 拿到的消息仍归属官方来源，不并入「我的云」。
 */
async function fetchOfficialViaCloud(version: string, since: number): Promise<SourceMessagesPayload | null> {
  const settings = await loadCloudSettings();
  const session = await loadCloudSession();

  const baseUrl = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return null;
  if (!session || !session.accessToken) return null;

  const raw = await requestCloudJson(settings, OFFICIAL_RELAY_PATH, version, since);
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('官方消息格式不对');
  return payload;
}

/**
 * 官方来源：先直连官方 Server；直连异常/超时/非 2xx 时，若已配置并登录 Cloud，
 * 改走自己 Cloud 的 `/v1/official-messages` 转发。两条都失败才按官方来源失败处理。
 */
export async function fetchOfficialMessages(since = 0): Promise<SourceMessagesPayload> {
  const version = resolveExtensionVersion();
  try {
    return await fetchOfficialFromServer(version, since);
  } catch (directError) {
    try {
      const relayed = await fetchOfficialViaCloud(version, since);
      if (relayed) return relayed;
    } catch {
      // 转发也失败时沿用直连的错误口径
    }
    throw directError;
  }
}

/**
 * 我的云来源：走用户自建 Cloud 的同一个 `/v1/messages`，用现有 cloud session token 鉴权。
 * 没配置地址 / 没登录 / 连不上都按来源失败处理。
 */
export async function fetchCloudMessages(since = 0): Promise<SourceMessagesPayload> {
  const settings = await loadCloudSettings();
  const session = await loadCloudSession();

  const baseUrl = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('我的云没连上');
  if (!session || !session.accessToken) throw new Error('我的云没连上');

  const raw = await requestCloudJson(settings, MESSAGES_PATH, resolveExtensionVersion(), since);
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('我的云消息格式不对');
  return payload;
}

/**
 * 走 Cloud 的带鉴权 GET：复用 `createExtensionCloudClient` 的 ApiClient，
 * 401 时由它现有的刷新机制换新 accessToken 后重试一次；仍失败才向上抛，按来源失败处理。
 * 超时用 AbortSignal 传给同一条请求链，刷新与重试共享这个超时。
 */
async function requestCloudJson(
  settings: CloudConnectionSettings,
  path: string,
  version: string,
  since: number,
): Promise<unknown> {
  const { api } = await createExtensionCloudClient(settings);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        controller.abort();
      }, MESSAGE_REQUEST_TIMEOUT_MS)
    : null;
  try {
    const query: Record<string, string | number> = { since };
    if (version) query.version = version;
    return await api.requestAuthed<unknown>(
      path,
      query,
      controller ? { signal: controller.signal } : {},
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** 拼 `<cloudBase><path>?since=0&version=<扩展版本>`；Cloud 当前忽略 version，保留给后续版本过滤复用 */
function buildCloudEndpointUrl(baseUrl: string, path: string, version: string, since = 0): string {
  const root = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${root}${path}`);
  url.searchParams.set('since', String(since));
  if (version) url.searchParams.set('version', version);
  return url.toString();
}

/** 我的云消息 URL：`<cloudBase>/v1/messages?since=0&version=<扩展版本>` */
export function buildCloudMessagesUrl(
  baseUrl: string,
  version: string = resolveExtensionVersion(),
  since = 0,
): string {
  return buildCloudEndpointUrl(baseUrl, MESSAGES_PATH, version, since);
}

/**
 * 增量拉取阈值：连续这么多次增量后强制做一次 since=0 全量对账。
 * 服务端硬删除（Server 抬 revision 但不再返回该条、Cloud 直接删行）在增量流里看不出来，
 * 只能靠定期全量把本地残留清掉；不做到"每次全量"，也不会长期不纠正。
 */
export const MESSAGE_FULL_RESYNC_EVERY = 20;
/** 距上次全量超过这个时长也做一次全量对账（跨多天不打开面板的情况） */
export const MESSAGE_FULL_RESYNC_MS = 24 * 60 * 60 * 1000;

/** 两个来源各自 try/catch：一个挂了不影响另一个 */
export async function fetchAllMessageSources(
  cursors: SourceCursorMap = {},
  options: { now?: number } = {},
): Promise<Record<'official' | 'cloud', SourceFetchOutcome>> {
  const now = options.now ?? Date.now();
  const [official, cloud] = await Promise.all([
    runSourceFetch('official', () => fetchOfficialMessages(resolveSince(cursors.official, now))),
    runSourceFetch('cloud', () => fetchCloudMessages(resolveSince(cursors.cloud, now))),
  ]);
  return { official, cloud };
}

/**
 * 该来源这次该带什么 since：
 * - 没有游标 → 0（全量）；
 * - 客户端版本变了（服务端按 version 过滤，可见集合会变）→ 0；
 * - 距上次全量超过 24 小时、或已连续增量 20 次 → 0（对账，清掉服务端硬删除的残留）；
 * - 否则用上次的 serverRevision。
 */
export function resolveSince(cursor: SourceCursorMap[keyof SourceCursorMap], now: number): number {
  if (!cursor) return 0;
  const version = resolveExtensionVersion();
  if (cursor.version !== version) return 0;
  if (now - cursor.lastFullAt >= MESSAGE_FULL_RESYNC_MS) return 0;
  if (cursor.incrementalCount >= MESSAGE_FULL_RESYNC_EVERY) return 0;
  return cursor.revision;
}

async function runSourceFetch(
  source: 'official' | 'cloud',
  fetcher: () => Promise<SourceMessagesPayload>,
): Promise<SourceFetchOutcome> {
  try {
    const payload = await fetcher();
    return { source, status: 'ok', payload };
  } catch (error) {
    return {
      source,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

interface RequestJsonOptions {
  timeoutMs: number;
  token?: string;
}

async function requestJson(url: string, options: RequestJsonOptions): Promise<unknown> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        controller.abort();
      }, options.timeoutMs)
    : null;

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;

    const response = await fetch(url, {
      method: 'GET',
      headers,
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
