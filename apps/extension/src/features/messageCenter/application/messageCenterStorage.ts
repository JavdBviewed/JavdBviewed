/**
 * @file messageCenterStorage.ts
 * @description 消息中心本地存储：已读记录、本地删除、按来源缓存快照（chrome.storage.local）
 * @module features/messageCenter
 */
import type {
  MessageKeyStampMap,
  MessageSource,
  RemoteMessage,
  SourceCacheRecord,
  SourceCursor,
  SourceCursorMap,
} from '../domain/types';

/** 已读记录：key(`${source}:${id}`) -> 已读时间（Unix 毫秒） */
export const MESSAGE_CENTER_READ_KEY = 'message_center_read_v1';
/** 本地删除记录：key -> 删除时间 */
export const MESSAGE_CENTER_HIDDEN_KEY = 'message_center_hidden_v1';
/** 按来源缓存最近一次成功拉取的快照 */
export const MESSAGE_CENTER_CACHE_KEY = 'message_center_cache_v1';
/** 按来源的增量拉取游标（official / cloud 各一份） */
export const MESSAGE_CENTER_CURSOR_KEY = 'message_center_cursor_v1';
/** 本机扩展事件（线路更新 / 新作品 / 月报 / Cloud 登录状态）：不进远端撤回，只在本机消息中心展示 */
export const MESSAGE_CENTER_LOCAL_KEY = 'message_center_local_v1';

export interface MessageCenterStorageState {
  readKeys: MessageKeyStampMap;
  hiddenKeys: MessageKeyStampMap;
  cache: Partial<Record<MessageSource, SourceCacheRecord>>;
  cursors: SourceCursorMap;
  localMessages: RemoteMessage[];
}

/**
 * 本上下文最近写出的值：chrome.storage.onChanged 也会把本页自己写的变化回送一份，
 * 按值比对后忽略这些回响，避免刚拉到的来源状态被本地快照覆盖。
 */
const SELF_WRITE_ECHO_TTL_MS = 5000;
const recentLocalWrites = new Map<string, { signature: string; at: number }>();

async function writeLocal(payload: Record<string, unknown>): Promise<void> {
  const now = Date.now();
  for (const [key, value] of Object.entries(payload)) {
    recentLocalWrites.set(key, { signature: stableStringify(value), at: now });
  }
  await chrome.storage.local.set(payload);
}

function isOwnStorageEcho(key: string, newValue: unknown): boolean {
  const recent = recentLocalWrites.get(key);
  if (!recent) return false;
  if (Date.now() - recent.at > SELF_WRITE_ECHO_TTL_MS) {
    recentLocalWrites.delete(key);
    return false;
  }
  return recent.signature === stableStringify(newValue);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const json = JSON.stringify(value);
    return json === undefined ? 'undefined' : json;
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

/** 一次性读出消息中心需要的全部本地状态 */
export async function readMessageCenterStorage(): Promise<MessageCenterStorageState> {
  const result = await chrome.storage.local.get([
    MESSAGE_CENTER_READ_KEY,
    MESSAGE_CENTER_HIDDEN_KEY,
    MESSAGE_CENTER_CACHE_KEY,
    MESSAGE_CENTER_CURSOR_KEY,
    MESSAGE_CENTER_LOCAL_KEY,
  ]);
  return {
    readKeys: normalizeStampMap(result?.[MESSAGE_CENTER_READ_KEY]),
    hiddenKeys: normalizeStampMap(result?.[MESSAGE_CENTER_HIDDEN_KEY]),
    cache: normalizeCache(result?.[MESSAGE_CENTER_CACHE_KEY]),
    cursors: normalizeCursors(result?.[MESSAGE_CENTER_CURSOR_KEY]),
    localMessages: normalizeLocalMessages(result?.[MESSAGE_CENTER_LOCAL_KEY]),
  };
}

/** 写入本机事件消息（整份覆盖；调用方先读出再追加） */
export async function saveLocalMessages(localMessages: RemoteMessage[]): Promise<void> {
  await writeLocal({ [MESSAGE_CENTER_LOCAL_KEY]: localMessages });
}

function normalizeLocalMessages(value: unknown): RemoteMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isPlainMessage);
}

export async function saveReadKeys(readKeys: MessageKeyStampMap): Promise<void> {
  await writeLocal({ [MESSAGE_CENTER_READ_KEY]: readKeys });
}

export async function saveHiddenKeys(hiddenKeys: MessageKeyStampMap): Promise<void> {
  await writeLocal({ [MESSAGE_CENTER_HIDDEN_KEY]: hiddenKeys });
}

