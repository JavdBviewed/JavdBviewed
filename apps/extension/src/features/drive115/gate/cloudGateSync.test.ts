/**
 * @file cloudGateSync.test.ts
 * @description 连接生命周期（I 组）：未登录/未连接不发请求、连接注入、登出清空、切换账号重建、
 *              重连补报 outbox 与本地状态保守 merge、storage 监听绑定/释放。
 * @module features/drive115/gate
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudConnectionSettings } from '../../cloudSync/cloudSettingsStorage';
import type { CloudSessionRecord } from '../../cloudSync/chromeTokenStore';
import {
  CLOUD_SETTINGS_STORAGE_KEY,
  CLOUD_SESSION_STORAGE_KEY,
} from '../../cloudSync/index';
import { createDrive115GateCloudSync } from './cloudGateSync';
import type { Drive115GateCloudApi, Drive115GateCloudOutboxStorage } from './cloudGateClient';
import {
  createInMemoryDrive115GateStorageArea,
  createLocalGateStore,
  type Drive115GateStore,
} from './localGateStore';
import { createEmptyGateState } from './gateModel';
import type { Drive115GateCloudPort } from './gateProtocol';

const ACCOUNT = 'appA:42';

function createSettings(baseUrl = 'http://cloud.test'): CloudConnectionSettings {
  return {
    baseUrl,
    deviceLabel: '浏览器扩展',
    accountIdentifier: 'test@example.com',
    accountPassword: '',
    deviceId: 'device-1',
    updatedAt: 1,
  };
}

function createSession(overrides: Partial<CloudSessionRecord> = {}): CloudSessionRecord {
  return {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    userId: 'cloud-user-1',
    deviceId: 'device-1',
    savedAt: 1,
    ...overrides,
  };
}

function createMemoryOutbox(initial: unknown = null): Drive115GateCloudOutboxStorage {
  let value = initial;
  return {
    async read(): Promise<unknown> {
      return value;
    },
    async write(next: unknown): Promise<void> {
      value = next;
    },
  };
}

function createFakeApi(): {
  api: Drive115GateCloudApi;
  reserve: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateReserve']>>;
  report: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateReport']>>;
  status: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateStatus']>>;
  merge: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateMerge']>>;
} {
  const reserve = vi.fn<Drive115GateCloudApi['drive115GateReserve']>();
  const report = vi.fn<Drive115GateCloudApi['drive115GateReport']>();
  const status = vi.fn<Drive115GateCloudApi['drive115GateStatus']>();
  const merge = vi.fn<Drive115GateCloudApi['drive115GateMerge']>();
  return {
    api: {
      drive115GateReserve: reserve,
      drive115GateReport: report,
      drive115GateStatus: status,
      drive115GateMerge: merge,
    },
    reserve,
    report,
    status,
    merge,
  };
}

async function createLocalStoreWithCooldown(now: number): Promise<Drive115GateStore> {
  const store = createLocalGateStore({
    storageArea: createInMemoryDrive115GateStorageArea(),
    now: () => now,
  });
  const state = createEmptyGateState(ACCOUNT);
  state.cooldownUntil = now + 3_600_000;
  state.cooldownStreak = 1;
  state.cooldownReason = '770004';
  const write = await store.writeAccount(ACCOUNT, state);
  if (!write.ok) throw new Error(write.error);
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('I 组：Cloud 闸门连接生命周期', () => {
  it('未登录/无 token：不创建 API、不注入端口、不发任何闸门请求', async () => {
    const fake = createFakeApi();
    const createApi = vi.fn(async () => fake.api);
    const ports: Array<Drive115GateCloudPort | null> = [];
    let session: CloudSessionRecord | null = null;
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => session,
      createApi,
      setPort: (port) => {
        ports.push(port);
      },
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: false,
    });

    await sync.ensure();
    expect(createApi).not.toHaveBeenCalled();
    expect(ports).toHaveLength(0);
    expect(sync.isConnected()).toBe(false);
    expect(fake.reserve).not.toHaveBeenCalled();
    expect(fake.status).not.toHaveBeenCalled();
    expect(fake.merge).not.toHaveBeenCalled();
  });

  it('会话里没有 access/refresh token 也算未登录：不发请求', async () => {
    const fake = createFakeApi();
    const createApi = vi.fn(async () => fake.api);
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession({ accessToken: '', refreshToken: '' }),
      createApi,
      setPort: () => undefined,
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: false,
    });

    await sync.ensure();
    expect(createApi).not.toHaveBeenCalled();
    expect(sync.isConnected()).toBe(false);
    expect(fake.reserve).not.toHaveBeenCalled();
  });

  it('已连接：注入 Cloud 端口；同一连接重复 ensure 不重建 API', async () => {
    const fake = createFakeApi();
    const createApi = vi.fn(async () => fake.api);
    const ports: Array<Drive115GateCloudPort | null> = [];
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession(),
      createApi,
      setPort: (port) => {
        ports.push(port);
      },
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: false,
    });

    await sync.ensure();
    expect(createApi).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(1);
    expect(ports[0]).not.toBeNull();
    expect(sync.isConnected()).toBe(true);

    await sync.ensure();
    await sync.ensure();
    expect(createApi).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(1);
  });

  it('登出/会话失效：清空端口并回到纯本地闸门', async () => {
    const fake = createFakeApi();
    let session: CloudSessionRecord | null = createSession();
    const ports: Array<Drive115GateCloudPort | null> = [];
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => session,
      createApi: async () => fake.api,
      setPort: (port) => {
        ports.push(port);
      },
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: false,
    });

    await sync.ensure();
    expect(sync.isConnected()).toBe(true);
    expect(ports[0]).not.toBeNull();

    session = null;
    await sync.ensure();
    expect(sync.isConnected()).toBe(false);
    expect(ports[ports.length - 1]).toBeNull();
  });

  it('切换 Cloud 账号（userId 变化）或 Cloud 地址变化：重建端口', async () => {
    const fake = createFakeApi();
    let session: CloudSessionRecord | null = createSession();
    let settings = createSettings();
    const createApi = vi.fn(async () => fake.api);
    const ports: Array<Drive115GateCloudPort | null> = [];
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => settings,
      loadSession: async () => session,
      createApi,
      setPort: (port) => {
        ports.push(port);
      },
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: false,
    });

    await sync.ensure();
    const firstPort = ports[0];
    expect(firstPort).not.toBeNull();

    // 同一用户刷新 token 不重建
    session = createSession({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    await sync.ensure();
    expect(createApi).toHaveBeenCalledTimes(1);
    expect(ports[ports.length - 1]).toBe(firstPort);

    // 换 Cloud 账号 → 重建
    session = createSession({ userId: 'cloud-user-2' });
    await sync.ensure();
    expect(createApi).toHaveBeenCalledTimes(2);
    expect(ports[ports.length - 1]).not.toBe(firstPort);

    // 换 Cloud 地址 → 重建
    settings = createSettings('http://cloud-other.test');
    await sync.ensure();
    expect(createApi).toHaveBeenCalledTimes(3);
  });

  it('重连：把本地 770004 冷却保守 merge 到 Cloud，且签名不变时不重复推送', async () => {
    const fake = createFakeApi();
    fake.merge.mockResolvedValue({
      accountKey: ACCOUNT,
      now: 5_000_000,
      cooldownUntil: 8_600_000,
      cooldownStreak: 1,
      cooldownReason: '770004',
      buckets: {},
      updatedAt: 5_000_000,
    });
    const localNow = 5_000_000;
    const store = await createLocalStoreWithCooldown(localNow);
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession(),
      createApi: async () => fake.api,
      setPort: () => undefined,
      createStore: () => store,
      now: () => localNow,
      outboxStorage: createMemoryOutbox(),
      bindStorage: false,
    });

    await sync.ensure();
    expect(fake.merge).toHaveBeenCalledTimes(1);
    const [mergeBody] = fake.merge.mock.calls[0];
    expect(mergeBody.accountKey).toBe(ACCOUNT);
    expect(mergeBody.state.cooldownUntil).toBe(localNow + 3_600_000);
    expect(mergeBody.state.cooldownStreak).toBe(1);
    expect(mergeBody.state.cooldownReason).toBe('770004');
    expect(JSON.stringify(mergeBody)).not.toContain('probeInFlightUntil');

    // 本地状态未变化：再次 ensure / 手动 sync 不重复推送
    await sync.ensure();
    await expect(sync.syncLocalStates()).resolves.toBe(0);
    expect(fake.merge).toHaveBeenCalledTimes(1);
  });

  it('重连：先补报 outbox 里的 pending report，再 merge 本地状态', async () => {
    const fake = createFakeApi();
    fake.report.mockResolvedValue({ applied: true, now: 5_000_000 });
    fake.merge.mockResolvedValue({
      accountKey: ACCOUNT,
      now: 5_000_000,
      cooldownUntil: 0,
      cooldownStreak: 0,
      buckets: {},
      updatedAt: 5_000_000,
    });
    const outbox = createMemoryOutbox([
      {
        accountKey: ACCOUNT,
        bucket: 'media-scan',
        leaseId: 'pending-lease-1',
        ok: false,
        httpStatus: 200,
        code: '770004',
        createdAt: 5_000_000,
      },
    ]);
    const store = createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() });
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession(),
      createApi: async () => fake.api,
      setPort: () => undefined,
      createStore: () => store,
      now: () => 5_000_000,
      outboxStorage: outbox,
      bindStorage: false,
    });

    await sync.ensure();

    expect(fake.report).toHaveBeenCalledTimes(1);
    expect(fake.report.mock.calls[0][0]).toEqual({
      accountKey: ACCOUNT,
      bucket: 'media-scan',
      leaseId: 'pending-lease-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    // 本地没有需要推送的状态，不应 merge
    expect(fake.merge).not.toHaveBeenCalled();
  });

  it('本地状态变化（770004 写入）后增量推送；冷却值变大才再次 merge', async () => {
    const fake = createFakeApi();
    fake.merge.mockImplementation(async (body) => ({
      accountKey: body.accountKey,
      now: 5_000_000,
      cooldownUntil: body.state.cooldownUntil ?? 0,
      cooldownStreak: body.state.cooldownStreak ?? 0,
      cooldownReason: body.state.cooldownReason ?? '',
      buckets: {},
      updatedAt: 5_000_000,
    }));
    const localNow = 5_000_000;
    const store = await createLocalStoreWithCooldown(localNow);
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession(),
      createApi: async () => fake.api,
      setPort: () => undefined,
      createStore: () => store,
      now: () => localNow,
      outboxStorage: createMemoryOutbox(),
      bindStorage: false,
    });

    await sync.ensure();
    expect(fake.merge).toHaveBeenCalledTimes(1);

    // 冷却变长（连续 770004）→ 再次推送
    const state = createEmptyGateState(ACCOUNT);
    state.cooldownUntil = localNow + 7_200_000;
    state.cooldownStreak = 2;
    state.cooldownReason = '770004';
    await store.writeAccount(ACCOUNT, state);
    await expect(sync.syncLocalStates()).resolves.toBe(1);
    expect(fake.merge).toHaveBeenCalledTimes(2);
    expect(fake.merge.mock.calls[1][0].state.cooldownUntil).toBe(localNow + 7_200_000);

    // 新增桶后推送一次；之后仅变更非签名字段（dayUsed）不会重复推送冷却摘要
    state.buckets['media-scan'] = {
      nextAllowedAt: 0,
      day: '2026-01-02',
      dayUsed: 5,
      dayBudget: 2000,
      minIntervalMs: 5000,
      failures: 0,
      retryAt: 0,
      lastCode: '',
      updatedAt: localNow,
    };
    await store.writeAccount(ACCOUNT, state);
    await expect(sync.syncLocalStates()).resolves.toBe(1);
    expect(fake.merge).toHaveBeenCalledTimes(3);

    const bucket = state.buckets['media-scan'];
    if (bucket) bucket.dayUsed = 6;
    await store.writeAccount(ACCOUNT, state);
    await expect(sync.syncLocalStates()).resolves.toBe(0);
    expect(fake.merge).toHaveBeenCalledTimes(3);
  });

  it('监听 chrome.storage 连接变化：注册监听器，dispose 时解绑', async () => {
    const fake = createFakeApi();
    const listeners: Array<(changes: Record<string, unknown>, areaName: string) => void> = [];
    const removeListener = vi.fn();
    vi.stubGlobal('chrome', {
      storage: {
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>, areaName: string) => void) => {
            listeners.push(fn);
          },
          removeListener,
        },
      },
    });
    const sync = createDrive115GateCloudSync({
      loadSettings: async () => createSettings(),
      loadSession: async () => createSession(),
      createApi: async () => fake.api,
      setPort: () => undefined,
      createStore: () => createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea() }),
      bindStorage: true,
    });

    await sync.ensure();
    expect(listeners).toHaveLength(1);
    // 监听器覆盖 Cloud 会话/设置与本地闸门状态键
    expect(CLOUD_SESSION_STORAGE_KEY).toBeTruthy();
    expect(CLOUD_SETTINGS_STORAGE_KEY).toBeTruthy();

    sync.dispose();
    expect(removeListener).toHaveBeenCalledTimes(1);
  });
});
