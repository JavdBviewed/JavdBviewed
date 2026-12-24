/**
 * settings 快照定期重播（openlist-bidir 增量A：初始回填缺口自愈）
 *
 * 背景：wave6 的 syncOpenListFromExtension 钩子只在 storage_item/settings 出现在
 * push 结果时触发；而拓展仅在本地 settings 变化时入队。早于钩子上线、之后不再修改
 * 的 OpenList 配置永远推不到钩子面前（生产实证：openlist_config 零行、拓展每 5min
 * 只拉不推）。修复方式：若距上一次 settings 类成功推送超过阈值（默认 24h），在下一次
 * 既有周期闹钟（handleCloudAutoSyncAlarm）上把本地 settings 整包强制入队重播。
 *
 * 幂等性：服务端 mergeSettingsStoragePayload 字段级合并，同内容重放不加 seq；
 * 钩子侧按 ExtFP 指纹幂等跳过——因此重播只补「回填缺口」，不会翻转用户最新值。
 *
 * 触发点复用既有闹钟链路，不新造定时器；重播条件抽为纯函数便于测试。
 */
import type { SyncSessionItemResult } from '@javdb/sync-protocol';
import { STORAGE_KEYS } from '../../utils/config';
import { stripEmbySessionFieldsFromValue } from '../../shared/embyMediaServerSync';
import { storageItemToSyncEntity } from './toSyncEntity';
import { forceUpsertCloudPending } from './chromePendingStore';
import { recordLogCenter } from '../../platform/logging/logCenter';

/** 上次 settings 成功推送时间戳（chrome.storage.local，毫秒） */
export const CLOUD_LAST_SETTINGS_PUSH_AT_KEY = 'cloud_sync_last_settings_push_at_v1';

/** 默认重播阈值：24 小时 */
export const DEFAULT_SETTINGS_REPLAY_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/**
 * 重播判定（纯函数）：无记录 / 记录损坏 / 距上次成功推送 >= 阈值 → 重播。
 * 「无记录也重播」正是要自愈的场景（wave6 之前配置过、之后没再改过的老用户）。
 */
export function shouldReplaySettingsSnapshot(params: {
  lastPushAt: unknown;
  now: number;
  thresholdMs?: number;
}): boolean {
  const { lastPushAt, now, thresholdMs = DEFAULT_SETTINGS_REPLAY_THRESHOLD_MS } = params;
  if (typeof lastPushAt !== 'number' || !Number.isFinite(lastPushAt) || lastPushAt <= 0) return true;
  return now - lastPushAt >= thresholdMs;
}

function readStorageLocal(keys: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(keys, (res) => resolve((res as Record<string, unknown>) || {}));
    } catch {
      resolve({});
    }
  });
}

function writeStorageLocal(items: Record<string, unknown>): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set(items, () => resolve());
    } catch {
      resolve();
    }
  });
}

export async function readLastSettingsPushAt(): Promise<number | undefined> {
  const res = await readStorageLocal([CLOUD_LAST_SETTINGS_PUSH_AT_KEY]);
  const value = res[CLOUD_LAST_SETTINGS_PUSH_AT_KEY];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 依据一次 syncSession 的结果落「settings 成功推送」戳：
 * results 中 storage_item/settings 状态为 accepted 或 merged 才算成功
 * （rejected 保持旧戳，下个周期继续尝试重播）。
 */
export async function recordSettingsPushStampFromResults(
  results: SyncSessionItemResult[] | undefined,
  now: number = Date.now(),
): Promise<void> {
  const hit = (results ?? []).some(
    (item) =>
      item.type === 'storage_item' &&
      item.id === STORAGE_KEYS.SETTINGS &&
      (item.status === 'accepted' || item.status === 'merged'),
  );
  if (!hit) return;
  await writeStorageLocal({ [CLOUD_LAST_SETTINGS_PUSH_AT_KEY]: now });
}

/**
 * 到期则把本地 settings 整包强制入队（绕过同内容短路，updatedAt=now 保证一定随
 * 下一次 push 上行）。返回是否播种。emby 会话字段按既有口径剥离，不入云。
 */
export async function replaySettingsSnapshotIfNeeded(params: {
  now?: number;
  thresholdMs?: number;
} = {}): Promise<boolean> {
  const now = params.now ?? Date.now();
  const lastPushAt = await readLastSettingsPushAt();
  if (!shouldReplaySettingsSnapshot({ lastPushAt, now, thresholdMs: params.thresholdMs })) return false;

  const res = await readStorageLocal([STORAGE_KEYS.SETTINGS]);
  const settingsValue = res[STORAGE_KEYS.SETTINGS];
  if (settingsValue === undefined) return false; // 本地从未有过 settings，无从重播

  const entity = storageItemToSyncEntity(
    STORAGE_KEYS.SETTINGS,
    stripEmbySessionFieldsFromValue(settingsValue),
    now,
  );
  if (!entity) return false;
  await forceUpsertCloudPending([entity]);
  recordLogCenter('INFO', '[SYNC] 设置快照到期重播已入队，随下一次同步上行');
  return true;
}
