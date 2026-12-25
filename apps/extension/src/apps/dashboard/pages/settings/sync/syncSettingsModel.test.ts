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

  it('only carries sync parameters and the actor toggle, never sync URLs', () => {
    expect(Object.keys(DEFAULT_SYNC_SETTINGS_FORM).sort()).toEqual([
      'actorEnabled',
      'actorMaxRetries',
      'actorRequestInterval',
      'batchSize',
      'maxRetries',
      'requestInterval',
    ]);
    const mapped = mapSettingsToSyncForm({
      dataSync: {
        requestInterval: 8,
        urls: { wantWatch: 'https://example.com/want' },
      },
      actorSync: {
        enabled: true,
        urls: { collectionActors: 'https://example.com/actors' },
      },
    } as any);
    expect(mapped.requestInterval).toBe(8);
    expect(mapped.actorEnabled).toBe(true);
    expect(mapped).not.toHaveProperty('wantWatchUrl');
    expect(mapped).not.toHaveProperty('watchedVideosUrl');
    expect(mapped).not.toHaveProperty('actorCollectionUrl');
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

  it('applies sync parameters and leaves stored sync URLs untouched', () => {
    const current = {
      dataSync: {
        requestInterval: 9,
        urls: {
          wantWatch: 'https://example.com/want',
          watchedVideos: 'https://example.com/watched',
        },
      },
      actorSync: {
        enabled: false,
        urls: { collectionActors: 'https://example.com/actors' },
      },
    } as any;
    const next = applySyncFormToSettings(current, {
      ...DEFAULT_SYNC_SETTINGS_FORM,
      requestInterval: 5,
      batchSize: 30,
      maxRetries: 4,
      actorEnabled: true,
      actorRequestInterval: 6,
      actorMaxRetries: 5,
    });
    expect(next.dataSync.requestInterval).toBe(5);
    expect(next.dataSync.batchSize).toBe(30);
    expect(next.dataSync.maxRetries).toBe(4);
    expect(next.actorSync.requestInterval).toBe(6);
    expect(next.actorSync.maxRetries).toBe(5);
    expect(next.actorSync?.enabled).toBe(true);
    expect(next.dataSync.urls).toEqual(current.dataSync.urls);
    expect(next.actorSync.urls).toEqual(current.actorSync.urls);
  });

  it('does not create sync URL containers when the stored settings have none', () => {
    const next = applySyncFormToSettings({} as any, { ...DEFAULT_SYNC_SETTINGS_FORM });
    expect(next.dataSync.urls).toBeUndefined();
    expect(next.actorSync.urls).toBeUndefined();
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

  it('keeps the old range messages', () => {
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
