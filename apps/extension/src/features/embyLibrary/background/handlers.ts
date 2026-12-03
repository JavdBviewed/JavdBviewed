import { catalogFromLibrary, buildMediaCatalog, mergeMediaCatalog, type MediaCatalog } from '../domain/mediaCatalog';
import { preserveMediaScan } from '../../media/mediaScanPersistence';
import { revokeWatchEvidence } from '../../media/mediaWatchEvidence';
/**
 * @file handlers.ts
 * @description handlers
 * @module features/embyLibrary
 */
import { queueLocalIndexReport, reconcileLocalIndexSources } from '../../cloudSync/indexReportOutbox';
import { localEmbyReportEntries } from './indexReportEntries';
import { STORAGE_KEYS } from '../../../utils/config';
import { getSettings, getValue, saveSettings, setValue } from '../../../utils/storage';
import { authenticateEmbyUser, buildEmbyAuthHeaders, hasEmbyUserSession } from '../domain/embyUserAuth';
import {
  buildLibraryIndex,
  buildLibraryIndexWithDiagnostics,
  extractCodeFromMediaItem,
  generateVideoCodeSearchTerms,
  mergeLibraryIndexes,
  normalizeVideoCode,
} from '../domain/libraryIndex';
import {
  displayServerUrl,
  entryCopyId,
  serverUrlKey,
} from '../domain/serverIdentity';
import {
  getEntryServerIndexKey,
  getServerIndexKey,
  isLibraryFeatureEnabled,
  libraryScopeFingerprint,
  reconcileLibraryEntries,
  resolveEnabledMediaServers,
} from '../domain/indexReconcile';
import { resolveEmbyStreamUrl } from '../domain/embyPlayback';
import { reportEmbyPlaybackProgress } from '../domain/embyPlaystate';
import { fetchEmbyItemDetail } from '../domain/embyItemDetail';
import { EMBY_LIBRARY_REQUEST_TIMEOUT_MS, fetchWithTimeout } from '../domain/fetchWithTimeout';
import { embyLog, mediaLog, playerLog } from '../mediaLibraryLogger';
import { reportWatchProgressWithRecordSourceSync } from '../../media/videoRecordSource';
import type { MediaWatchEvidence } from '../../media/mediaWatchEvidence';
import { enqueueCompletedPlayback, processPersistedEmbySyncCleanup } from '../../mediaCleanup/mediaCleanupStorage';
import type {
  EmbyLibraryFolderOption,
  EmbyLibraryIndex,
  EmbyLibraryIndexEntry,
  EmbyLibraryServerResult,
  EmbyLibraryState,
  EmbyMediaItem,
  EmbyMediaServer,
} from '../types';

type SendResponse = (response: any) => void;

export interface EmbyLibraryHandlerDeps {
  getSettings: () => Promise<any>;
  saveSettings: (settings: any) => Promise<void>;
  getState: () => Promise<EmbyLibraryState>;
  saveState: (state: EmbyLibraryState) => Promise<void>;
  queueIndexReport?: typeof queueLocalIndexReport;
  preserveScan?: typeof preserveMediaScan;
  reconcileIndexSources?: typeof reconcileLocalIndexSources;
  fetchImpl: typeof fetch;
  now: () => number;
  processCleanupSync?: (input: {
    previous: EmbyLibraryState;
    next: EmbyLibraryState;
    successfulServerKeys: ReadonlySet<string>;
    removedServerKeys?: ReadonlySet<string>;
    now: number;
  }) => Promise<{ enqueuedCount: number; baselineCount: number }>;
}

const DEFAULT_STATE: EmbyLibraryState = { entries: {}, updatedAt: 0 };
/** 大库 / 穿透代理时 15s 偏紧；同步失败常见于超时被当成泛化「连接失败」（口径单一事实源在 domain/fetchWithTimeout） */
const DEFAULT_LIBRARY_REQUEST_TIMEOUT_MS = EMBY_LIBRARY_REQUEST_TIMEOUT_MS;
const TICKS_PER_SECOND = 10_000_000;

/** 手动资料库同步在途控制器（仅 manual 同步使用；alarm 自动同步路径不接、不受影响） */
let manualSyncAbort: AbortController | null = null;

/** 识别在途中断为「用户取消」（与 45s 连接超时区分：两者 fetch 侧同为 AbortError） */
export class EmbyLibrarySyncCanceledError extends Error {
  constructor() {
    super('同步已取消');
    this.name = 'EmbyLibrarySyncCanceledError';
  }
}

/**
 * 合成多个中止信号（单请求 45s 超时 + 外部取消信号；无外部信号时即原超时行为）。
 * 优先 AbortSignal.any；不可用（旧运行时）时以 AbortController 监听回退合成；
 * 空输入 → undefined，单信号 → 原样返回。
 */
export function composeAbortSignals(
  signals: Array<AbortSignal | undefined>,
): AbortSignal | undefined {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return AbortSignal.any(active);
  }
  const fallback = new AbortController();
  for (const signal of active) {
    if (signal.aborted) {
      fallback.abort();
      break;
    }
    signal.addEventListener('abort', () => fallback.abort(), { once: true });
  }
  return fallback.signal;
}

function defaultDeps(): EmbyLibraryHandlerDeps {
  return {
    getSettings,
    saveSettings,
    getState: () => getValue<EmbyLibraryState>(STORAGE_KEYS.EMBY_LIBRARY_STATE, DEFAULT_STATE),
    saveState: (state) => setValue(STORAGE_KEYS.EMBY_LIBRARY_STATE, state),
    fetchImpl: fetch,
    now: () => Date.now(),
    processCleanupSync: processPersistedEmbySyncCleanup,
    queueIndexReport: queueLocalIndexReport,
    preserveScan: preserveMediaScan,
    reconcileIndexSources: reconcileLocalIndexSources,
  };
}

export function getEnabledServers(settings: any): EmbyMediaServer[] {
  // 主体已迁至 domain/indexReconcile（设置保存对账 / 清理面板孤儿判定共用同一白名单事实源）。
  return resolveEnabledMediaServers(settings);
}

function filterServersForSync(servers: EmbyMediaServer[], message: any): EmbyMediaServer[] {
  const serverIds = new Set<string>();
  const singleId = String(message?.serverId || '').trim();
  if (singleId) serverIds.add(singleId);
  if (Array.isArray(message?.serverIds)) {
    message.serverIds.forEach((id: unknown) => {
      const value = String(id || '').trim();
      if (value) serverIds.add(value);
    });
  }
  if (serverIds.size === 0) return servers;
  return servers.filter((server) => serverIds.has(server.id));
}

function sanitizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || '连接失败');
  return message
    .replace(/api_key=[^&\s]+/gi, 'api_key=***')
    .replace(/api[-_\s]?key[:=]\s*[^&\s]+/gi, 'API Key=***');
}

// 索引键函数与 isLibraryFeatureEnabled 已迁至 domain/indexReconcile
// （设置保存对账 / 清理面板孤儿判定共用），此处 re-export 保持既有导入面。
export { getEntryServerIndexKey, getServerIndexKey };

