/**
 * @file actorPenetrationSyncGuard.test.ts
 * @description 演员穿透关闭后 Cloud 拉取旧设置不得重新开启
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock, setChromeStorage } from '../setup/chrome';
import { STORAGE_KEYS } from '../../apps/extension/src/utils/config';
import type { SyncEntity } from '@javdb/sync-protocol';

function settingsEntity(value: Record<string, unknown>, updatedAt = 1): SyncEntity {
  return {
    type: 'storage_item',
    id: STORAGE_KEYS.SETTINGS,
    revision: 1,
    updatedAt,
    payload: { key: STORAGE_KEYS.SETTINGS, value },
  };
}

describe('演员穿透本机关闭值不被云端旧设置覆盖', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.resetModules();
  });

  it('本机刚保存关闭、尚未入队推送时，applyRemote 的云端旧 true 不得覆盖本地 false', async () => {
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: {
        listEnhancement: { enableActorPenetration: false },
        emby: { mediaServers: [{ id: 'local-srv', name: 'Local', updatedAt: 1 }] },
      },
      cloud_sync_local_settings_changed_at_v1: Date.now(),
      cloud_sync_pending_v1: [],
      cloud_sync_pending_delta_v1: {},
    });
    const { createExtensionEntityStore } = await import(
      '../../apps/extension/src/features/cloudSync/extensionEntityStore'
    );
    await createExtensionEntityStore().applyRemote([
      settingsEntity({
        listEnhancement: { enableActorPenetration: true },
        remoteOnly: { keep: true },
        emby: { mediaServers: [{ id: 'remote-srv', name: 'Remote', updatedAt: 1 }] },
      }),
    ]);
    const stored = getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as {
      listEnhancement?: { enableActorPenetration?: boolean };
      remoteOnly?: { keep?: boolean };
      emby?: { mediaServers?: Array<{ id?: string }> };
    };
    expect(stored.listEnhancement?.enableActorPenetration).toBe(false);
    // 远端新增的本机没有的顶层键与 emby 并集仍正常保留（不破坏跨设备设置同步）
    expect(stored.remoteOnly).toEqual({ keep: true });
    expect(stored.emby?.mediaServers?.map((server) => server.id).sort()).toEqual(['local-srv', 'remote-srv']);
  });

  it('无本机未推送改动时，云端设置照常应用（跨设备设置同步不回退）', async () => {
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: { listEnhancement: { enableActorPenetration: false } },
      cloud_sync_pending_v1: [],
      cloud_sync_pending_delta_v1: {},
    });
    const { createExtensionEntityStore } = await import(
      '../../apps/extension/src/features/cloudSync/extensionEntityStore'
    );
    await createExtensionEntityStore().applyRemote([
      settingsEntity({ listEnhancement: { enableActorPenetration: true } }),
    ]);
    const stored = getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS] as {
      listEnhancement?: { enableActorPenetration?: boolean };
    };
    expect(stored.listEnhancement?.enableActorPenetration).toBe(true);
  });

  it('saveSettings 把 settings 与本地修改标记同批写入', async () => {
    setChromeStorage({ [STORAGE_KEYS.SETTINGS]: { listEnhancement: { enableActorPenetration: true } } });
    const { saveSettings } = await import('../../apps/extension/src/utils/storage');
    const { readLocalSettingsChangedAt, LOCAL_SETTINGS_CHANGED_AT_KEY } = await import(
      '../../apps/extension/src/shared/localSettingsChange'
    );
    await saveSettings({ listEnhancement: { enableActorPenetration: false } } as never);
    const snapshot = getChromeStorageSnapshot();
    expect(snapshot[STORAGE_KEYS.SETTINGS].listEnhancement.enableActorPenetration).toBe(false);
    expect(snapshot[LOCAL_SETTINGS_CHANGED_AT_KEY]).toEqual(expect.any(Number));
    expect(await readLocalSettingsChangedAt()).toBe(snapshot[LOCAL_SETTINGS_CHANGED_AT_KEY]);
  });

  it('重载后 pending 为空但有游标时，本地未推送设置会被重新补入队列（含关闭值）', async () => {
    const marker = Date.now();
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: { listEnhancement: { enableActorPenetration: false } },
      cloud_sync_local_settings_changed_at_v1: marker,
      cloud_sync_pending_v1: [],
      cloud_sync_pending_delta_v1: {},
      cloud_sync_session_v1: { accessToken: 'access', refreshToken: 'refresh', userId: 'u', deviceId: 'd', savedAt: marker },
    });
    const { enqueueUnsyncedLocalSettings } = await import(
      '../../apps/extension/src/features/cloudSync/localSettingsChangeGuard'
    );
    const sentUpdatedAt = await enqueueUnsyncedLocalSettings(marker + 10);
    expect(sentUpdatedAt).toBe(marker + 10);
    const snapshot = getChromeStorageSnapshot();
    const delta = snapshot.cloud_sync_pending_delta_v1 as Record<string, SyncEntity>;
    const entity = Object.values(delta).find(
      (item) => item.type === 'storage_item' && item.id === STORAGE_KEYS.SETTINGS,
    );
    expect(entity?.updatedAt).toBe(marker + 10);
    expect(
      (entity?.payload as { value?: { listEnhancement?: { enableActorPenetration?: boolean } } })
        ?.value?.listEnhancement?.enableActorPenetration,
    ).toBe(false);
  });

  it('settings 推送成功后清除标记；被拒绝或同步期间又保存时保留标记', async () => {
    const marker = Date.now();
    setChromeStorage({ cloud_sync_local_settings_changed_at_v1: marker });
    const { clearLocalSettingsChangeAfterPush } = await import(
      '../../apps/extension/src/features/cloudSync/localSettingsChangeGuard'
    );
    const { readLocalSettingsChangedAt } = await import(
      '../../apps/extension/src/shared/localSettingsChange'
    );
    const accepted = [
      { type: 'storage_item', id: STORAGE_KEYS.SETTINGS, status: 'merged' },
    ] as never;
    const rejected = [
      { type: 'storage_item', id: STORAGE_KEYS.SETTINGS, status: 'rejected' },
    ] as never;

    await clearLocalSettingsChangeAfterPush(rejected, marker + 10);
    expect(await readLocalSettingsChangedAt()).toBe(marker);

    await clearLocalSettingsChangeAfterPush(accepted, marker - 1);
    expect(await readLocalSettingsChangedAt()).toBe(marker);

    await clearLocalSettingsChangeAfterPush(accepted, marker + 10);
    expect(await readLocalSettingsChangedAt()).toBeUndefined();
  });
});
