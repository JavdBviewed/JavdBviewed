/**
 * @vitest-environment node
 * @file storage.cache.test.ts
 * @description 设置同步快照缓存：getSettings 成功后可同步读取，saveSettings 成功后同步更新
 * @module utils
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  logEntries: [] as Array<{ level: string; message: string; data?: unknown }>,
}));

vi.mock('../apps/extension/src/platform/storage/chromeStorage', () => {
  const adapter = {
    getValue: async (key: string, defaultValue: unknown) => {
      if (!mocks.store.has(key)) return defaultValue;
      return structuredClone(mocks.store.get(key));
    },
    setValue: async (key: string, value: unknown) => {
      mocks.store.set(key, structuredClone(value));
    },
    setValues: async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) {
        mocks.store.set(key, structuredClone(value));
      }
    },
    removeKeys: async (keys: string[]) => {
      for (const key of keys) mocks.store.delete(key);
    },
    getAllKeys: async () => Array.from(mocks.store.keys()),
  };
  return {
    createChromeStorage: () => adapter,
    defaultChromeStorage: adapter,
    getValue: adapter.getValue,
    setValue: adapter.setValue,
  };
});

vi.mock('../apps/extension/src/utils/logController', () => ({
  log: {
    storage: () => undefined,
    debug: () => undefined,
  },
}));

vi.mock('../apps/extension/src/platform/logging/logCenter', () => ({
  recordLogCenter: (level: string, message: string, data?: unknown) => {
    mocks.logEntries.push({ level, message, data });
  },
}));

describe('设置同步快照缓存', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.store.clear();
    mocks.logEntries.length = 0;
  });

  it('getSettings 成功后可从同步快照读取，saveSettings 成功后快照同步更新', async () => {
    const { STORAGE_KEYS } = await import('../apps/extension/src/utils/config');
    mocks.store.set(STORAGE_KEYS.SETTINGS, {
      webdav: {
        enabled: true,
        configs: [
          {
            id: 'cfg-1',
            name: '本地配置',
            url: 'https://dav.example.com/dav/',
            username: 'alice',
            password: 'pw',
            provider: 'custom',
            updatedAt: 1,
            lastSync: null,
          },
        ],
        activeConfigId: 'cfg-1',
      },
    });

    const storage = await import('../apps/extension/src/utils/storage');
    expect(storage.getCachedSettingsSnapshot()).toBeNull();

    const loaded = await storage.getSettings();
    expect(loaded.webdav.enabled).toBe(true);
    expect(loaded.webdav.configs?.[0]?.name).toBe('本地配置');
    expect(storage.getCachedSettingsSnapshot()).toBe(loaded);

    const next = {
      ...loaded,
      webdav: {
        ...loaded.webdav,
        enabled: false,
      },
    };
    await storage.saveSettings(next);
    expect(storage.getCachedSettingsSnapshot()).toBe(next);
  });

  it('后台只刷新 lastSync / knownDevices 时不写本机改动标记，也不产生字段时间戳', async () => {
    const { STORAGE_KEYS } = await import('../apps/extension/src/utils/config');
    const { LOCAL_SETTINGS_CHANGED_AT_KEY } = await import('../apps/extension/src/shared/localSettingsChange');
    const { SETTINGS_FIELD_STAMPS_KEY, readSettingsFieldStamps } = await import('../apps/extension/src/shared/settingsFieldSync');
    const raw = {
      webdav: { enabled: true, url: 'https://dav.example', lastSync: 'old' },
      display: { theme: 'light' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    mocks.store.set(STORAGE_KEYS.SETTINGS, raw);
    mocks.store.set(LOCAL_SETTINGS_CHANGED_AT_KEY, 777);
    const storage = await import('../apps/extension/src/utils/storage');
    await storage.saveSettings({
      ...raw,
      webdav: { ...raw.webdav, lastSync: 'new' },
      knownDevices: [{ clientId: 'c1' }],
    } as any);
    const saved = mocks.store.get(STORAGE_KEYS.SETTINGS) as Record<string, unknown>;
    expect((saved.webdav as { lastSync: string }).lastSync).toBe('new');
    expect(readSettingsFieldStamps(saved)).toEqual({ webdav: 1000 });
    expect(mocks.store.get(LOCAL_SETTINGS_CHANGED_AT_KEY)).toBe(777);
    expect(mocks.logEntries).toEqual([]);
  });

  it('真实修改 WebDAV 字段时写时间戳与本机改动标记，并留下字段级保存日志', async () => {
    const { STORAGE_KEYS } = await import('../apps/extension/src/utils/config');
    const { LOCAL_SETTINGS_CHANGED_AT_KEY } = await import('../apps/extension/src/shared/localSettingsChange');
    const { SETTINGS_FIELD_STAMPS_KEY, readSettingsFieldStamps } = await import('../apps/extension/src/shared/settingsFieldSync');
    const raw = {
      webdav: { enabled: true, url: 'https://old.example', lastSync: 'old' },
      display: { theme: 'light' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    };
    mocks.store.set(STORAGE_KEYS.SETTINGS, raw);
    const startedAt = Date.now();
    const storage = await import('../apps/extension/src/utils/storage');
    await storage.saveSettings({
      ...raw,
      webdav: { ...raw.webdav, url: 'https://new.example' },
    } as any);
    const saved = mocks.store.get(STORAGE_KEYS.SETTINGS) as Record<string, unknown>;
    const changedAt = mocks.store.get(LOCAL_SETTINGS_CHANGED_AT_KEY) as number;
    expect(changedAt).toBeGreaterThanOrEqual(startedAt);
    expect(readSettingsFieldStamps(saved)).toEqual({ webdav: changedAt });
    expect(mocks.logEntries).toContainEqual({
      level: 'INFO',
      message: '[SYNC] 本地设置已保存',
      data: {
        savedAt: changedAt,
        stampedKeys: ['webdav'],
        protectedStaleKeys: [],
        marksPendingLocalChange: true,
        stampTrace: [{ field: 'webdav', previousStamp: 1000, callerStamp: 1000, resultStamp: changedAt }],
      },
    });
  });
});