/** Complete sources replace their snapshot; partial sources only replace recognized item identities. */
function removeReplacedEntries(
  state: EmbyLibraryState,
  servers: EmbyMediaServer[],
  indices: EmbyLibraryIndex[],
  completeServerIds: ReadonlySet<string>,
): EmbyLibraryState['entries'] {
  const completeKeys = new Set(servers.filter(server => completeServerIds.has(server.id)).map(getServerIndexKey));
  const replacedItems = new Map<string, Set<string>>();
  for (const index of indices) {
    for (const entry of Object.values(index.entries).flat()) {
      const key = getEntryServerIndexKey(entry);
      if (!replacedItems.has(key)) replacedItems.set(key, new Set());
      replacedItems.get(key)!.add(entry.itemId);
    }
  }
  const next: EmbyLibraryState['entries'] = {};
  for (const [code, entries] of Object.entries(state.entries || {})) {
    const kept = entries.filter(entry => {
      const key = getEntryServerIndexKey(entry);
      return !completeKeys.has(key) && !replacedItems.get(key)?.has(entry.itemId);
    });
    if (kept.length) next[code] = kept;
  }
  return next;
}

function ticksToSeconds(ticks: unknown): number | undefined {
  const value = Number(ticks);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value / TICKS_PER_SECOND);
}

async function saveExternalWatchEvidenceForEntry(input: {
  code: string;
  entry: EmbyLibraryIndexEntry;
  positionSec?: number;
  durationSec?: number;
  percent: number;
  forceWatched?: boolean;
}): Promise<MediaWatchEvidence | undefined> {
  try {
    const evidence = await reportWatchProgressWithRecordSourceSync({
      code: input.code,
      source: input.entry.serverType,
      sourceItemId: input.entry.itemId,
      // 副本身份键走 domain 的统一构造器（与 watchHistory / mediaCleanupSync 同一个键），
      // 地址带大写时不再把同一副本拆成两个桶。
      copyId: entryCopyId(input.entry),
      positionSec: input.positionSec,
      durationSec: input.durationSec,
      percent: input.percent,
      forceWatched: input.forceWatched === true,
      fileName: input.entry.itemName,
    });
    return evidence;
  } catch (error) {
    playerLog.warn('本地观看证据写入失败', {
      itemId: input.entry.itemId,
      code: input.code,
      error: sanitizeError(error),
    });
    return undefined;
  }
}

/** 全量同步分页大小（单次请求条目数）：请求次数与单包体量的折中 */
const EMBY_ITEMS_PAGE_SIZE = 500;
/** 全量同步分页页数上限（500×400=20 万条，远超正常媒体库）：防服务端异常时死循环 */
const EMBY_ITEMS_MAX_PAGES = 400;

interface EmbyItemsPage {
  Items: EmbyMediaItem[];
  TotalRecordCount?: number;
}

async function fetchAllMediaItems(
  server: EmbyMediaServer,
  fetchImpl: typeof fetch,
  searchTerm?: string,
  parentId?: string,
  signal?: AbortSignal,
  onIncomplete?: () => void,
): Promise<EmbyMediaItem[]> {
  // 搜索场景：结果量天然有界，保持单请求（行为与原来一致）
  if (searchTerm) {
    const page = await fetchMediaItemsPage(server, fetchImpl, { searchTerm, parentId }, signal);
    return page.Items;
  }
  // 全量同步场景：分页拉取。单包从整库缩到一页，45s 超时窗口按页拆分，
  // 也降低 SW 内单包 JSON 的峰值内存；任一页失败抛错，保持整体 all-or-nothing
  const first = await fetchMediaItemsPage(server, fetchImpl, { parentId, startIndex: 0 }, signal);
  const items: EmbyMediaItem[] = [...first.Items];
  const total = first.TotalRecordCount;
  let pages = 1;
  let lastPageSize = first.Items.length;
  while (total === undefined ? lastPageSize >= EMBY_ITEMS_PAGE_SIZE : items.length < total) {
    if (pages >= EMBY_ITEMS_MAX_PAGES || lastPageSize === 0) { onIncomplete?.(); break; }
    if (signal?.aborted) throw new EmbyLibrarySyncCanceledError();
    const next = await fetchMediaItemsPage(server, fetchImpl, { parentId, startIndex: items.length }, signal);
    lastPageSize = next.Items.length;
    items.push(...next.Items);
    pages += 1;
  }
  if (total !== undefined && deduplicateMediaItemsById(items).length < total) onIncomplete?.();
  // 跨页期间库若有增删可能出现错位/重复，按 Id 去重保持与单包一致的语义
  return deduplicateMediaItemsById(items);
}

/**
 * 拉取单页 Movie 列表（单请求独立 45s 超时，失败抛错，由调用方决定整体成败）
 */
async function fetchMediaItemsPage(
  server: EmbyMediaServer,
  fetchImpl: typeof fetch,
  opts: { searchTerm?: string; parentId?: string; startIndex?: number },
  signal?: AbortSignal,
): Promise<EmbyItemsPage> {
  // 凭据守卫：无 accessToken 也无 API Key 时直接失败，不发无鉴权请求
  // （旧行为=请求裸奔 → 401 → 误报「API Key 错误」；仅账号+密码未登录的服务
  //  器同样在此被拦截并给出可操作的配置指引）
  if (!server.accessToken && !server.apiKey) {
    throw new Error('媒体服务器未配置凭据：请在 Emby 设置中填写 API Key，或填写用户名+密码后登录');
  }
  const params = new URLSearchParams({
    Recursive: 'true',
    IncludeItemTypes: 'Movie',
    // 仅请求官方稳定 Fields；ParentThumb* 若服务端有会自带，不强制写入 Fields 以免部分版本 4xx
    // PrimaryImageAspectRatio 仅详情页单条目请求（embyItemDetail）使用，列表同步不读，瘦身掉
    Fields: server.type === 'jellyfin' ? 'Path' : 'Path,ImageTags,PrimaryImageTag,BackdropImageTags,UserData,RunTimeTicks',
  });
  if (opts.searchTerm) {
    params.set('SearchTerm', opts.searchTerm);
  }
  if (opts.parentId) {
    params.set('ParentId', opts.parentId);
  }
  if (typeof opts.startIndex === 'number') {
    params.set('Limit', String(EMBY_ITEMS_PAGE_SIZE));
    params.set('StartIndex', String(opts.startIndex));
  }
  // 无用户令牌时退回 api_key
  if (!server.accessToken && server.apiKey) {
    params.set('api_key', server.apiKey);
  }

  if (server.type === 'jellyfin' && server.userId) {
    params.set('UserId', server.userId);
  }
  const itemPath = server.userId && server.type !== 'jellyfin'
    ? `/Users/${encodeURIComponent(server.userId)}/Items`
    : '/Items';
  const url = `${displayServerUrl(server.url)}${itemPath}?${params.toString()}`;
  const headers = buildEmbyAuthHeaders(server);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), DEFAULT_LIBRARY_REQUEST_TIMEOUT_MS)
    : null;
  // 单请求 45s 超时与外部取消信号合成（手动同步取消；无外部信号时与原行为一致）
  const composed = composeAbortSignals(controller ? [controller.signal, signal] : [signal]);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers,
      ...(composed ? { signal: composed } : {}),
    });
  } catch (error: any) {
    // 用户取消优先于超时措辞：45s 超时与取消在 fetch 侧同为 AbortError，需先判外部信号
    if (signal?.aborted) {
      throw new EmbyLibrarySyncCanceledError();
    }
    if (error?.name === 'AbortError') {
      throw new Error('连接超时');
    }
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  if (response.status === 401) {
    throw new Error(server.accessToken ? '用户令牌无效，请重新登录' : 'API Key 错误');
  }

  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new Error(`媒体服务器暂时不可用 (${response.status})，请检查 Emby/JF 或反向代理`);
  }

  if (!response.ok) {
    throw new Error(`连接失败 (${response.status})`);
  }

  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('数据解析失败');
  }

  if (!Array.isArray(data?.Items) || data.Items.some((item: EmbyMediaItem) => !item || !item.Id)) {
    throw new Error('媒体索引响应不完整');
  }
  const total = data.TotalRecordCount === undefined ? undefined : Number(data.TotalRecordCount);
  if (total !== undefined && (!Number.isSafeInteger(total) || total < 0 || (total === 0 && data.Items.length > 0))) {
    throw new Error('媒体索引总数无效');
  }
  return { Items: data.Items, TotalRecordCount: total };
}

