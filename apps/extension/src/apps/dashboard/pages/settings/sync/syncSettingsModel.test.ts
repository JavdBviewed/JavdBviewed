/**
 * @file syncSettingsModel.test.ts
 * @description 同步设置模型测试
 * @module apps/dashboard/pages/settings/sync
 */
import { describe, expect, it } from 'vitest';
import {
  applyActorEnabledToSettings,
  applySyncFormToSettings,
  DEFAULT_SYNC_SETTINGS_FORM,
  getSyncFormFieldError,
  mapSettingsToSyncForm,
  normalizeSyncFormForSave,
  validateSyncForm,
} from './syncSettingsModel';

describe('syncSettingsModel', () => {
  it('defaults match legacy SyncSettings', () => {
    expect(DEFAULT_SYNC_SETTINGS_FORM.requestInterval).toBe(3);
    expect(DEFAULT_SYNC_SETTINGS_FORM.actorRequestInterval).toBe(3);
    expect(DEFAULT_SYNC_SETTINGS_FORM.actorEnabled).toBe(false);
  });

  it('maps empty to defaults', () => {
    expect(mapSettingsToSyncForm(undefined)).toEqual(DEFAULT_SYNC_SETTINGS_FORM);
  });

  it('validates ranges', () => {
    expect(validateSyncForm(DEFAULT_SYNC_SETTINGS_FORM).isValid).toBe(true);
    const bad = validateSyncForm({
      ...DEFAULT_SYNC_SETTINGS_FORM,
      requestInterval: 0,
      actorRequestInterval: 1,
    });
    expect(bad.isValid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('applies form into dataSync and actorSync', () => {
    const next = applySyncFormToSettings({} as any, {
      ...DEFAULT_SYNC_SETTINGS_FORM,
      actorEnabled: true,
      wantWatchUrl: 'https://example.com/want',
    });
    expect(next.actorSync?.enabled).toBe(true);
    expect((next.dataSync as any)?.urls?.wantWatch).toBe('https://example.com/want');
  });

  it('does not write back the retired actor auto-sync fields', () => {
    const next = applySyncFormToSettings({} as any, { ...DEFAULT_SYNC_SETTINGS_FORM });
    const actorSync = next.actorSync || {};
    expect(actorSync).not.toHaveProperty('autoSync');
    expect(actorSync).not.toHaveProperty('syncInterval');
    expect(actorSync).not.toHaveProperty('batchSize');
    expect(actorSync).not.toHaveProperty('forceUpdate');
    expect(actorSync.urls || {}).not.toHaveProperty('actorDetail');
  });

  it('treats empty or non-finite number drafts as invalid instead of passing the range check', () => {
    const blank = { ...DEFAULT_SYNC_SETTINGS_FORM, requestInterval: Number.NaN };
    expect(getSyncFormFieldError(blank, 'requestInterval')).toBe('视频同步请求间隔必须在1-60秒之间');
    expect(validateSyncForm(blank).isValid).toBe(false);
    const bad = { ...DEFAULT_SYNC_SETTINGS_FORM, batchSize: Number.NaN };
    expect(getSyncFormFieldError(bad, 'batchSize')).toBe('视频同步批量处理大小必须在10-100之间');
  });

  it('normalizes blank URLs back to defaults on save and keeps the old messages', () => {
    const normalized = normalizeSyncFormForSave({
      ...DEFAULT_SYNC_SETTINGS_FORM,
      wantWatchUrl: '   ',
      watchedVideosUrl: '  https://example.com/watched  ',
      actorCollectionUrl: '',
    });
    expect(normalized.wantWatchUrl).toBe(DEFAULT_SYNC_SETTINGS_FORM.wantWatchUrl);
    expect(normalized.watchedVideosUrl).toBe('https://example.com/watched');
    expect(normalized.actorCollectionUrl).toBe(DEFAULT_SYNC_SETTINGS_FORM.actorCollectionUrl);

    const errors = validateSyncForm({
      ...DEFAULT_SYNC_SETTINGS_FORM,
      actorRequestInterval: 2,
    }).errors;
    expect(errors).toEqual(['演员同步请求间隔必须在3-60秒之间']);
  });

  it('patches only actorSync.enabled for the immediate toggle save', () => {
    const current = {
      actorSync: {
        enabled: false,
        requestInterval: 9,
        maxRetries: 7,
        urls: { collectionActors: 'https://example.com/actors' },
      },
      dataSync: { requestInterval: 5, urls: { wantWatch: 'https://example.com/want' } },
    } as any;
    const next = applyActorEnabledToSettings(current, true);
    expect(next.actorSync.enabled).toBe(true);
    expect(next.actorSync.requestInterval).toBe(9);
    expect(next.actorSync.maxRetries).toBe(7);
    expect(next.actorSync.urls.collectionActors).toBe('https://example.com/actors');
    expect(next.dataSync).toEqual(current.dataSync);
  });
});
