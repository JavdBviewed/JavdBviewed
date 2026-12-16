/**
 * @file messageSources.ts
 * @description 拉取两个来源的消息：官方 Server 与用户自建 Cloud；两者互不阻塞
 * @module features/messageCenter
 */
import { buildServerApiUrl } from '../../../platform/network';
import { loadCloudSession, loadCloudSettings } from '../../cloudSync';
import { parseMessagesResponse } from '../domain/parseMessagesResponse';
import type { SourceFetchOutcome, SourceMessagesPayload } from '../domain/types';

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
async function fetchOfficialFromServer(version: string): Promise<SourceMessagesPayload> {
  const query: Record<string, string | number> = { since: 0 };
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
async function fetchOfficialViaCloud(version: string): Promise<SourceMessagesPayload | null> {
  const settings = await loadCloudSettings();
  const session = await loadCloudSession();

  const baseUrl = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return null;
  if (!session || !session.accessToken) return null;

  const url = buildCloudEndpointUrl(baseUrl, OFFICIAL_RELAY_PATH, version);
  const raw = await requestJson(url, {
    timeoutMs: MESSAGE_REQUEST_TIMEOUT_MS,
    token: session.accessToken,
  });
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('官方消息格式不对');
  return payload;
}

/**
 * 官方来源：先直连官方 Server；直连异常/超时/非 2xx 时，若已配置并登录 Cloud，
 * 改走自己 Cloud 的 `/v1/official-messages` 转发。两条都失败才按官方来源失败处理。
 */
export async function fetchOfficialMessages(): Promise<SourceMessagesPayload> {
  const version = resolveExtensionVersion();
  try {
    return await fetchOfficialFromServer(version);
  } catch (directError) {
    try {
      const relayed = await fetchOfficialViaCloud(version);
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
export async function fetchCloudMessages(): Promise<SourceMessagesPayload> {
  const settings = await loadCloudSettings();
  const session = await loadCloudSession();

  const baseUrl = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('我的云没连上');
  if (!session || !session.accessToken) throw new Error('我的云没连上');

  const url = buildCloudMessagesUrl(baseUrl);
  const raw = await requestJson(url, {
    timeoutMs: MESSAGE_REQUEST_TIMEOUT_MS,
    token: session.accessToken,
  });
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('我的云消息格式不对');
  return payload;
}

/** 拼 `<cloudBase><path>?since=0&version=<扩展版本>`；Cloud 当前忽略 version，保留给后续版本过滤复用 */
function buildCloudEndpointUrl(baseUrl: string, path: string, version: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${root}${path}`);
  url.searchParams.set('since', '0');
  if (version) url.searchParams.set('version', version);
  return url.toString();
}

/** 我的云消息 URL：`<cloudBase>/v1/messages?since=0&version=<扩展版本>` */
export function buildCloudMessagesUrl(baseUrl: string, version: string = resolveExtensionVersion()): string {
  return buildCloudEndpointUrl(baseUrl, MESSAGES_PATH, version);
}

/** 两个来源各自 try/catch：一个挂了不影响另一个 */
export async function fetchAllMessageSources(): Promise<Record<'official' | 'cloud', SourceFetchOutcome>> {
  const [official, cloud] = await Promise.all([
    runSourceFetch('official', fetchOfficialMessages),
    runSourceFetch('cloud', fetchCloudMessages),
  ]);
  return { official, cloud };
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