async function resolveConfiguredWatchUserId(
  server: EmbyMediaServer,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  const configuredUserId = String(server.userId || '').trim();
  if (configuredUserId) return configuredUserId;

  const username = String(server.username || '').trim();
  const apiKey = String(server.apiKey || '').trim();
  if (!username || !apiKey) return undefined;

  const url = `${displayServerUrl(server.url)}/Users?api_key=${encodeURIComponent(apiKey)}`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), DEFAULT_LIBRARY_REQUEST_TIMEOUT_MS)
    : null;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: buildEmbyAuthHeaders(server),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (error: any) {
    if (error?.name === 'AbortError') throw new Error('读取媒体用户超时');
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  if (response.status === 401) throw new Error('API Key 无权读取媒体用户');
  if (!response.ok) throw new Error(`读取媒体用户失败 (${response.status})`);

  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('媒体用户数据解析失败');
  }
  const users = Array.isArray(data) ? data : Array.isArray(data?.Items) ? data.Items : [];
  const normalizedUsername = username.toLocaleLowerCase();
  const matched = users.find((user: any) => (
    String(user?.Name || '').trim().toLocaleLowerCase() === normalizedUsername
    && user?.Policy?.IsDisabled !== true
  ));
  const resolvedUserId = String(matched?.Id || '').trim();
  if (!resolvedUserId) {
    throw new Error(`未找到观看数据用户「${username}」，请在资料库来源中重新登录`);
  }
  return resolvedUserId;
}

async function persistResolvedWatchUserId(
  server: EmbyMediaServer,
  resolvedUserId: string,
  deps: Pick<EmbyLibraryHandlerDeps, 'getSettings' | 'saveSettings'>,
): Promise<void> {
  const latest = await deps.getSettings();
  const mediaServers = latest?.emby?.mediaServers;
  if (!Array.isArray(mediaServers)) return;

  let changed = false;
  const nextServers = mediaServers.map((candidate: any) => {
    const sameId = String(candidate?.id || '') === server.id;
    const sameUrl = displayServerUrl(String(candidate?.url || '')) === displayServerUrl(server.url);
    const matchesLegacySource = !candidate?.id && sameUrl;
    if (!sameId && !matchesLegacySource) return candidate;
    if (String(candidate?.userId || '').trim() === resolvedUserId) return candidate;
    changed = true;
    return { ...candidate, userId: resolvedUserId };
  });
  if (!changed) return;

  await deps.saveSettings({
    ...latest,
    emby: {
      ...latest.emby,
      mediaServers: nextServers,
    },
  });
}

async function resolveServerUserScope(
  server: EmbyMediaServer,
  deps: Pick<EmbyLibraryHandlerDeps, 'fetchImpl' | 'getSettings' | 'saveSettings'>,
): Promise<EmbyMediaServer> {
  const resolvedUserId = await resolveConfiguredWatchUserId(server, deps.fetchImpl);
  if (!resolvedUserId || resolvedUserId === server.userId) return server;

  await persistResolvedWatchUserId(server, resolvedUserId, deps);
  return { ...server, userId: resolvedUserId };
}

/**
 * 拉取服务器顶层媒体库/媒体文件夹列表（供设置页多选）
 * Emby: /Library/MediaFolders  Jellyfin: 同路径或 /Library/VirtualFolders
 */
export async function fetchServerLibraryFolders(
  server: Pick<EmbyMediaServer, 'url' | 'apiKey' | 'accessToken' | 'type' | 'userId'>,
  fetchImpl: typeof fetch = fetch,
): Promise<EmbyLibraryFolderOption[]> {
  const base = displayServerUrl(server.url);
  const apiKey = String(server.apiKey || '').trim();
  const useToken = Boolean(server.accessToken);
  if (!/^https?:\/\//i.test(base) || (!apiKey && !useToken)) {
    throw new Error('请填写服务器地址，并配置 API Key 或先登录用户');
  }
  const query = useToken ? '' : `?api_key=${encodeURIComponent(apiKey)}`;
  const endpoints = useToken && server.userId
    ? [`${base}/Users/${encodeURIComponent(server.userId)}/Views`]
    : useToken && server.type === 'jellyfin'
      ? [`${base}/Library/VirtualFolders`, `${base}/Library/MediaFolders`]
      : [`${base}/Library/MediaFolders${query}`, `${base}/Library/VirtualFolders${query}`];
  let failure = '无法连接媒体服务器，请检查地址和网络后重试';
  for (const url of endpoints) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_LIBRARY_REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        ...(useToken ? { headers: buildEmbyAuthHeaders(server) } : {}),
        signal: controller.signal,
      });
      if (!response.ok) {
        failure = `读取媒体库失败（HTTP ${response.status}），请检查凭据和媒体库访问权限`;
        continue;
      }
      const data = await response.json();
      const rawItems = Array.isArray(data) ? data : data?.Items;
      if (!Array.isArray(rawItems)) {
        failure = '服务器返回的媒体库列表格式不正确，请检查地址后重试';
        continue;
      }
      const options = new Map<string, EmbyLibraryFolderOption>();
      for (const item of rawItems) {
        const id = String(item?.ItemId || item?.Guid || item?.Id || '').trim();
        const name = String(item?.Name || item?.LibraryOptions?.Name || id).trim();
        if (!id || !name) continue;
        options.set(id, {
          id, name,
          collectionType: item?.CollectionType || item?.LibraryOptions?.CollectionType
            ? String(item.CollectionType || item.LibraryOptions.CollectionType) : undefined,
        });
      }
      if (rawItems.length > 0 && options.size === 0) {
        failure = '服务器返回的媒体库缺少有效标识，请重试';
        continue;
      }
      return [...options.values()];
    } catch {
      // 不传播可能携带地址或凭据的 fetch 原始异常。
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(failure);
}

/**
 * 按服务器配置的媒体库多选拉取 Movie 列表；未选库时全量（兼容旧配置）
 */
async function fetchMoviesForServer(
  server: EmbyMediaServer,
  deps: Pick<EmbyLibraryHandlerDeps, 'fetchImpl' | 'getSettings' | 'saveSettings'>,
  searchTerm?: string,
  signal?: AbortSignal,
  onIncomplete?: () => void,
): Promise<EmbyMediaItem[]> {
  const scopedServer = await resolveServerUserScope(server, deps);
  if (signal?.aborted) throw new EmbyLibrarySyncCanceledError();
  const libraryIds = (server.libraryIds || []).map((id) => String(id).trim()).filter(Boolean);
  if (libraryIds.length === 0) {
    return fetchAllMediaItems(scopedServer, deps.fetchImpl, searchTerm, undefined, signal, onIncomplete);
  }

  const buckets: EmbyMediaItem[] = [];
  for (const parentId of libraryIds) {
    if (signal?.aborted) throw new EmbyLibrarySyncCanceledError();
    const items = await fetchAllMediaItems(scopedServer, deps.fetchImpl, searchTerm, parentId, signal, onIncomplete);
    buckets.push(...items);
  }
  return deduplicateMediaItemsById(buckets);
}

