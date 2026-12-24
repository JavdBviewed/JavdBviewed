/**
 * @file settingsFieldSyncGuard.test.ts
 * @description settings 字段级时间戳：较新本地设置不被较旧云端快照覆盖，且较旧本地字段不反向覆盖云端
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncEntity } from '@javdb/sync-protocol';
import { getChromeStorageSnapshot, resetChromeMock, setChromeStorage } from '../setup/chrome';
import { STORAGE_KEYS } from '../../apps/extension/src/utils/config';
import {
  LOCAL_SETTINGS_CHANGED_AT_KEY,
} from '../../apps/extension/src/shared/localSettingsChange';
import {
  SETTINGS_FIELD_STAMPS_KEY,
} from '../../apps/extension/src/shared/settingsFieldSync';
import type { ExtensionSettings } from '../../apps/extension/src/types';

const PENDING_KEY = 'cloud_sync_pending_v1';
const PENDING_DELTA_KEY = 'cloud_sync_pending_delta_v1';
const SESSION_KEY = 'cloud_sync_session_v1';

function webdavSettings(url: string, activeConfigId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    webdav: {
      enabled: true,
      autoSync: true,
      url,
      activeConfigId,
      configs: [{ id: activeConfigId, name: activeConfigId, url, username: 'u', password: 'p' }],
    },
    display: { theme: 'light' },
    ...extra,
  };
}

function settingsEntity(value: Record<string, unknown>, updatedAt: number): SyncEntity {
  return {
    type: 'storage_item',
    id: STORAGE_KEYS.SETTINGS,
    revision: 1,
    updatedAt,
    payload: { key: STORAGE_KEYS.SETTINGS, value },
  };
}

async function removeLocalKey(key: string): Promise<void> {
  await new Promise<void>((resolve) => {
    chrome.storage.local.remove([key], () => resolve());
  });
}

function pendingSettingsEntity(): SyncEntity | undefined {
  const snapshot = getChromeStorageSnapshot();
  const delta = snapshot[PENDING_DELTA_KEY] as Record<string, SyncEntity> | undefined;
  return delta ? Object.values(delta).find((item) => item.type === 'storage_item' && item.id === STORAGE_KEYS.SETTINGS) : undefined;
}

async function applyRemoteSettings(value: Record<string, unknown>, updatedAt: number): Promise<void> {
  const { createExtensionEntityStore } = await import(
    '../../apps/extension/src/features/cloudSync/extensionEntityStore'
  );
  await createExtensionEntityStore().applyRemote([settingsEntity(value, updatedAt)]);
}

describe('settings 字段级时间戳同步保护', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.resetModules();
  });

  it('saveSettings 给变化的 WebDAV 字段打时间戳并写入未推送标记', async () => {
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: webdavSettings('https://old.example/dav/', 'old'),
    });
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    await saveSettings(webdavSettings('https://new.example/dav/', 'new') as unknown as ExtensionSettings);
    const snapshot = getChromeStorageSnapshot();
    const stored = snapshot[STORAGE_KEYS.SETTINGS] as Record<string, unknown>;
    const stamps = stored[SETTINGS_FIELD_STAMPS_KEY] as Record<string, number>;
    expect(stamps.webdav).toBeGreaterThan(0);
    expect(stamps.display).toBeUndefined();
    expect(snapshot[LOCAL_SETTINGS_CHANGED_AT_KEY]).toBeGreaterThan(0);
  });

  it('本机较新的 WebDAV 配置与首选备份端不被云端旧快照覆盖，并把本机设置重新补入队列', async () => {
    setChromeStorage({
      [SESSION_KEY]: { accessToken: 'a', refreshToken: 'b', userId: 'u', deviceId: 'd', savedAt: 0 },
      [PENDING_KEY]: [],
      [PENDING_DELTA_KEY]: {},
    });
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    const local = webdavSettings('https://new.example/dav/', 'new');
    await saveSettings(local as unknown as ExtensionSettings);
    const localStamps = (getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as Record<string, unknown>)[SETTINGS_FIELD_STAMPS_KEY] as Record<string, number>;
    // 模拟本机修改已成功推送（未推送标记已清），随后另一台旧设备把旧整包推上云
    await removeLocalKey(LOCAL_SETTINGS_CHANGED_AT_KEY);
    const remote = webdavSettings('https://old.example/dav/', 'old');
    remote[SETTINGS_FIELD_STAMPS_KEY] = { webdav: localStamps.webdav - 1000 };
    await applyRemoteSettings(remote, localStamps.webdav + 5000);

    const stored = getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any;
    expect(stored.webdav.url).toBe('https://new.example/dav/');
    expect(stored.webdav.activeConfigId).toBe('new');
    expect(stored.webdav.configs).toEqual([
      expect.objectContaining({ id: 'new', url: 'https://new.example/dav/' }),
    ]);
    const repair = pendingSettingsEntity();
    expect(repair?.payload).toMatchObject({
      key: STORAGE_KEYS.SETTINGS,
      value: expect.objectContaining({
        webdav: expect.objectContaining({ url: 'https://new.example/dav/', activeConfigId: 'new' }),
      }),
    });
  });

  it('另一台设备更新的字段时间戳可以正常同步到本机', async () => {
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    await saveSettings(webdavSettings('https://local.example/dav/', 'local') as unknown as ExtensionSettings);
    const localStamps = (getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as Record<string, unknown>)[SETTINGS_FIELD_STAMPS_KEY] as Record<string, number>;
    await removeLocalKey(LOCAL_SETTINGS_CHANGED_AT_KEY);
    const remote = webdavSettings('https://remote.example/dav/', 'remote');
    remote[SETTINGS_FIELD_STAMPS_KEY] = { webdav: localStamps.webdav + 1000 };
    await applyRemoteSettings(remote, localStamps.webdav + 1000);

    const stored = getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any;
    expect(stored.webdav.url).toBe('https://remote.example/dav/');
    expect(stored.webdav.activeConfigId).toBe('remote');
  });

  it('旧版远端没有字段时间戳时按实体时间更新较旧的本机值', async () => {
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    await saveSettings(webdavSettings('https://local.example/dav/', 'local') as unknown as ExtensionSettings);
    const localStamp = ((getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as Record<string, unknown>)[SETTINGS_FIELD_STAMPS_KEY] as Record<string, number>).webdav;
    await removeLocalKey(LOCAL_SETTINGS_CHANGED_AT_KEY);
    await applyRemoteSettings(webdavSettings('https://legacy.example/dav/', 'legacy'), localStamp + 1000);
    expect((getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any).webdav.url).toBe('https://legacy.example/dav/');
  });

  it('整包保存只改其他设置项时，不会用旧快照覆盖存储里更晚的 WebDAV 字段', async () => {
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    const current = webdavSettings('https://new.example/dav/', 'new', {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 2000, display: 1000 },
    });
    setChromeStorage({ [STORAGE_KEYS.SETTINGS]: current });
    const staleSnapshot = webdavSettings('https://old.example/dav/', 'old', {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000, display: 1000 },
    });
    const edited = { ...staleSnapshot, display: { theme: 'dark' } };
    await saveSettings(edited as unknown as ExtensionSettings);
    const stored = getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any;
    expect(stored.webdav.url).toBe('https://new.example/dav/');
    expect(stored.display).toEqual({ theme: 'dark' });
  });

  it('WebDAV 恢复导入会丢掉备份里的旧时间戳，显式恢复仍按导入值生效', async () => {
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    const current = webdavSettings('https://new.example/dav/', 'new', {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 9000 },
    });
    setChromeStorage({ [STORAGE_KEYS.SETTINGS]: current });
    const { sanitizeImportedSettings } = await import(
      '../../apps/extension/src/features/webdavSync/application/importSanitizer'
    );
    const backup = webdavSettings('https://backup.example/dav/', 'backup', {
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: 1000 },
    });
    const sanitized = sanitizeImportedSettings(backup, current) as Record<string, unknown>;
    expect(sanitized[SETTINGS_FIELD_STAMPS_KEY]).toBeUndefined();
    await saveSettings(sanitized as unknown as ExtensionSettings);
    expect((getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any).webdav.url).toBe('https://backup.example/dav/');
  });

  it('旧 preference 实体的时间早于本机字段时间戳时，不覆盖本机设置', async () => {
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: {
        display: { theme: 'dark' },
        [SETTINGS_FIELD_STAMPS_KEY]: { display: 5000 },
      },
      [PENDING_KEY]: [],
      [PENDING_DELTA_KEY]: {},
    });
    const { createExtensionEntityStore } = await import(
      '../../apps/extension/src/features/cloudSync/extensionEntityStore'
    );
    await createExtensionEntityStore().applyRemote([
      {
        type: 'preference',
        id: 'display',
        revision: 1,
        updatedAt: 2000,
        payload: { key: 'display', value: { theme: 'light' } },
      },
    ]);
    expect((getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any).display).toEqual({ theme: 'dark' });

    await createExtensionEntityStore().applyRemote([
      {
        type: 'preference',
        id: 'display',
        revision: 1,
        updatedAt: 9000,
        payload: { key: 'display', value: { theme: 'light' } },
      },
    ]);
    expect((getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as any).display).toEqual({ theme: 'light' });
  });
});
