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
 * 官方来源：复用现有 server endpoint 解析（`buildServerApiUrl`，与 /v1/config 同一条基址/容灾链）。
 * 每次按 since=0 拉全量：服务端返回的就是权威快照，本地缓存直接替换，
 * 撤回与硬删除都能在下次刷新时立刻反映出来。
 */
export async function fetchOfficialMessages(): Promise<SourceMessagesPayload> {
  const version = resolveExtensionVersion();
  const query: Record<string, string | number> = { since: 0 };
  if (version) query.version = version;
  const url = await buildServerApiUrl(MESSAGES_PATH, query);
  const raw = await requestJson(url, { timeoutMs: MESSAGE_REQUEST_TIMEOUT_MS });
  const payload = parseMessagesResponse(raw);
  if (!payload) throw new Error('官方消息格式不对');
  return payload;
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

/** 拼 `<cloudBase>/v1/messages?since=0&version=<扩展版本>`；Cloud 当前忽略 version，保留给后续版本过滤复用 */
export function buildCloudMessagesUrl(baseUrl: string, version: string = resolveExtensionVersion()): string {
  const root = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${root}${MESSAGES_PATH}`);
  url.searchParams.set('since', '0');
  if (version) url.searchParams.set('version', version);
  return url.toString();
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