function deduplicateMediaItemsById(items: EmbyMediaItem[]): EmbyMediaItem[] {
  const seenIds = new Set<string>();
  const deduplicatedItems: EmbyMediaItem[] = [];

  for (const item of items) {
    const itemId = String(item.Id || '').trim();
    if (!itemId || seenIds.has(itemId)) continue;
    seenIds.add(itemId);
    deduplicatedItems.push(item);
  }

  return deduplicatedItems;
}

export async function handleEmbyLibrarySync(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  const isManual = message?.manual === true;
  // 重入防护：manual 在途期间再次 manual 直接拒绝（防 alarm 并发下 controller 被覆盖；
  // alarm 自动同步路径不读 manualSyncAbort，按既有语义执行，不受影响）
  if (isManual && manualSyncAbort !== null) {
    mediaLog.info('手动资料库同步在途，拒绝重复触发');
    sendResponse({ success: false, error: '已有同步在途' });
    return;
  }
  const manualController: AbortController | null = isManual
    ? (manualSyncAbort = new AbortController())
    : null;
  const manualSignal = manualController?.signal;
  try {
    const [settings, previousState] = await Promise.all([
      deps.getSettings(),
      deps.getState(),
    ]);

    // 来源只依赖用户配置；暂时离线不能撤销其最后一次成功索引。
    try {
      if (Array.isArray(settings?.emby?.mediaServers)) {
        const configured = settings.emby.mediaServers as Array<{ enabled?: boolean; url?: string }>;
        await deps.reconcileIndexSources?.('emby', configured.filter((server) => server && server.enabled !== false && server.url).map((server) => displayServerUrl(String(server.url))));
      }
    } catch {
      mediaLog.warn('媒体索引来源变更尚未保存，将在下次同步重试');
    }
    const servers = filterServersForSync(getEnabledServers(settings), message);
    if (servers.length === 0) {
      sendResponse({ success: true, synced: 0, failed: 0, serverResults: [] });
      return;
    }

    mediaLog.info('开始媒体库同步', {
      manual: message?.manual === true,
      servers: servers.map((s) => ({ id: s.id, type: s.type, name: s.name })),
    });
    const now = deps.now();
    const syncIntervalMinutes = Number(settings?.emby?.syncIntervalMinutes ?? 60);
    const elapsedMs = now - Number(previousState.updatedAt || 0);
    const shouldSkip = message?.manual !== true
      && syncIntervalMinutes > 0
      && previousState.updatedAt
      && elapsedMs < syncIntervalMinutes * 60 * 1000;

    if (shouldSkip) {
      sendResponse({ success: true, synced: 0, failed: 0, skipped: true });
      return;
    }

    const indexes = [];
    const scannedCatalog: MediaCatalog = {};
    const localReports: Array<Parameters<typeof queueLocalIndexReport>[0]> = [];
    const serverResults: EmbyLibraryServerResult[] = [];
    const successfulServerIds = new Set<string>();
    const completeServerIds = new Set<string>();

    for (const server of servers) {
      // 取消在服务器边界生效：未开始的服务器直接标记「已取消」，不再发起请求
      if (manualSignal?.aborted) {
        serverResults.push({
          serverId: server.id,
          serverType: server.type,
          serverName: server.name,
          success: false,
          itemCount: 0,
          indexedCount: 0,
          error: '已取消',
          checkedAt: now,
        });
        continue;
      }
      try {
        let complete = true;
        const items = await fetchMoviesForServer(server, deps, undefined, manualSignal, () => { complete = false; });
        const { index, diagnostics } = buildLibraryIndexWithDiagnostics(server, items, now);
        Object.assign(scannedCatalog, await buildMediaCatalog(server, items, now));
        indexes.push(index);
        localReports.push({ kind: 'emby', sourceId: displayServerUrl(server.url), entries: localEmbyReportEntries(index), complete });
        successfulServerIds.add(server.id);
        if (complete) completeServerIds.add(server.id);
        const indexedCount = diagnostics.indexedItemCount;
        serverResults.push({
          serverId: server.id,
          serverType: server.type,
          serverName: server.name,
          success: true,
          itemCount: items.length,
          indexedCount,
          uniqueCodeCount: diagnostics.uniqueCodeCount,
          unrecognizedCount: diagnostics.unrecognizedItemCount,
          ambiguousCount: diagnostics.ambiguousItemCount,
          complete,
          checkedAt: now,
        });
      } catch (error) {
        serverResults.push({
          serverId: server.id,
          serverType: server.type,
          serverName: server.name,
          success: false,
          itemCount: 0,
          indexedCount: 0,
          error: sanitizeError(error),
          checkedAt: now,
        });
      }
    }

    // 以当前配置为准对账：服务器被删除 / 改地址后，旧地址的 entry 必须清掉，
    // 否则媒体库页会一直渲染已失效的封面与条目（同步只按 serverId 选目标，旧 key 永不被覆盖）。
    // 仍在配置中但本次同步失败的服务器不受影响，其旧 entry 保留。
    const allEnabledServers = getEnabledServers(settings);
    // 媒体库同步/入库开关被用户明确关闭（libraryEnabled === false）时，全量手动同步
    // 意味着「不再维护本地索引」→ 最终清空 emby entries。
    // 注意：不依赖 isEmbyLibraryEnabled 的回退分支（旧数据只有 libraryStatus 且无
    // recognitionEnabled/libraryEnabled 字段时它要求 emby.enabled===true，否则会误判为关闭）。
    // 定时/实时同步（manual !== true）不清空，避免关闭功能期间把最后快照也丢掉。
    const libraryFeatureEnabled = isLibraryFeatureEnabled(settings?.emby);
    // 取消不算「关闭即清空」的全量同步：aborted 时 wipeEntries 必须为 false（关键正确性点）
    const wipeEntries = message?.manual === true
      && servers.length === allEnabledServers.length
      && !libraryFeatureEnabled
      && !manualSignal?.aborted;

    // 完整来源替换快照；不完整来源只替换本次识别出的itemId，保留尚未读取的旧条目。
    const nextEntries = removeReplacedEntries(previousState, servers, indexes, completeServerIds);
    const nextUpdatedAt = successfulServerIds.size > 0 ? now : Number(previousState.updatedAt || 0);
    const merged = mergeLibraryIndexes([{ entries: nextEntries, updatedAt: previousState.updatedAt || 0 }, ...indexes], nextUpdatedAt);
    // ② 对账：以「当前配置里的已启用服务器」为白名单，移除孤儿 entry（服务器被删除 /
    // 改地址）。必须在 merge 之后执行，才能同时清掉「旧 key 的残留」与「刚被新索引引入、
    // 但已不在当前配置的 key」。仍在配置中但本次同步失败的服务器不受影响。
    const reconciledEntries = reconcileLibraryEntries(merged.entries, allEnabledServers);
    // ③ 关闭入库开关时的全量手动同步：清掉整个索引。
    const finalEntries = wipeEntries ? {} : reconciledEntries;
    const libraryScopes = Object.fromEntries(allEnabledServers.flatMap(server => {
      const key = getServerIndexKey(server);
      const previousScope = previousState.libraryScopes?.[key];
      return previousScope === undefined ? [] : [[key, previousScope]];
    }));
    for (const server of servers) {
      if (!successfulServerIds.has(server.id)) continue;
      const key = getServerIndexKey(server);
      const scope = libraryScopeFingerprint(server.libraryIds);
      const previousScope = previousState.libraryScopes?.[key] === undefined ? '[]' : previousState.libraryScopes[key];
      // 部分扫描可能混有旧范围条目，不能给整份混合快照盖上新范围的完整基线。
      libraryScopes[key] = completeServerIds.has(server.id) || previousScope === scope ? scope : null;
    }
    const nextState: EmbyLibraryState = {
      libraryScopes,
      ...merged,
      entries: finalEntries,
      catalog: wipeEntries ? {} : mergeMediaCatalog(previousState.catalog, scannedCatalog, new Set(servers.filter(s => completeServerIds.has(s.id)).map(getServerIndexKey)), new Set(allEnabledServers.map(getServerIndexKey))),
      updatedAt: nextUpdatedAt,
      serverResults,
    };

    // removedServerKeys = 集合差（10-22 修正）：之前快照全部条目的服务器 key
    // − 当前配置启用服务器 key 集合。
    // 「服务器被移出配置 / 改地址」入集（其 entry 被对账清掉，不属于现存服务器上的
    // 外部删除，不应写入删除历史）；仍启用且同步成功的服务器上条目消失 = 真实外部删除，
    // 正常写历史；仍启用但本次失败的服务器在配置内不入集（其 entry 不被对账清掉，
    // 由 successfulServerKeys 过滤兜底）。
    const enabledServerKeys = new Set(allEnabledServers.map((server) => getServerIndexKey(server)));
    const removedServerKeys = new Set(
      Object.values(previousState.entries || {})
        .flat()
        .map((entry) => getEntryServerIndexKey(entry))
        .filter((key) => !enabledServerKeys.has(key)),
    );

    // 范围变化时条目消失只说明不再被扫描，不证明服务端文件被删除。
    // 旧无元数据快照按历史默认整库处理；新指定库首次完整扫描仅建立基线。
    for (const server of servers) {
      const key = getServerIndexKey(server);
      const previousScope = previousState.libraryScopes?.[key] === undefined ? '[]' : previousState.libraryScopes[key];
      if (previousScope !== libraryScopeFingerprint(server.libraryIds)) removedServerKeys.add(key);
    }

    // 入库开关被明确关闭（libraryEnabled === false）且本次不是「关闭即清空」的全量手动同步：
    // 既不写回持久化状态（保留最后快照），也不更新清理账本。
    const persistState = !(settings?.emby?.libraryEnabled === false && !wipeEntries);
    if (persistState) {
      await deps.preserveScan?.(previousState, nextState);
      await deps.saveState(nextState);
      if (!wipeEntries) {
        for (const report of localReports) {
          try {
            await deps.queueIndexReport?.(report);
          } catch {
            mediaLog.warn('媒体索引报告尚未保存，将在下次扫描重试');
          }
        }
      }
    }

    let cleanupSummary: { enqueuedCount: number; baselineCount: number } | undefined;
    const successfulServerKeys = new Set(
      servers
        .filter((server) => completeServerIds.has(server.id))
        .map((server) => getServerIndexKey(server)),
    );
    if (persistState && completeServerIds.size > 0 && deps.processCleanupSync) {
      try {
        // 移出配置/改地址/切换库范围造成的消失，不算「外部删除」。
        cleanupSummary = await deps.processCleanupSync({
          previous: previousState,
          next: nextState,
          successfulServerKeys,
          removedServerKeys,
          now,
        });
      } catch (error) {
        mediaLog.warn('媒体库清理账本更新失败', { error: sanitizeError(error) });
      }
    }

    const synced = serverResults.filter((result) => result.success).length;
    const failed = serverResults.filter((result) => !result.success).length;
    const firstError = serverResults.find((result) => !result.success)?.error;

    // 入库关闭 + 无成功服务器 + 非全量手动同步 → 整轮同步对持久化无影响，返回 skipped 即可。
    // 取消轮不走 skipped 短路：页面需要 canceled 响应落地「已取消」面板与部分结果。
    if (!persistState && synced === 0 && !manualSignal?.aborted) {
      mediaLog.info('媒体库同步跳过（入库关闭且无成功服务器）', { failed });
      sendResponse({ success: true, synced: 0, failed: 0, serverResults: [], skipped: true });
      return;
    }

    mediaLog.info('媒体库同步结束', {
      synced,
      failed,
      canceled: manualSignal?.aborted === true,
      firstError: firstError || null,
    });
    sendResponse({
      success: synced > 0,
      synced,
      failed,
      serverResults,
      ...(manualController ? { canceled: manualSignal?.aborted === true } : {}),
      ...(cleanupSummary ? {
        newCleanupItems: cleanupSummary.enqueuedCount,
        historicalWatchedCandidates: cleanupSummary.baselineCount,
      } : {}),
      ...(synced === 0 && firstError ? { error: firstError } : {}),
    });
  } catch (error) {
    mediaLog.error('媒体库同步异常', { error: sanitizeError(error) });
    sendResponse({
      success: false,
      error: sanitizeError(error),
      ...(manualController ? { canceled: manualSignal?.aborted === true } : {}),
    });
  } finally {
    if (manualController) manualSyncAbort = null;
  }
}

