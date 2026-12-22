/**
 * @file localSettingsChangeGuard.ts
 * @description 本机 settings 未推送改动的补入队与推送后清除
 * @module features/cloudSync
 */
import type { SyncSessionItemResult } from '@javdb/sync-protocol';
import { STORAGE_KEYS } from '../../utils/config';
import { getValue } from '../../utils/storage';
import { stripEmbySessionFieldsFromValue } from '../../shared/embyMediaServerSync';
import {
  clearLocalSettingsChangedUpTo,
  readLocalSettingsChangedAt,
} from '../../shared/localSettingsChange';
import { upsertCloudPending } from './chromePendingStore';
import { STORAGE_ITEM_TYPE } from './storageItemPolicy';
import { storageItemToSyncEntity } from './toSyncEntity';

/**
 * 本机 settings 有未确认推送的保存时，把它补进 pending 队列。
 * 返回本次入队的实体 updatedAt（没有入队返回 0），供推送成功后按时间戳安全清除标记。
 */
export async function enqueueUnsyncedLocalSettings(now = Date.now()): Promise<number> {
  const changedAt = await readLocalSettingsChangedAt();
  if (changedAt === undefined) return 0;
  const settingsValue = await getValue<unknown>(STORAGE_KEYS.SETTINGS, undefined);
  if (settingsValue === undefined) return 0;
  const entity = storageItemToSyncEntity(
    STORAGE_KEYS.SETTINGS,
    stripEmbySessionFieldsFromValue(settingsValue),
    now,
  );
  if (!entity) return 0;
  await upsertCloudPending([entity]);
  return Number(entity.updatedAt) || now;
}

/** 本次会话成功推送 settings 后清除本机修改标记（只清到本次推送覆盖的时间点）。 */
export async function clearLocalSettingsChangeAfterPush(
  results: SyncSessionItemResult[] | undefined,
  pushedSettingsUpdatedAt: number,
  fallbackNow = Date.now(),
): Promise<void> {
  const pushed = (results ?? []).some(
    (item) =>
      item.type === STORAGE_ITEM_TYPE &&
      item.id === STORAGE_KEYS.SETTINGS &&
      (item.status === 'accepted' || item.status === 'merged'),
  );
  if (!pushed) return;
  await clearLocalSettingsChangedUpTo(
    pushedSettingsUpdatedAt > 0 ? pushedSettingsUpdatedAt : fallbackNow,
  );
}
