/**
 * @file settingsSnapshotReplay.test.ts
 * @description 11-18 openlist-bidir 增量A：settings 快照定期重播（初始回填缺口自愈）
 * @module features/cloudSync
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PENDING_KEY = 'cloud_sync_pending_v1';
const PENDING_DELTA_KEY = 'cloud_sync_pending_delta_v1';
const SESSION_KEY = 'cloud_sync_session_v1';
const LAST_PUSH_KEY = 'cloud_sync_last_settings_push_at_v1';
const SETTINGS_VALUE_KEY = 'settings';

const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS_ENTITY = {
  type: 'storage_item',
  id: 'settings',
  payload: { key: 'settings', value: { sync: { enabled: true }, openlist: { baseUrl: 'https://olist.example', token: 'tok' } } },
};

describe('shouldReplaySettingsSnapshot', () => {
  it('刚成功推过 settings：不重播', async () => {
    const { shouldReplaySettingsSnapshot } = await import('./settingsSnapshotReplay');
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 1_000, now: 1_000 + DAY_MS - 1, thresholdMs: DAY_MS })).toBe(false);
  });

  it('超过 24h 阈值：重播', async () => {
    const { shouldReplaySettingsSnapshot } = await import('./settingsSnapshotReplay');
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 1_000, now: 1_000 + DAY_MS, thresholdMs: DAY_MS })).toBe(true);
  });

  it('从无 settings 推送记录（wave6 前的老配置）：重播', async () => {
    const { shouldReplaySettingsSnapshot } = await import('./settingsSnapshotReplay');
    expect(shouldReplaySettingsSnapshot({ lastPushAt: undefined, now: 5_000 })).toBe(true);
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 'garbage', now: 5_000 })).toBe(true);
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 0, now: 5_000 })).toBe(true);
  });

  it('默认阈值即 24h', async () => {
    const { shouldReplaySettingsSnapshot, DEFAULT_SETTINGS_REPLAY_THRESHOLD_MS } = await import('./settingsSnapshotReplay');
    expect(DEFAULT_SETTINGS_REPLAY_THRESHOLD_MS).toBe(DAY_MS);
    expect(shouldReplaySettingsSnapshot({ lastPushAt: undefined, now: DAY_MS })).toBe(true);
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 1, now: DAY_MS })).toBe(false); // 差 1ms 未达阈值
    expect(shouldReplaySettingsSnapshot({ lastPushAt: 1, now: DAY_MS + 1 })).toBe(true); // 恰好达到
  });
});

describe('settingsSnapshotReplay wiring', () => {
  let storedValues: Record<string, unknown>;

  beforeEach(() => {
    vi.resetModules();
    storedValues = {
      [PENDING_KEY]: [],
      [SESSION_KEY]: { accessToken: 'a', refreshToken: 'b', userId: 'u', deviceId: 'd', savedAt: 0 },
      [SETTINGS_VALUE_KEY]: { sync: { enabled: true }, openlist: { baseUrl: 'https://olist.example', token: 'tok' } },
    };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn((keys: string[], callback: (items: Record<string, unknown>) => void) => {
            queueMicrotask(() => {
              const picked: Record<string, unknown> = {};
              for (const key of keys) if (key in storedValues) picked[key] = structuredClone(storedValues[key]);
              callback(picked);
            });
          }),
          set: vi.fn((items: Record<string, unknown>, callback: () => void) => {
            queueMicrotask(() => {
              storedValues = { ...storedValues, ...structuredClone(items) };
              callback();
            });
          }),
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('到期重播：settings 整包进 pending（同内容也带上，绕过 changed 短路）', async () => {
    const { replaySettingsSnapshotIfNeeded } = await import('./settingsSnapshotReplay');
    const { listCloudPending } = await import('./chromePendingStore');
    // pending 里已有一模一样的 settings 实体（=本地 settings 无变化）
    storedValues[PENDING_KEY] = [structuredClone(SETTINGS_ENTITY)];
    const seeded = await replaySettingsSnapshotIfNeeded({ now: DAY_MS * 2 });
    expect(seeded).toBe(true);
    const pending = await listCloudPending();
    const settings = pending.filter((entity: any) => entity.type === 'storage_item' && entity.id === 'settings');
    expect(settings).toHaveLength(1);
    // updatedAt 前进且落进 delta（否则 engine 的增量 push 不会重发同内容实体）
    expect((settings[0] as any).updatedAt).toBe(DAY_MS * 2);
    expect(((storedValues[PENDING_DELTA_KEY] as any)?.['storage_item\u0000settings'])?.updatedAt).toBe(DAY_MS * 2);
  });

  it('未到阈值：不动 pending、不写记录', async () => {
    const { replaySettingsSnapshotIfNeeded } = await import('./settingsSnapshotReplay');
    storedValues[LAST_PUSH_KEY] = DAY_MS * 2 - 1000;
    const seeded = await replaySettingsSnapshotIfNeeded({ now: DAY_MS * 2 });
    expect(seeded).toBe(false);
    expect(storedValues[PENDING_DELTA_KEY] ?? {}).toEqual({});
  });

  it('本地无 settings：跳过重播', async () => {
    delete storedValues[SETTINGS_VALUE_KEY];
    const { replaySettingsSnapshotIfNeeded } = await import('./settingsSnapshotReplay');
    expect(await replaySettingsSnapshotIfNeeded({ now: DAY_MS * 2 })).toBe(false);
  });

  it('emby 会话字段按同口径剥离后入队', async () => {
    storedValues[SETTINGS_VALUE_KEY] = {
      openlist: { baseUrl: 'https://olist.example', token: 'tok' },
      emby: { mediaServers: [{ id: 's1', name: 'N', accessToken: 'secret-session', refreshToken: 'r' }] },
    };
    const { replaySettingsSnapshotIfNeeded } = await import('./settingsSnapshotReplay');
    await replaySettingsSnapshotIfNeeded({ now: 999_999 });
    const delta = storedValues[PENDING_DELTA_KEY] as Record<string, any>;
    const server = delta['storage_item\u0000settings'].payload.value.emby.mediaServers[0];
    expect(server.accessToken).toBeUndefined();
    expect(server.name).toBe('N');
  });

  it('recordSettingsPushStampFromResults：accepted/merged 落戳，rejected 与缺席不落', async () => {
    const { recordSettingsPushStampFromResults, readLastSettingsPushAt } = await import('./settingsSnapshotReplay');
    await recordSettingsPushStampFromResults(
      [{ id: 'settings', type: 'storage_item', status: 'merged', entity: SETTINGS_ENTITY } as any],
      12345,
    );
    expect(await readLastSettingsPushAt()).toBe(12345);

    delete storedValues[LAST_PUSH_KEY];
    await recordSettingsPushStampFromResults(
      [{ id: 'settings', type: 'storage_item', status: 'rejected', reason: 'conflict', server: SETTINGS_ENTITY } as any],
      999,
    );
    expect(await readLastSettingsPushAt()).toBeUndefined();

    delete storedValues[LAST_PUSH_KEY];
    await recordSettingsPushStampFromResults(
      [{ id: 'ABP-001', type: 'video', status: 'accepted', revision: 2 } as any],
      999,
    );
    expect(await readLastSettingsPushAt()).toBeUndefined();
  });
});