/**
 * 取消在途手动资料库同步（模块级 controller，幂等）。
 * 对齐 drive115 取消范式：无在途 → running:false（幂等不报错）；
 * 在途 → abort + running:true，最终态由在途同步自身的响应落地（canceled）。
 */
export function handleEmbyLibraryCancelSync(
  _message: unknown,
  sendResponse: SendResponse,
): boolean {
  void (async () => {
    try {
      if (!manualSyncAbort) {
        sendResponse({ success: true, running: false, message: '当前没有正在运行的手动同步' });
        return;
      }
      try {
        manualSyncAbort.abort();
      } catch {
        /* ignore */
      }
      sendResponse({ success: true, running: true, message: '正在取消同步…' });
    } catch (e: unknown) {
      sendResponse({ success: false, message: e instanceof Error ? e.message : String(e) });
    }
  })();
  return true;
}

export async function handleEmbyLibraryCheckCodes(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const rawCodes: unknown[] = Array.isArray(message?.codes) ? message.codes : [];
    const normalizedCodes: string[] = rawCodes
      .map((code: unknown) => normalizeVideoCode(String(code || '')))
      .filter((code): code is string => Boolean(code));
    const codes: string[] = Array.from(new Set<string>(normalizedCodes)).slice(0, 20);
    if (codes.length === 0) {
      sendResponse({ success: true, checked: 0, matches: {} });
      return;
    }

    const [settings, previousState] = await Promise.all([
      deps.getSettings(),
      deps.getState(),
    ]);
    const servers = getEnabledServers(settings);
    if (servers.length === 0) {
      sendResponse({ success: true, checked: 0, matches: {} });
      return;
    }

    const now = deps.now();
    const nextEntries: Record<string, EmbyLibraryIndexEntry[]> = { ...(previousState.entries || {}) };
    const matches: Record<string, EmbyLibraryIndexEntry[]> = {};

    for (const code of codes) {
      const foundForCode: EmbyLibraryIndexEntry[] = [];
      for (const server of servers) {
        try {
          const searchTerms = generateVideoCodeSearchTerms(code);
          const returnedItems: EmbyMediaItem[] = [];
          for (const searchTerm of searchTerms) {
            returnedItems.push(...await fetchMoviesForServer(server, deps, searchTerm));
          }
          const items = deduplicateMediaItemsById(returnedItems);
          const matchedItems = items.filter((item) => extractCodeFromMediaItem(item) === code);
          const index = buildLibraryIndex(server, matchedItems, now);
          const serverMatches = index.entries[code] || [];
          foundForCode.push(...serverMatches);

          const serverKey = getServerIndexKey(server);
          const existing = (nextEntries[code] || []).filter((entry) => {
            return getEntryServerIndexKey(entry) !== serverKey;
          });
          nextEntries[code] = [...existing, ...serverMatches];
          if (nextEntries[code].length === 0) delete nextEntries[code];
        } catch {
          // 实时校验失败保持旧状态，避免列表页闪烁。
        }
      }
      matches[code] = foundForCode;
    }

    const nextState: EmbyLibraryState = {
      ...previousState,
      entries: nextEntries,
      updatedAt: previousState.updatedAt || 0,
    };
    const catalog = Object.fromEntries(Object.entries(previousState.catalog || {}).filter(([, entry]) => !entry.code || !codes.includes(entry.code)));
    Object.assign(catalog, await catalogFromLibrary({ entries: Object.fromEntries(codes.map(code => [code, nextEntries[code] || []])), updatedAt: now }));
    nextState.catalog = catalog;
    await deps.preserveScan?.(previousState, nextState);
    await deps.saveState(nextState);
    sendResponse({ success: true, checked: codes.length, matches, state: nextState });
  } catch (error) {
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}

