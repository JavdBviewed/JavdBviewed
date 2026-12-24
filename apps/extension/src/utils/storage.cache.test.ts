/**
 * @vitest-environment node
 * @file storage.cache.test.ts
 * @description 设置同步快照缓存：getSettings 成功后可同步读取，saveSettings 成功后同步更新
 * @module utils
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
}));

vi.mock('../platform/storage/chromeStorage', () => {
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

vi.mock('./logController', () => ({
  log: {
    storage: () => undefined,
    debug: () => undefined,
  },
}));

describe('设置同步快照缓存', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.store.clear();
  });

  it('getSettings 成功后可从同步快照读取，saveSettings 成功后快照同步更新', async () => {
    const { STORAGE_KEYS } = await import('./config');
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

    const storage = await import('./storage');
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
});
