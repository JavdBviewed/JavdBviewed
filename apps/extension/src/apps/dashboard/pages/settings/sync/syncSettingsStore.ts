/**
 * @file syncSettingsStore.ts
 * @description 同步设置的存储读写：首次从缓存即时展示，保存时基于最新设置只改同步字段
 * @module apps/dashboard/pages/settings/sync
 */
import type { ExtensionSettings } from '../../../../../types';
import { getCachedSettingsSnapshot, getSettings, saveSettings } from '../../../../../utils/storage';
import {
  applyActorEnabledToSettings,
  applySyncFormToSettings,
  DEFAULT_SYNC_SETTINGS_FORM,
  mapSettingsToSyncForm,
  normalizeSyncFormForSave,
  validateSyncForm,
  type SyncSettingsFormState,
} from './syncSettingsModel';

/** 首次渲染用本地缓存即时显示，不让页面停在加载骨架。 */
export function readCachedSyncSettingsForm(): SyncSettingsFormState {
  const cached = getCachedSettingsSnapshot();
  return cached ? mapSettingsToSyncForm(cached) : { ...DEFAULT_SYNC_SETTINGS_FORM };
}

/** 保存后同步 dashboard 内存状态，避免同一页其它读点拿到旧设置。 */
async function syncDashboardState(settings: ExtensionSettings): Promise<void> {
  try {
    const { STATE } = await import('../../../../../dashboard/state');
    STATE.settings = settings;
  } catch {
    /* 非 dashboard 上下文可忽略 */
  }
}

/**
 * 保存同步设置表单：先校验，再读最新设置合并，避免陈旧整包覆盖。
 * 演员同步开关由单独的即时保存入口维护，这里沿用存储里的当前值，不随手写回草稿里的开关。
 */
export async function saveSyncSettingsForm(
  form: SyncSettingsFormState,
): Promise<SyncSettingsFormState> {
  const validation = validateSyncForm(form);
  if (!validation.isValid) {
    throw new Error(validation.errors[0] || '同步设置校验失败');
  }
  const current = await getSettings();
  const next = applySyncFormToSettings(current, normalizeSyncFormForSave(form));
  next.actorSync = {
    ...(next.actorSync || {}),
    enabled: !!current.actorSync?.enabled,
  };
  await saveSettings(next);
  await syncDashboardState(next);
  return mapSettingsToSyncForm(next);
}

/**
 * 演员同步开关即时保存：只改 actorSync.enabled，其余草稿/存储字段原样保留。
 * 返回落盘后的真实开关状态（可能因存储里更新的字段时间戳保护而与入参不同）。
 */
export async function saveActorSyncEnabled(enabled: boolean): Promise<boolean> {
  const current = await getSettings();
  const next = applyActorEnabledToSettings(current, enabled);
  await saveSettings(next);
  await syncDashboardState(next);
  return !!next.actorSync?.enabled;
}