/**
 * 写回 Emby/JF 播放标记（Played）
 * 优先用户会话 PlayedItems；否则回退 ApiKey UserData
 */
export async function handleEmbyLibrarySetPlayed(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const itemId = String(message?.itemId || '').trim();
    const serverUrlRaw = String(message?.serverUrl || '').trim();
    const played = message?.played === true;
    if (!itemId || !serverUrlRaw) {
      sendResponse({ success: false, error: '缺少 itemId 或 serverUrl' });
      return;
    }

    const settings = await deps.getSettings();
    const servers = getEnabledServers(settings);
    const serverUrl = displayServerUrl(serverUrlRaw);
    // 按地址找服务器配置：故意仍用大小写敏感那把（`displayServerUrl`）。
    // 改成判定键会让「只在大小写/尾斜杠上不同」的地址重新认到那台服务器，
    // 等价于凭空多出一次真实网络动作（标记已看 / 取播放地址 / 删文件），
    // 已登记为待用户拍板项，见 serverIdentity.ts 头注与本文件同类点。
    const server = servers.find((s) => displayServerUrl(s.url) === serverUrl)
      || servers.find((s) => s.id === String(message?.serverId || ''));

    if (!server) {
      sendResponse({ success: false, error: '未找到匹配的已启用媒体服务器' });
      return;
    }

    const scopedServer = await resolveServerUserScope(server, deps);
    const base = displayServerUrl(scopedServer.url);
    let response: Response;

    if (hasEmbyUserSession(scopedServer) && scopedServer.userId && scopedServer.accessToken) {
      const path = scopedServer.type === 'jellyfin'
        ? `${base}/UserPlayedItems/${encodeURIComponent(itemId)}?userId=${encodeURIComponent(scopedServer.userId)}`
        : `${base}/Users/${encodeURIComponent(scopedServer.userId)}/PlayedItems/${encodeURIComponent(itemId)}`;
      // 超时守卫：服务器黑洞时「标记已看」不再永久「写入中…」
      response = await fetchWithTimeout(deps.fetchImpl, path, {
        method: played ? 'POST' : 'DELETE',
        headers: {
          ...buildEmbyAuthHeaders(scopedServer),
          'Content-Type': 'application/json',
        },
      });
    } else {
      if (!scopedServer.apiKey) {
        sendResponse({
          success: false,
          error: '请先填写 API Key，或登录媒体服务器用户账号后再写回',
        });
        return;
      }
      if (!scopedServer.userId) {
        sendResponse({
          success: false,
          error: '请在资料库来源中配置用户名或登录用户账号后再写回观看状态',
        });
        return;
      }
      const userDataUrl = scopedServer.type === 'jellyfin'
        ? `${base}/UserItems/${encodeURIComponent(itemId)}/UserData?userId=${encodeURIComponent(scopedServer.userId)}&api_key=${encodeURIComponent(scopedServer.apiKey)}`
        : `${base}/Users/${encodeURIComponent(scopedServer.userId)}/Items/${encodeURIComponent(itemId)}/UserData?api_key=${encodeURIComponent(scopedServer.apiKey)}`;
      response = await fetchWithTimeout(deps.fetchImpl, userDataUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          Played: played,
          PlaybackPositionTicks: played ? 0 : undefined,
        }),
      });
    }

    if (response.status === 401 || response.status === 403) {
      sendResponse({
        success: false,
        error: hasEmbyUserSession(scopedServer)
          ? '用户令牌无效或权限不足，请重新登录媒体服务器账号'
          : '服务器拒绝写回：请在设置中登录 Emby/Jellyfin 用户账号（仅 ApiKey 通常不能写 UserData）',
      });
      return;
    }
    if (!response.ok) {
      sendResponse({ success: false, error: `写回失败 (${response.status})` });
      return;
    }

    // 同步更新本地索引摘要
    const state = await deps.getState();
    const now = deps.now();
    let updated = false;
    const nextEntries: Record<string, EmbyLibraryIndexEntry[]> = {};
    const evidenceWrites: Array<{
      code: string;
      entry: EmbyLibraryIndexEntry;
      evidence: Promise<MediaWatchEvidence | undefined>;
    }> = [];
    const revocations: Promise<void>[] = [];
    const updateEntry = (code: string, entry: EmbyLibraryIndexEntry): EmbyLibraryIndexEntry => {
        // 地址比较用大小写不敏感的键：用户在设置里改过大小写后，这次写回仍要能认出自己那条条目，
        // 否则 updated 一直为 false，索引摘要与撤销都不会更新。
        const sameItem = entry.itemId === itemId
          && entry.serverType === server.type
          && serverUrlKey(entry.serverUrl) === serverUrlKey(serverUrl);
        if (!sameItem) return entry;
        updated = true;
        if (!played) revocations.push(revokeWatchEvidence(code, entryCopyId(entry), entry.serverType, entry.itemId, now));
        if (played) {
          const durationSec = ticksToSeconds(entry.userData?.runtimeTicks);
          evidenceWrites.push({
            code,
            entry,
            evidence: saveExternalWatchEvidenceForEntry({
              code,
              entry,
              positionSec: durationSec ?? 0,
              durationSec: durationSec ?? 0,
              percent: 100,
              forceWatched: true,
            }),
          });
        }
        return {
          ...entry,
          userData: {
            played,
            positionTicks: played ? 0 : (entry.userData?.positionTicks || 0),
            runtimeTicks: entry.userData?.runtimeTicks || 0,
            percent: played ? 100 : 0,
            lastPlayedAt: played ? now : (entry.userData?.lastPlayedAt || 0),
          },
          updatedAt: now,
        };
    };
    for (const [code, entries] of Object.entries(state.entries || {})) nextEntries[code] = entries.map(entry => updateEntry(code, entry));
    const catalog = Object.fromEntries(Object.entries(state.catalog || {}).map(([id, entry]) => [id, { ...updateEntry(id, entry), ...(entry.code ? { code: entry.code } : {}) }]));
    await Promise.all(revocations);
    if (updated) {
      await deps.saveState({
        ...state,
        entries: nextEntries,
        ...(state.catalog ? { catalog } : {}),
        updatedAt: state.updatedAt || now,
      });
    }
    // 证据写入成功后，证据 watched → 补清理清单入队（镜像 REPORT 路径语义：
    // 入队失败吞错，不得反向伪装写回失败；未尝试入队=不传 cleanupAdded）。
    let cleanupAttempted = false;
    let cleanupAdded = false;
    if (evidenceWrites.length > 0) {
      const evidenceResults = await Promise.all(evidenceWrites.map((write) => write.evidence));
      for (let i = 0; i < evidenceWrites.length; i += 1) {
        const evidence = evidenceResults[i];
        if (!evidence || evidence.watched !== true) continue;
        const { code, entry } = evidenceWrites[i];
        if (code.startsWith('media:')) continue;
        cleanupAttempted = true;
        try {
          const result = await enqueueCompletedPlayback({
            code,
            title: entry.itemName || code,
            source: entry.serverType,
            // 键用归一后的副本身份；下面那行 serverUrl 仍存原始大小写——它是清理面板展示与
            // 回连服务器用的地址，不该被改写。
            copyId: entryCopyId(entry),
            serverName: entry.serverName,
            serverUrl: displayServerUrl(entry.serverUrl),
            serverId: server.id,
            itemId: entry.itemId,
            fileName: entry.itemName,
            folderPath: entry.path,
            watchedAt: evidence.lastPlayedAt,
          });
          cleanupAdded = cleanupAdded || result.added;
        } catch (error) {
          playerLog.warn('标记已看后清理入队失败', { code, error: sanitizeError(error) });
        }
      }
    }

    sendResponse({
      success: true,
      played,
      itemId,
      localIndexUpdated: updated,
      usedUserSession: hasEmbyUserSession(scopedServer),
      ...(cleanupAttempted ? { cleanupAdded } : {}),
    });
  } catch (error) {
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}

