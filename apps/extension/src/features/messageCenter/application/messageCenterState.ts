/**
 * @file messageCenterState.ts
 * @description 消息中心编排：刷新两个来源、合并成快照、维护已读与本地删除
 * @module features/messageCenter
 */
import { countUnread, isMessageUnread } from '../domain/messageQueries';
import { mergeMessages } from '../domain/mergeMessages';
import type {
  MessageCenterSnapshot,
  MessageKeyStampMap,
  MessageSource,
  SourceCacheRecord,
  SourceMessagesPayload,
  SourceViewStatus,
} from '../domain/types';
import { fetchAllMessageSources } from './messageSources';
import {
  readMessageCenterStorage,
  saveHiddenKeys,
  saveReadKeys,
  saveSourceCaches,
  type MessageCenterStorageState,
} from './messageCenterStorage';

export interface RefreshMessageCenterOptions {
  /** 注入当前时间，便于测试过期判定 */
  now?: number;
}

/** 刷新：两个来源独立失败，失败来源沿用上一次缓存；返回可直接渲染的快照 */
export async function refreshMessageCenter(
  options: RefreshMessageCenterOptions = {},
): Promise<MessageCenterSnapshot> {
  const now = options.now ?? Date.now();
  const storage = await readMessageCenterStorage();
  const outcomes = await fetchAllMessageSources();

  const nextCache = { ...storage.cache };
  const statuses: Record<MessageSource, SourceViewStatus> = { official: 'unknown', cloud: 'unknown' };
  const errors: Partial<Record<MessageSource, string>> = {};
  let cacheChanged = false;

  for (const source of ['official', 'cloud'] as const) {
    const outcome = outcomes[source];
    if (outcome.status === 'ok' && outcome.payload) {
      nextCache[source] = buildCacheRecord(outcome.payload, now);
      statuses[source] = 'ok';
      cacheChanged = true;
      continue;
    }
    statuses[source] = 'failed';
    if (outcome.error) errors[source] = outcome.error;
  }

  if (cacheChanged) {
    await saveSourceCaches(nextCache);
  }

  const { snapshot, purgeKeys } = buildSnapshot({
    storage: { ...storage, cache: nextCache },
    statuses,
    errors,
    now,
  });
  await purgeKeysFromStorage(storage, purgeKeys);

  return snapshot;
}

/** 只读本地：不联网，按已有缓存与已读记录出快照（状态未知） */
export async function loadMessageCenterSnapshot(now = Date.now()): Promise<MessageCenterSnapshot> {
  const storage = await readMessageCenterStorage();
  const { snapshot, purgeKeys } = buildSnapshot({
    storage,
    statuses: { official: 'unknown', cloud: 'unknown' },
    errors: {},
    now,
  });
  await purgeKeysFromStorage(storage, purgeKeys);
  return snapshot;
}

/** 展开一条消息即视为已读 */
export async function markMessageRead(key: string, now = Date.now()): Promise<MessageCenterSnapshot> {
  const storage = await readMessageCenterStorage();
  const readKeys: MessageKeyStampMap = { ...storage.readKeys, [key]: now };
  await saveReadKeys(readKeys);
  return buildSnapshot({
    storage: { ...storage, readKeys },
    statuses: { official: 'unknown', cloud: 'unknown' },
    errors: {},
    now,
  }).snapshot;
}

/** 标记未读：删掉本地已读记录 */
export async function markMessageUnread(key: string, now = Date.now()): Promise<MessageCenterSnapshot> {
  const storage = await readMessageCenterStorage();
  const readKeys: MessageKeyStampMap = { ...storage.readKeys };
  delete readKeys[key];
  await saveReadKeys(readKeys);
  return buildSnapshot({
    storage: { ...storage, readKeys },
    statuses: { official: 'unknown', cloud: 'unknown' },
    errors: {},
    now,
  }).snapshot;
}

/** 全部已读：只处理当前算作未读的那些（作废、过期、本地删除的不动） */
export async function markAllMessagesRead(now = Date.now()): Promise<MessageCenterSnapshot> {
  const storage = await readMessageCenterStorage();
  const base = buildSnapshot({
    storage,
    statuses: { official: 'unknown', cloud: 'unknown' },
    errors: {},
    now,
  }).snapshot;

  const readKeys: MessageKeyStampMap = { ...storage.readKeys };
  for (const message of base.messages) {
    if (isMessageUnread(message, { readKeys, hiddenKeys: storage.hiddenKeys })) {
      readKeys[message.key] = now;
    }
  }
  await saveReadKeys(readKeys);
  return buildSnapshot({
    storage: { ...storage, readKeys },
    statuses: base.sourceStatus,
    errors: base.sourceErrors,
    now,
  }).snapshot;
}

