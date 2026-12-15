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
} from '../domain/types';

/** 已读记录：key(`${source}:${id}`) -> 已读时间（Unix 毫秒） */
export const MESSAGE_CENTER_READ_KEY = 'message_center_read_v1';
/** 本地删除记录：key -> 删除时间 */
export const MESSAGE_CENTER_HIDDEN_KEY = 'message_center_hidden_v1';
/** 按来源缓存最近一次成功拉取的快照 */
export const MESSAGE_CENTER_CACHE_KEY = 'message_center_cache_v1';

export interface MessageCenterStorageState {
  readKeys: MessageKeyStampMap;
  hiddenKeys: MessageKeyStampMap;
  cache: Partial<Record<MessageSource, SourceCacheRecord>>;
}

/** 一次性读出消息中心需要的全部本地状态 */
export async function readMessageCenterStorage(): Promise<MessageCenterStorageState> {
  const result = await chrome.storage.local.get([
    MESSAGE_CENTER_READ_KEY,
    MESSAGE_CENTER_HIDDEN_KEY,
    MESSAGE_CENTER_CACHE_KEY,
  ]);
  return {
    readKeys: normalizeStampMap(result?.[MESSAGE_CENTER_READ_KEY]),
    hiddenKeys: normalizeStampMap(result?.[MESSAGE_CENTER_HIDDEN_KEY]),
    cache: normalizeCache(result?.[MESSAGE_CENTER_CACHE_KEY]),
  };
}

export async function saveReadKeys(readKeys: MessageKeyStampMap): Promise<void> {
  await chrome.storage.local.set({ [MESSAGE_CENTER_READ_KEY]: readKeys });
}

export async function saveHiddenKeys(hiddenKeys: MessageKeyStampMap): Promise<void> {
  await chrome.storage.local.set({ [MESSAGE_CENTER_HIDDEN_KEY]: hiddenKeys });
}

/** 一次写回整份来源缓存（刷新时两个来源一起落盘，避免两次写相互覆盖） */
export async function saveSourceCaches(
  cache: Partial<Record<MessageSource, SourceCacheRecord>>,
): Promise<void> {
  await chrome.storage.local.set({ [MESSAGE_CENTER_CACHE_KEY]: cache });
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

/** 缓存里的消息已在写入前收敛过，这里只挡明显不是对象的条目 */
function isPlainMessage(value: unknown): value is RemoteMessage {
  return Boolean(value) && typeof value === 'object' && typeof (value as RemoteMessage).id === 'string';
}