/**
 * 列出某服务器上的媒体库文件夹，供设置页多选
 * message: { serverUrl, apiKey?, serverId? }
 */
export async function handleEmbyLibraryListFolders(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    // 显式草稿必须独立解析，不能从旧 id/url 找回已经更换的凭据。
    let target: Pick<EmbyMediaServer, 'url' | 'apiKey' | 'accessToken' | 'type' | 'userId'>;
    if (message?.serverDraft !== undefined) {
      const draft = message.serverDraft;
      if (!draft || (draft.type !== 'emby' && draft.type !== 'jellyfin')) {
        sendResponse({ success: false, error: '无效的媒体服务器配置', libraries: [] });
        return;
      }
      target = {
        type: draft.type,
        url: String(draft.url || '').trim(),
        apiKey: String(draft.apiKey || '').trim(),
        accessToken: String(draft.accessToken || '').trim() || undefined,
        userId: String(draft.userId || '').trim() || undefined,
      };
    } else {
      const settings = await deps.getSettings();
      const servers = getEnabledServers(settings);
      const serverUrl = displayServerUrl(String(message?.serverUrl || ''));
      const apiKeyOverride = String(message?.apiKey || '').trim();
    // 同上：按地址找服务器，大小写敏感那把，待拍板（见 handleEmbyLibrarySetPlayed）。
      const server = servers.find(s => displayServerUrl(s.url) === serverUrl)
        || servers.find(s => s.id === String(message?.serverId || ''));
      target = {
        url: server?.url || serverUrl,
        type: server?.type || 'emby',
        apiKey: apiKeyOverride || server?.apiKey || '',
        accessToken: apiKeyOverride ? undefined : server?.accessToken,
        userId: server?.userId,
      };
    }

    const libraries = await fetchServerLibraryFolders(target, deps.fetchImpl);
    sendResponse({ success: true, libraries });
  } catch (error) {
    sendResponse({ success: false, error: sanitizeError(error), libraries: [] });
  }
}

/**
 * 拉取单条影片详情（扩展内详情弹窗，Emby 信息布局数据源）
 * message: { itemId, serverUrl, serverId? }
 */
export async function handleEmbyLibraryGetItemDetail(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const itemId = String(message?.itemId || '').trim();
    const serverUrlRaw = String(message?.serverUrl || '').trim();
    if (!itemId || !serverUrlRaw) {
      sendResponse({ success: false, error: '缺少 itemId 或 serverUrl' });
      return;
    }
    const settings = await deps.getSettings();
    const servers = getEnabledServers(settings);
    const serverUrl = displayServerUrl(serverUrlRaw);
    // 同上：按地址找服务器，大小写敏感那把，待拍板（见 handleEmbyLibrarySetPlayed）。
    const server = servers.find((s) => displayServerUrl(s.url) === serverUrl)
      || servers.find((s) => s.id === String(message?.serverId || ''));
    if (!server) {
      sendResponse({ success: false, error: '未找到匹配的已启用媒体服务器' });
      return;
    }
    const scopedServer = await resolveServerUserScope(server, deps);
    embyLog.info('GET_ITEM_DETAIL', {
      itemId,
      serverUrl: scopedServer.url,
      userId: scopedServer.userId || null,
    });
    const ret = await fetchEmbyItemDetail({
      server: scopedServer,
      itemId,
      fetchImpl: deps.fetchImpl,
    });
    if (!ret.success || !ret.detail) {
      embyLog.warn('GET_ITEM_DETAIL 失败', { itemId, error: ret.error });
      sendResponse({ success: false, error: ret.error || '拉取详情失败' });
      return;
    }
    sendResponse({ success: true, detail: ret.detail });
  } catch (error) {
    embyLog.error('GET_ITEM_DETAIL 异常', { error: sanitizeError(error) });
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}

/**
 * 解析 Emby/JF 扩展内可播直链（用设置里已存的 AccessToken/ApiKey，不依赖浏览器网页登录）
 * message: { itemId, serverUrl, serverId? }
 */
export async function handleEmbyLibraryResolveStream(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const itemId = String(message?.itemId || '').trim();
    const serverUrlRaw = String(message?.serverUrl || '').trim();
    if (!itemId || !serverUrlRaw) {
      sendResponse({ success: false, error: '缺少 itemId 或 serverUrl' });
      return;
    }

    const settings = await deps.getSettings();
    const servers = getEnabledServers(settings);
    const serverUrl = displayServerUrl(serverUrlRaw);
    // 同上：按地址找服务器，大小写敏感那把，待拍板（见 handleEmbyLibrarySetPlayed）。
    const server = servers.find((s) => displayServerUrl(s.url) === serverUrl)
      || servers.find((s) => s.id === String(message?.serverId || ''));

    if (!server) {
      sendResponse({ success: false, error: '未找到匹配的已启用媒体服务器' });
      return;
    }

    const scopedServer = await resolveServerUserScope(server, deps);
    playerLog.info('解析播放流', { itemId, serverUrl: scopedServer.url });
    const resolved = await resolveEmbyStreamUrl({
      server: scopedServer,
      itemId,
      serverId: message?.serverId ? String(message.serverId) : server.id,
      fetchImpl: deps.fetchImpl,
    });

    if (!resolved.success || !resolved.streamUrl) {
      playerLog.warn('解析播放流失败', { itemId, error: resolved.message });
      sendResponse({
        success: false,
        error: resolved.message || '无法解析播放地址',
        detailUrl: resolved.detailUrl,
      });
      return;
    }

    playerLog.info('解析播放流成功', {
      itemId,
      container: resolved.container,
      static: resolved.static,
      streamType: resolved.streamType,
      subtitles: resolved.subtitles?.length || 0,
      qualities: resolved.qualities?.length || 0,
      usedUserSession: hasEmbyUserSession(scopedServer),
    });
    sendResponse({
      success: true,
      streamUrl: resolved.streamUrl,
      streamType: resolved.streamType || 'auto',
      detailUrl: resolved.detailUrl,
      mediaSourceId: resolved.mediaSourceId,
      playSessionId: resolved.playSessionId,
      container: resolved.container,
      static: resolved.static,
      message: resolved.message,
      subtitles: resolved.subtitles || [],
      qualities: resolved.qualities || [],
      usedUserSession: hasEmbyUserSession(scopedServer),
    });
  } catch (error) {
    playerLog.error('解析播放流异常', { error: sanitizeError(error) });
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}