/** 一次写回整份来源缓存（刷新时两个来源一起落盘，避免两次写相互覆盖） */
export async function saveSourceCaches(
  cache: Partial<Record<MessageSource, SourceCacheRecord>>,
): Promise<void> {
  await writeLocal({ [MESSAGE_CENTER_CACHE_KEY]: cache });
}

/** 一次写回两个来源的游标（与来源缓存同一次刷新落盘，避免两次写相互覆盖） */
export async function saveSourceCursors(cursors: SourceCursorMap): Promise<void> {
  await writeLocal({ [MESSAGE_CENTER_CURSOR_KEY]: cursors });
}

function normalizeStampMap(value: unknown): MessageKeyStampMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const map: MessageKeyStampMap = {};
  for (const [key, stamp] of Object.entries(value as Record<string, unknown>)) {
    if (!key) continue;
    if (typeof stamp === 'number' && Number.isFinite(stamp)) {
      map[key] = stamp;
    }
  }
  return map;
}

function normalizeCache(value: unknown): Partial<Record<MessageSource, SourceCacheRecord>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const cache: Partial<Record<MessageSource, SourceCacheRecord>> = {};
  const official = normalizeCacheRecord(record.official);
  if (official) cache.official = official;
  const cloud = normalizeCacheRecord(record.cloud);
  if (cloud) cache.cloud = cloud;
  return cache;
}

function normalizeCacheRecord(value: unknown): SourceCacheRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.messages)) return null;
  return {
    revision: typeof record.revision === 'number' && Number.isFinite(record.revision) ? record.revision : 0,
    messages: record.messages.filter(isPlainMessage),
    fetchedAt: typeof record.fetchedAt === 'number' && Number.isFinite(record.fetchedAt) ? record.fetchedAt : 0,
  };
}

function normalizeCursors(value: unknown): SourceCursorMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const cursors: SourceCursorMap = {};
  const official = normalizeCursorRecord(record.official);
  if (official) cursors.official = official;
  const cloud = normalizeCursorRecord(record.cloud);
  if (cloud) cursors.cloud = cloud;
  return cursors;
}

/** 游标结构不完整（缺 revision / version）时丢弃，下次按无游标做全量 */
function normalizeCursorRecord(value: unknown): SourceCursor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.revision !== 'number' || !Number.isFinite(record.revision)) return null;
  if (typeof record.version !== 'string') return null;
  return {
    revision: record.revision,
    version: record.version,
    lastFullAt: normalizeNonNegativeNumber(record.lastFullAt),
    incrementalCount: normalizeNonNegativeNumber(record.incrementalCount),
  };
}

function normalizeNonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** 缓存里的消息已在写入前收敛过，这里只挡明显不是对象的条目 */
function isPlainMessage(value: unknown): value is RemoteMessage {
  return Boolean(value) && typeof value === 'object' && typeof (value as RemoteMessage).id === 'string';
}

/** 消息中心会在多标签页间变化的四个本地存储键 */
export const MESSAGE_CENTER_RELEVANT_KEYS: readonly string[] = [
  MESSAGE_CENTER_READ_KEY,
  MESSAGE_CENTER_HIDDEN_KEY,
  MESSAGE_CENTER_CACHE_KEY,
  MESSAGE_CENTER_CURSOR_KEY,
  MESSAGE_CENTER_LOCAL_KEY,
];

/** 本次 storage 变更是否命中消息中心自己的键 */
export function hasMessageCenterStorageChange(changes: Record<string, unknown>): boolean {
  return MESSAGE_CENTER_RELEVANT_KEYS.some(key =>
    Object.prototype.hasOwnProperty.call(changes, key),
  );
}

/**
 * 监听 chrome.storage.local 中消息中心相关键的变化（跨标签页同步）。
 * 返回取消监听的函数；同一监听器只会登记一次，取消可重复调用。
 */
export function subscribeMessageCenterStorage(listener: () => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged?.addListener) {
    return () => {};
  }

  let active = true;
  const onChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (!active) return;
    if (areaName !== 'local') return;
    if (!hasMessageCenterStorageChange(changes)) return;
    // 只保留其他上下文写进来的变化；本页写出的回响不触发重读
    const externalKeys = MESSAGE_CENTER_RELEVANT_KEYS.filter(
      key =>
        Object.prototype.hasOwnProperty.call(changes, key)
        && !isOwnStorageEcho(key, changes[key]?.newValue),
    );
    if (!externalKeys.length) return;
    listener();
  };

  chrome.storage.onChanged.addListener(onChanged);
  return () => {
    if (!active) return;
    active = false;
    try {
      chrome.storage.onChanged.removeListener(onChanged);
    } catch {
      // 页面卸载时扩展 API 可能已失效，忽略
    }
  };
}
