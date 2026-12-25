/**
 * @file syncSettingsStore.test.ts
 * @description 同步设置存储读写：基于最新设置合并、演员开关只改 enabled、校验失败不落盘
 * @module apps/dashboard/pages/settings/sync
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(async () => {}),
  getCachedSettingsSnapshot: vi.fn(),
}));

vi.mock('../../../../../utils/storage', () => ({
  getSettings: mocks.getSettings,
  saveSettings: mocks.saveSettings,
  getCachedSettingsSnapshot: mocks.getCachedSettingsSnapshot,
}));

vi.mock('../../../../../dashboard/state', () => ({
  STATE: { settings: {} },
}));

import {
  readCachedSyncSettingsForm,
  saveActorSyncEnabled,
  saveSyncSettingsForm,
} from './syncSettingsStore';
import { DEFAULT_SYNC_SETTINGS_FORM } from './syncSettingsModel';

function currentSettings() {
  return {
    theme: 'dark',
    dataSync: {
      requestInterval: 9,
      batchSize: 30,
      maxRetries: 4,
      urls: {
        wantWatch: 'https://example.com/old-want',
        watchedVideos: 'https://example.com/old-watched',
        collectionActors: 'https://example.com/old-actors',
      },
    },
    actorSync: {
      enabled: true,
      requestInterval: 6,
      maxRetries: 5,
      urls: { collectionActors: 'https://example.com/old-actors' },
    },
  };
}

beforeEach(() => {
  mocks.getSettings.mockReset();
  mocks.saveSettings.mockClear();
  mocks.getCachedSettingsSnapshot.mockReset();
});

describe('syncSettingsStore', () => {
  it('reads the cached local settings synchronously and falls back to defaults', () => {
    mocks.getCachedSettingsSnapshot.mockReturnValueOnce(null);
    expect(readCachedSyncSettingsForm()).toEqual(DEFAULT_SYNC_SETTINGS_FORM);

    mocks.getCachedSettingsSnapshot.mockReturnValueOnce({
      dataSync: { requestInterval: 7, urls: { wantWatch: 'https://example.com/want' } },
      actorSync: { enabled: true },
    });
    const form = readCachedSyncSettingsForm();
    expect(form.requestInterval).toBe(7);
    expect(form.actorEnabled).toBe(true);
    expect(form).not.toHaveProperty('wantWatchUrl');
    expect(form).not.toHaveProperty('actorCollectionUrl');
  });

  it('merges the edited form onto fresh stored settings and keeps the stored actor toggle', async () => {
    mocks.getSettings.mockResolvedValueOnce(currentSettings());
    const saved = await saveSyncSettingsForm({
      ...DEFAULT_SYNC_SETTINGS_FORM,
      requestInterval: 5,
      batchSize: 25,
      actorEnabled: false,
    });

    expect(mocks.saveSettings).toHaveBeenCalledTimes(1);
    const stored = mocks.saveSettings.mock.calls[0][0];
    expect(stored.theme).toBe('dark');
    expect(stored.dataSync.requestInterval).toBe(5);
    expect(stored.dataSync.batchSize).toBe(25);
    // 地址由程序内置，表单保存不得覆盖或清空存储里的地址字段
    expect(stored.dataSync.urls).toEqual(currentSettings().dataSync.urls);
    expect(stored.actorSync.urls).toEqual(currentSettings().actorSync.urls);
    // 开关有独立的即时保存入口：表单保存不得拿草稿里的开关覆盖存储里的当前值
    expect(stored.actorSync.enabled).toBe(true);
    expect(saved.actorEnabled).toBe(true);
    expect(saved.requestInterval).toBe(5);
    expect(saved).not.toHaveProperty('wantWatchUrl');
  });

  it('rejects an invalid form without writing settings', async () => {
    await expect(
      saveSyncSettingsForm({ ...DEFAULT_SYNC_SETTINGS_FORM, batchSize: 5 }),
    ).rejects.toThrow('视频同步批量处理大小必须在10-100之间');
    expect(mocks.saveSettings).not.toHaveBeenCalled();
  });

  it('saves the actor toggle by changing only actorSync.enabled', async () => {
    mocks.getSettings.mockResolvedValueOnce(currentSettings());
    const actual = await saveActorSyncEnabled(false);
    expect(actual).toBe(false);
    const stored = mocks.saveSettings.mock.calls[0][0];
    expect(stored.actorSync.enabled).toBe(false);
    expect(stored.actorSync.requestInterval).toBe(6);
    expect(stored.actorSync.urls.collectionActors).toBe('https://example.com/old-actors');
    expect(stored.dataSync).toEqual(currentSettings().dataSync);
  });
});