/**
 * 写回播放进度
 * message: { itemId, serverUrl, serverId?, positionSeconds, isCompleted?, mediaSourceId?, playSessionId? }
 */
export async function handleEmbyLibraryReportProgress(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const itemId = String(message?.itemId || '').trim();
    const serverUrlRaw = String(message?.serverUrl || '').trim();
    const positionSeconds = Number(message?.positionSeconds);
    const isCompleted = message?.isCompleted === true;
    if (!itemId || !serverUrlRaw) {
      sendResponse({ success: false, error: '缺少 itemId 或 serverUrl' });
      return;
    }
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
      sendResponse({ success: false, error: 'positionSeconds 无效' });
      return;
    }

    const settings = await deps.getSettings();
    const servers = getEnabledServers(settings);
    const serverUrl = displayServerUrl(serverUrlRaw);
    // 同上：按地址找服务器，大小写敏感那把，待拍板（见 handleEmbyLibrarySetPlayed）。
    const server = servers.find((s) => displayServerUrl(s.url) === serverUrl)
      || servers.find((s) => s.id === String(message?.serverId || ''));
    if (!server) {
      sendResponse({ success: false, error: '未找到匹配的已启用媒体服务器' });
      return;
    }

    const scopedServer = await resolveServerUserScope(server, deps);
    const durationSeconds = Number(message?.durationSeconds);
    const isStopped = message?.isStopped === true || isCompleted;
    const ret = await reportEmbyPlaybackProgress({
      server: scopedServer,
      itemId,
      positionSeconds,
      durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : undefined,
      isCompleted,
      isStopped,
      mediaSourceId: message?.mediaSourceId ? String(message.mediaSourceId) : undefined,
      playSessionId: message?.playSessionId ? String(message.playSessionId) : undefined,
      fetchImpl: deps.fetchImpl,
    });

    // 无论远端是否成功，都尽量写本地索引，保证「继续观看」立刻可见
    const state = await deps.getState();
    const now = deps.now();
    let updated = false;
    const nextEntries: Record<string, EmbyLibraryIndexEntry[]> = {};
    const evidenceWrites: Promise<MediaWatchEvidence | undefined>[] = [];
    const positionTicks = ret.positionTicks != null
      ? ret.positionTicks
      : Math.round(Math.max(0, positionSeconds) * TICKS_PER_SECOND);
    const durationTicks = ret.runtimeTicks
      || (Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.round(durationSeconds * TICKS_PER_SECOND)
        : 0);

    const updateEntry = (code: string, entry: EmbyLibraryIndexEntry): EmbyLibraryIndexEntry => {
        // 仍用大小写敏感那把：与上面「按地址找服务器」同族（本轮不改判定，
        // 只把字符串处理并到唯一入口），登记待拍板。
        const sameItem = entry.itemId === itemId
          && entry.serverType === server.type
          && displayServerUrl(entry.serverUrl) === serverUrl;
        if (!sameItem) return entry;
        updated = true;
        const runtimeTicks = durationTicks > 0
          ? durationTicks
          : (entry.userData?.runtimeTicks || 0);
        const percent = isCompleted
          ? 100
          : runtimeTicks > 0
            ? Math.min(99, Math.max(1, Math.round((positionTicks / runtimeTicks) * 100)))
            : (positionTicks > 0 ? Math.max(1, entry.userData?.percent || 5) : 0);
        evidenceWrites.push(saveExternalWatchEvidenceForEntry({
          code,
          entry,
          positionSec: isCompleted ? 0 : ticksToSeconds(positionTicks),
          durationSec: ticksToSeconds(runtimeTicks),
          percent,
          forceWatched: isCompleted,
        }));
        return {
          ...entry,
          userData: {
            played: isCompleted ? true : Boolean(entry.userData?.played),
            positionTicks: isCompleted ? 0 : positionTicks,
            runtimeTicks,
            percent,
            lastPlayedAt: now,
          },
          updatedAt: now,
        };
    };
    for (const [code, entries] of Object.entries(state.entries || {})) nextEntries[code] = entries.map(entry => updateEntry(code, entry));
    const catalog = Object.fromEntries(Object.entries(state.catalog || {}).map(([id, entry]) => [id, { ...updateEntry(id, entry), ...(entry.code ? { code: entry.code } : {}) }]));
    if (updated) {
      await deps.saveState({
        ...state,
        entries: nextEntries,
        ...(state.catalog ? { catalog } : {}),
        updatedAt: state.updatedAt || now,
      });
    }
    if (evidenceWrites.length > 0) {
      await Promise.all(evidenceWrites);
    }

    if (!ret.success && !updated) {
      playerLog.warn('进度写回失败', { itemId, error: ret.message, method: ret.method });
      sendResponse({ success: false, error: ret.message || '进度写回失败', method: ret.method });
      return;
    }

    if (!ret.success && updated) {
      playerLog.warn('远端进度写回失败，已更新本地续看', {
        itemId,
        error: ret.message,
        method: ret.method,
        positionTicks,
      });
      sendResponse({
        success: true,
        method: 'local_only',
        positionTicks,
        localIndexUpdated: true,
        remoteError: ret.message,
        usedUserSession: hasEmbyUserSession(scopedServer),
      });
      return;
    }

    playerLog.info('进度写回成功', {
      itemId,
      method: ret.method,
      positionTicks,
      isCompleted,
      localIndexUpdated: updated,
    });
    sendResponse({
      success: true,
      method: ret.method,
      positionTicks,
      localIndexUpdated: updated,
      usedUserSession: hasEmbyUserSession(scopedServer),
    });
  } catch (error) {
    playerLog.error('进度写回异常', { error: sanitizeError(error) });
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}

/**
 * 用户登录媒体服务器：AuthenticateByName，返回 token 字段由前端写入 settings
 * message: { serverUrl, username, password, serverId? }
 */
export async function handleEmbyUserLogin(
  message: any,
  sendResponse: SendResponse,
  deps: EmbyLibraryHandlerDeps = defaultDeps(),
): Promise<void> {
  try {
    const serverUrl = displayServerUrl(String(message?.serverUrl || ''));
    const username = String(message?.username || '').trim();
    const password = String(message?.password || '');
    if (!serverUrl || !username) {
      sendResponse({ success: false, error: '请填写服务器地址与用户名' });
      return;
    }

    const result = await authenticateEmbyUser({
      url: serverUrl,
      username,
      password,
      fetchImpl: deps.fetchImpl,
    });

    if (!result.success) {
      sendResponse({ success: false, error: result.message || '登录失败' });
      return;
    }

    sendResponse({
      success: true,
      accessToken: result.accessToken,
      userId: result.userId,
      userName: result.userName,
      serverId: result.serverId,
      username,
      tokenObtainedAt: deps.now(),
    });
  } catch (error) {
    sendResponse({ success: false, error: sanitizeError(error) });
  }
}
