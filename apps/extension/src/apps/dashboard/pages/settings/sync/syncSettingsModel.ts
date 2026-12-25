/**
 * @file syncSettingsModel.ts
 * @description 同步设置纯数据模型：默认值、映射、校验
 * @module apps/dashboard/pages/settings/sync
 */
import type { ExtensionSettings } from '../../../../../types';

export type SyncSettingsFormState = {
  requestInterval: number;
  batchSize: number;
  maxRetries: number;
  actorRequestInterval: number;
  actorMaxRetries: number;
};

export const DEFAULT_SYNC_SETTINGS_FORM: SyncSettingsFormState = {
  requestInterval: 3,
  batchSize: 20,
  maxRetries: 3,
  actorRequestInterval: 3,
  actorMaxRetries: 3,
};

/** 需要范围校验的数值字段（与旧页校验口径一致） */
export const SYNC_NUMERIC_FIELDS = [
  'requestInterval',
  'batchSize',
  'maxRetries',
  'actorRequestInterval',
  'actorMaxRetries',
] as const;

export type SyncNumericField = (typeof SYNC_NUMERIC_FIELDS)[number];

export const SYNC_NUMERIC_FIELD_RULES: Readonly<Record<SyncNumericField, {
  min: number;
  max: number;
  message: string;
}>> = {
  requestInterval: { min: 1, max: 60, message: '视频同步请求间隔必须在1-60秒之间' },
  batchSize: { min: 10, max: 100, message: '视频同步批量处理大小必须在10-100之间' },
  maxRetries: { min: 1, max: 10, message: '视频同步最大重试次数必须在1-10之间' },
  actorRequestInterval: { min: 3, max: 60, message: '演员同步请求间隔必须在3-60秒之间' },
  actorMaxRetries: { min: 1, max: 10, message: '演员同步最大重试次数必须在1-10之间' },
};

function n(v: unknown, def: number): number {
  const x = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10);
  return Number.isFinite(x) ? x : def;
}

/** 单个数值字段的校验错误；通过时返回 null。非有限数（输入中留空）同样不通过。 */
export function getSyncFormFieldError(
  form: SyncSettingsFormState,
  field: SyncNumericField,
): string | null {
  const value = form[field];
  const rule = SYNC_NUMERIC_FIELD_RULES[field];
  if (!Number.isFinite(value) || value < rule.min || value > rule.max) {
    return rule.message;
  }
  return null;
}

export function mapSettingsToSyncForm(
  settings: Partial<ExtensionSettings> | null | undefined,
): SyncSettingsFormState {
  const dataSync = settings?.dataSync as any;
  const actorSync = settings?.actorSync as any;
  return {
    requestInterval: n(dataSync?.requestInterval, 3),
    batchSize: n(dataSync?.batchSize, 20),
    maxRetries: n(dataSync?.maxRetries, 3),
    actorRequestInterval: n(actorSync?.requestInterval, 3),
    actorMaxRetries: n(actorSync?.maxRetries, 3),
  };
}

export function applySyncFormToSettings(
  current: ExtensionSettings,
  form: SyncSettingsFormState,
): ExtensionSettings {
  return {
    ...current,
    dataSync: {
      ...(current.dataSync || {}),
      requestInterval: form.requestInterval,
      batchSize: form.batchSize,
      maxRetries: form.maxRetries,
    },
    actorSync: {
      ...(current.actorSync || {}),
      maxRetries: form.actorMaxRetries,
      requestInterval: form.actorRequestInterval,
    },
  };
}

export function validateSyncForm(form: SyncSettingsFormState): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  for (const field of SYNC_NUMERIC_FIELDS) {
    const error = getSyncFormFieldError(form, field);
    if (error) errors.push(error);
  }
  return { isValid: errors.length === 0, errors };
}
