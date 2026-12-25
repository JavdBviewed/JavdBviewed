/**
 * @file extensionEntityStore.settingsAudit.test.ts
 * @description 云端设置拉取：字段裁决留痕、本机较新字段补入上行队列、日志不带设置值
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  values: {} as Record<string, any>,
  log: vi.fn(),
  upsertCloudPending: vi.fn(async () => true),
}));

vi.mock('../../utils/storage', () => ({
  getValue: async (key: string, fallback: unknown) => structuredClone(mocks.values[key] ?? fallback),
  setValue: async (key: string, value: unknown) => { mocks.values[key] = structuredClone(value); },
  getSettings: async () => structuredClone(mocks.values.settings ?? {}),
}));

vi.mock('./chromePendingStore', () => ({
  clearCloudPending: vi.fn(async () => undefined),
  ensureInitialPending: vi.fn(async () => 0),
  listCloudPending: vi.fn(async () => []),
  refreshCloudPendingWatchedFields: vi.fn(async () => 0),
  upsertCloudPending: mocks.upsertCloudPending,
}));

vi.mock('../../platform/logging/logCenter', () => ({
  recordLogCenter: mocks.log,
  describeLogError: (error: unknown) => error instanceof Error ? error.message : String(error),
}));

import { createExtensionEntityStore } from './extensionEntityStore';
import { LOCAL_SETTINGS_CHANGED_AT_KEY } from '../../shared/localSettingsChange';
import { SETTINGS_FIELD_STAMPS_KEY, readSettingsFieldStamps } from '../../shared/settingsFieldSync';

const SETTINGS_KEY = 'settings';

function localWebdav(url: string, stamp: number): Record<string, unknown> {
  return {
    [SETTINGS_KEY]: {
      webdav: { url, activeConfigId: 'a', configs: [{ id: 'a', url, password: 'top-secret-password' }] },
      display: { theme: 'light' },
      [SETTINGS_FIELD_STAMPS_KEY]: { webdav: stamp },
    },
  };
}

function remoteSettings(url: string, stamp: number): Record<string, unknown> {
  return {
    webdav: { url, activeConfigId: 'a', configs: [{ id: 'a', url, password: 'remote-secret-password' }] },
    display: { theme: 'light' },
    [SETTINGS_FIELD_STAMPS_KEY]: { webdav: stamp },
  };
}

function settingsEntity(value: Record<string, unknown>, updatedAt: number) {
  return {
    type: 'storage_item' as const,
    id: 'settings',
    payload: { key: 'settings', value },
    updatedAt,
    revision: 3,
  };
}

function logsNamed(message: string): Array<Record<string, any>> {
  return mocks.log.mock.calls
    .filter((call) => call[0] === 'INFO' && call[1] === message)
    .map((call) => call[2] as Record<string, any>);
}

beforeEach(() => {
  for (const key of Object.keys(mocks.values)) delete mocks.values[key];
  mocks.values[SETTINGS_KEY] = localWebdav('https://new.example/dav', 2000)[SETTINGS_KEY];
  mocks.log.mockClear();
  mocks.upsertCloudPending.mockClear();
  const changedMarkers: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    runtime: {},
    storage: {
      local: {
        get: (keys: string[], cb: (value: unknown) => void) => {
          cb(Object.fromEntries(keys.map((key) => [key, changedMarkers[key]])));
        },
        set: (data: Record<string, unknown>, cb?: () => void) => {
          Object.assign(changedMarkers, structuredClone(data));
          cb?.();
        },
      },
    },
  });
});

describe('cloud settings pull audit', () => {
  it('本机字段更新：保留本机 WebDAV、补入修复队列，并以字段名/时间戳留痕且不记录设置值', async () => {
    await createExtensionEntityStore().applyRemote([settingsEntity(remoteSettings('https://old.example/dav', 1000), 9000)]);

    const saved = mocks.values[SETTINGS_KEY] as Record<string, any>;
    expect(saved.webdav.url).toBe('https://new.example/dav');
    expect(readSettingsFieldStamps(saved)).toEqual({ webdav: 2000 });

    expect(mocks.upsertCloudPending).toHaveBeenCalledTimes(1);
    const repair = mocks.upsertCloudPending.mock.calls[0][0] as Array<Record<string, any>>;
    expect(repair[0].type).toBe('storage_item');
    expect(repair[0].id).toBe('settings');
    expect(repair[0].payload.value.webdav.url).toBe('https://new.example/dav');

    const mergeLogs = logsNamed('[SYNC] 云端设置字段合并');
    expect(mergeLogs).toHaveLength(1);
    expect(mergeLogs[0]).toMatchObject({
      remoteUpdatedAt: 9000,
      remoteRevision: 3,
      pendingLocal: false,
      remoteAppliedKeys: [],
      localKeptKeys: ['webdav'],
      decisions: [
        { field: 'webdav', winner: 'local', reason: 'local-stamp-newer', localStamp: 2000, remoteStamp: 1000 },
      ],
    });
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('https://new.example');
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('top-secret-password');
    expect(logsNamed('[SYNC] 本机较新设置已补入上行队列修复云端')).toEqual([
      {
        trigger: 'field-merge',
        fields: ['webdav'],
        fieldStamps: { webdav: 2000 },
        entityUpdatedAt: expect.any(Number),
      },
    ]);
  });

  it('云端字段确实更新：落盘并记录被远端替换的字段与判定依据，不触发修复入队', async () => {
    const store = localWebdav('https://old.example/dav', 1000);
    mocks.values[SETTINGS_KEY] = store[SETTINGS_KEY];

    await createExtensionEntityStore().applyRemote([settingsEntity(remoteSettings('https://newer.example/dav', 3000), 3000)]);

    const saved = mocks.values[SETTINGS_KEY] as Record<string, any>;
    expect(saved.webdav.url).toBe('https://newer.example/dav');
    expect(readSettingsFieldStamps(saved)).toEqual({ webdav: 3000 });
    expect(mocks.upsertCloudPending).not.toHaveBeenCalled();
    expect(logsNamed('[SYNC] 云端设置字段合并')).toEqual([
      expect.objectContaining({
        remoteUpdatedAt: 3000,
        pendingLocal: false,
        remoteAppliedKeys: ['webdav'],
        localKeptKeys: [],
        decisions: [
          { field: 'webdav', winner: 'remote', reason: 'remote-stamp-newer', localStamp: 1000, remoteStamp: 3000 },
        ],
      }),
    ]);
    expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('https://newer.example');
  });

  it('本机有 pending 但字段戳更旧：采用云端带戳新值，日志同时标出 pendingLocal 与字段裁决', async () => {
    const store = localWebdav('https://old-local.example/dav', 1000);
    mocks.values[SETTINGS_KEY] = store[SETTINGS_KEY];
    (globalThis as any).chrome.storage.local.get = (keys: string[], cb: (value: unknown) => void) => {
      cb(Object.fromEntries(keys.map((key) => [key, key === LOCAL_SETTINGS_CHANGED_AT_KEY ? 1500 : undefined])));
    };

    await createExtensionEntityStore().applyRemote([settingsEntity(remoteSettings('https://remote-newer.example/dav', 3000), 3000)]);

    const saved = mocks.values[SETTINGS_KEY] as Record<string, any>;
    expect(saved.webdav.url).toBe('https://remote-newer.example/dav');
    expect(mocks.upsertCloudPending).not.toHaveBeenCalled();
    expect(logsNamed('[SYNC] 云端设置字段合并')).toEqual([
      expect.objectContaining({
        pendingLocal: true,
        remoteAppliedKeys: ['webdav'],
        localKeptKeys: [],
        decisions: [
          { field: 'webdav', winner: 'remote', reason: 'remote-stamp-newer', localStamp: 1000, remoteStamp: 3000 },
        ],
      }),
    ]);
  });

  it('旧 preference 实体缺少 updatedAt 时，也不能覆盖本机已打戳的更新字段', async () => {
    const store = localWebdav('https://same.example/dav', 1000);
    (store[SETTINGS_KEY] as Record<string, unknown>).display = { theme: 'light' };
    (store[SETTINGS_KEY] as Record<string, unknown>)[SETTINGS_FIELD_STAMPS_KEY] = { webdav: 1000, display: 2000 };
    mocks.values[SETTINGS_KEY] = store[SETTINGS_KEY];

    await createExtensionEntityStore().applyRemote([{
      type: 'preference',
      id: 'display',
      payload: { key: 'display', value: { theme: 'dark' } },
      updatedAt: 0,
      revision: 1,
    }]);

    const saved = mocks.values[SETTINGS_KEY] as Record<string, any>;
    expect(saved.display).toEqual({ theme: 'light' });
    expect(logsNamed('[SYNC] 旧设置偏好拉取跳过：本机字段更新')).toEqual([
      { field: 'display', localStamp: 2000, incomingStamp: 0 },
    ]);
  });

  it('本机 pending 且字段戳确实更新：保留本机并补入修复实体', async () => {
    const store = localWebdav('https://newer-local.example/dav', 2000);
    mocks.values[SETTINGS_KEY] = store[SETTINGS_KEY];
    (globalThis as any).chrome.storage.local.get = (keys: string[], cb: (value: unknown) => void) => {
      cb(Object.fromEntries(keys.map((key) => [key, key === LOCAL_SETTINGS_CHANGED_AT_KEY ? 1800 : undefined])));
    };

    await createExtensionEntityStore().applyRemote([settingsEntity(remoteSettings('https://older-remote.example/dav', 1000), 9000)]);

    const saved = mocks.values[SETTINGS_KEY] as Record<string, any>;
    expect(saved.webdav.url).toBe('https://newer-local.example/dav');
    expect(mocks.upsertCloudPending).toHaveBeenCalledTimes(1);
    expect(logsNamed('[SYNC] 云端设置字段合并')).toEqual([
      expect.objectContaining({
        pendingLocal: true,
        remoteAppliedKeys: [],
        localKeptKeys: ['webdav'],
        decisions: [
          { field: 'webdav', winner: 'local', reason: 'local-stamp-newer', localStamp: 2000, remoteStamp: 1000 },
        ],
      }),
    ]);
  });
});
