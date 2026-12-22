/**
 * @file localSettingsChange.ts
 * @description 本机 settings 修改标记：区分用户手动保存与云端拉取回写
 * @module shared
 *
 * 背景：用户在本机保存设置后，若扩展在后台把改动入队 / 推送完成前重载，
 * 旧链路下一轮同步可能跳过本地快照，并直接用云端旧 settings 整包覆盖本地。
 * 这个本机专用时间戳与 settings 同批写入；只有本地 settings 成功推送到云端
 * 后才清除，期间 Cloud 拉取不得覆盖本机设置。
 */

/** 本机 settings 最近一次手动保存时间（Unix 毫秒，local-only，不上云） */
export const LOCAL_SETTINGS_CHANGED_AT_KEY = 'cloud_sync_local_settings_changed_at_v1';

function readStorageValue(): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([LOCAL_SETTINGS_CHANGED_AT_KEY], (res) => {
        resolve(res?.[LOCAL_SETTINGS_CHANGED_AT_KEY]);
      });
    } catch {
      resolve(undefined);
    }
  });
}

function removeStorageValue(): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.remove([LOCAL_SETTINGS_CHANGED_AT_KEY], () => resolve());
    } catch {
      resolve();
    }
  });
}

export async function readLocalSettingsChangedAt(): Promise<number | undefined> {
  const value = await readStorageValue();
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 本机 settings 已成功推送到云端后清除标记。
 * 只清除“推送时已经包含”的那次改动；同步期间又保存的新改动（时间戳更大）保留。
 */
export async function clearLocalSettingsChangedUpTo(pushedUpdatedAt: number): Promise<void> {
  const changedAt = await readLocalSettingsChangedAt();
  if (changedAt === undefined) return;
  if (!Number.isFinite(pushedUpdatedAt) || pushedUpdatedAt < changedAt) return;
  await removeStorageValue();
}