/** 删除本地：只影响本机，服务端再下发时仍会重新出现（撤回归服务端口径） */
export async function deleteMessageLocally(key: string, now = Date.now()): Promise<MessageCenterSnapshot> {
  const storage = await readMessageCenterStorage();
  const hiddenKeys: MessageKeyStampMap = { ...storage.hiddenKeys, [key]: now };
  const readKeys: MessageKeyStampMap = { ...storage.readKeys };
  delete readKeys[key];
  await saveHiddenKeys(hiddenKeys);
  await saveReadKeys(readKeys);
  return buildSnapshot({
    storage: { ...storage, hiddenKeys, readKeys },
    statuses: { official: 'unknown', cloud: 'unknown' },
    errors: {},
    now,
  }).snapshot;
}

interface BuildSnapshotInput {
  storage: MessageCenterStorageState;
  statuses: Record<MessageSource, SourceViewStatus>;
  errors: Partial<Record<MessageSource, string>>;
  now: number;
}

interface BuiltSnapshot {
  snapshot: MessageCenterSnapshot;
  purgeKeys: string[];
}

function buildSnapshot(input: BuildSnapshotInput): BuiltSnapshot {
  const official = input.storage.cache.official;
  const cloud = input.storage.cache.cloud;

  const merged = mergeMessages({
    official: official ? official.messages : [],
    cloud: cloud ? cloud.messages : [],
    now: input.now,
  });

  // 撤回剔除的键先从本次快照里剔掉，再落盘清理，保证返回的快照与存储一致
  const purgeKeys = merged.purgeReadKeys;
  const purgeSet = new Set(purgeKeys);
  const readKeys = omitKeys(input.storage.readKeys, purgeSet);
  const hiddenKeys = omitKeys(input.storage.hiddenKeys, purgeSet);
  const context = { readKeys, hiddenKeys };
  const unread = countUnread(merged.messages, context);
  const visibleMessages = merged.messages.filter(
    message => !Object.prototype.hasOwnProperty.call(hiddenKeys, message.key),
  );

  const staleSources: MessageSource[] = [];
  const missingSources: MessageSource[] = [];
  for (const source of ['official', 'cloud'] as const) {
    if (input.statuses[source] !== 'failed') continue;
    const hasCache = Boolean(input.storage.cache[source]);
    if (hasCache) {
      staleSources.push(source);
    } else {
      missingSources.push(source);
    }
  }

  const fetchedAt = Math.max(
    official ? official.fetchedAt : 0,
    cloud ? cloud.fetchedAt : 0,
  );

  return {
    snapshot: {
      messages: visibleMessages,
      readKeys,
      hiddenKeys,
      unread,
      sourceStatus: input.statuses,
      sourceErrors: input.errors,
      staleSources,
      missingSources,
      fetchedAt,
      hasCache: Boolean(official || cloud),
    },
    purgeKeys,
  };
}

function omitKeys(source: MessageKeyStampMap, keys: Set<string>): MessageKeyStampMap {
  if (!keys.size) return source;
  const next: MessageKeyStampMap = {};
  for (const [key, stamp] of Object.entries(source)) {
    if (!keys.has(key)) next[key] = stamp;
  }
  return next;
}

function buildCacheRecord(payload: SourceMessagesPayload, now: number): SourceCacheRecord {
  return {
    revision: payload.serverRevision,
    messages: payload.messages,
    fetchedAt: now,
  };
}

/** 撤回 remove / 不认识的 recalled：把本地已读与删除记录一并清掉，换设备也不会回来 */
async function purgeKeysFromStorage(storage: MessageCenterStorageState, keys: string[]): Promise<void> {
  if (!keys.length) return;

  let readChanged = false;
  const readKeys: MessageKeyStampMap = { ...storage.readKeys };
  let hiddenChanged = false;
  const hiddenKeys: MessageKeyStampMap = { ...storage.hiddenKeys };

  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(readKeys, key)) {
      delete readKeys[key];
      readChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(hiddenKeys, key)) {
      delete hiddenKeys[key];
      hiddenChanged = true;
    }
  }

  if (readChanged) await saveReadKeys(readKeys);
  if (hiddenChanged) await saveHiddenKeys(hiddenKeys);
}
