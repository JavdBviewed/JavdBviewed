/**
 * @file cloudGateSync.ts
 * @description 115 账号级请求闸门的 Cloud 连接生命周期：
 *              按现有 Cloud 会话（cloud_sync_session_v1）与连接设置注入/清空 Cloud 端口；
 *              service worker 重启后重新注入；登出/会话失效清空；
 *              重连时补报 outbox，并把本地闸门状态（770004 冷却/桶退避）保守 merge 到 Cloud。
 * @module features/drive115/gate
 *
 * 说明：
 * - 复用现有 Cloud 连接判定（有 access/refresh token 即视为已连接；未登录不发任何 Cloud 闸门请求）。
 * - 本地闸门状态只经 Cloud 闸门 API 同步，不进入用户设置云同步（G-13/M-05）。
 * - Cloud 状态拉取仍由后台服务的 reserve/status 合并完成；此处只负责本地 → Cloud 的补偿推送。
 */
import { STORAGE_KEYS } from '../../../utils/config';
import {
  CLOUD_SETTINGS_STORAGE_KEY,
  loadCloudSettings,
  type CloudConnectionSettings,
} from '../../cloudSync/cloudSettingsStorage';
import {
  CLOUD_SESSION_STORAGE_KEY,
  loadCloudSession,
  type CloudSessionRecord,
} from '../../cloudSync/chromeTokenStore';
import { createExtensionCloudClient } from '../../cloudSync/createExtensionCloudClient';
import { setDrive115GateCloudPort } from './backgroundGateService';
import { createLocalGateStore, type Drive115GateStore } from './localGateStore';
import {
  createDrive115GateCloudClient,
  type Drive115GateCloudApi,
  type Drive115GateCloudClient,
  type Drive115GateCloudOutboxStorage,
} from './cloudGateClient';
import {
  isCloudSyncableDrive115AccountKey,
  sanitizeDrive115GateMergeSnapshot,
  type Drive115GateState,
} from './gateModel';
import type { Drive115GateCloudPort } from './gateProtocol';

/** 每次 gate 消息入口顺带补报 outbox 的最小间隔（避免每条消息一次存储读） */
const OUTBOX_FLUSH_MIN_GAP_MS = 10 * 1000;

export interface Drive115GateCloudSyncOptions {
  loadSettings?: () => Promise<CloudConnectionSettings>;
  loadSession?: () => Promise<CloudSessionRecord | null>;
  createApi?: (settings: CloudConnectionSettings) => Promise<Drive115GateCloudApi>;
  setPort?: (port: Drive115GateCloudPort | null) => void;
  createStore?: () => Drive115GateStore;
  now?: () => number;
  timeoutMs?: number;
  clientLabel?: string;
  /** outbox 持久化（单测注入内存实现；不传用 chrome.storage.local） */
  outboxStorage?: Drive115GateCloudOutboxStorage;
  /** 是否监听 chrome.storage 变化（单测可关闭） */
  bindStorage?: boolean;
  logWarning?: (message: string, error?: unknown) => void;
}

export interface Drive115GateCloudSync {
  /** 按当前 Cloud 连接状态注入/清空端口；可重复调用 */
  ensure(): Promise<void>;
  /** 把本地闸门状态按签名增量保守 merge 到 Cloud；返回实际推送的账号数 */
  syncLocalStates(): Promise<number>;
  /** 补报 outbox（force=false 受最小间隔限制） */
  flushOutbox(force?: boolean): Promise<number>;
  isConnected(): boolean;
  dispose(): void;
}

function defaultCreateApi(settings: CloudConnectionSettings): Promise<Drive115GateCloudApi> {
  return createExtensionCloudClient(settings).then(({ api }) => api);
}

function defaultLogWarning(message: string, error?: unknown): void {
  try {
    console.warn(`[115Gate] ${message}`, error ?? '');
  } catch {
    // ignore
  }
}

/** 本地状态里是否有值得推给 Cloud 的内容（冷却/退避/失败/当日用量） */
function hasLocalStateToSync(state: Drive115GateState, localNow: number): boolean {
  if (state.cooldownUntil > 0) return true;
  if (state.cooldownStreak > 0) return true;
  for (const bucket of Object.values(state.buckets)) {
    if (!bucket) continue;
    if ((bucket.retryAt ?? 0) > localNow) return true;
    if ((bucket.failures ?? 0) > 0) return true;
    if ((bucket.dayUsed ?? 0) > 0) return true;
  }
  return false;
}

/**
 * 推送签名：只看冷却与桶退避/失败（不含 dayUsed），避免每次本地请求增量都触发 Cloud merge。
 * 签名变化才推送，Cloud 已授予的许可不会产生额外 merge 请求。
 */
function localSyncSignature(state: Drive115GateState): string {
  const buckets = Object.keys(state.buckets)
    .sort()
    .map((bucketId) => {
      const bucket = state.buckets[bucketId];
      if (!bucket) return '';
      return `${bucketId}:${bucket.retryAt || 0}:${bucket.failures || 0}`;
    })
    .join('|');
  return `${state.cooldownUntil || 0}:${state.cooldownStreak || 0}:${state.cooldownReason || ''}:${buckets}`;
}

export function createDrive115GateCloudSync(
  options: Drive115GateCloudSyncOptions = {},
): Drive115GateCloudSync {
  const loadSettings = options.loadSettings ?? loadCloudSettings;
  const loadSession = options.loadSession ?? loadCloudSession;
  const createApi = options.createApi ?? defaultCreateApi;
  const setPort = options.setPort ?? setDrive115GateCloudPort;
  const createStore = options.createStore ?? (() => createLocalGateStore());
  const now = options.now ?? (() => Date.now());
  const logWarning = options.logWarning ?? defaultLogWarning;
  const bindStorage = options.bindStorage !== false;
  let currentClient: Drive115GateCloudClient | null = null;
  let currentBaseUrl = '';
  let currentUserId = '';
  let ensurePromise: Promise<void> | null = null;
  let ensureQueued = false;
  let syncPromise: Promise<number> | null = null;
  let syncQueued = false;
  let reconnectPending = false;
  let lastOutboxFlushAt = 0;
  let bound = false;
  let disposed = false;
  let unbindWatcher: (() => void) | null = null;
  const pushedSignatures = new Map<string, string>();

  function clearCurrent(): void {
    currentClient = null;
    currentBaseUrl = '';
    currentUserId = '';
    reconnectPending = false;
    pushedSignatures.clear();
    setPort(null);
  }

  function bindWatcherOnce(): void {
    if (bound || !bindStorage || disposed) return;
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged?.addListener) return;
    bound = true;
    const listener = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (changes[CLOUD_SESSION_STORAGE_KEY] || changes[CLOUD_SETTINGS_STORAGE_KEY]) {
        // 登录/登出/切换 Cloud 账号/改地址：重新判定连接并注入或清空端口
        void sync.ensure().catch((error) => logWarning('刷新 Cloud 闸门连接失败', error));
        return;
      }
      if (changes[STORAGE_KEYS.DRIVE115_ACCOUNT_GATE]) {
        // 本地闸门状态变化（例如离线时命中 770004）：已连 Cloud 时补推更严格状态
        if (currentClient) {
          void sync.syncLocalStates().catch((error) => logWarning('推送本地闸门状态失败', error));
          void sync.flushOutbox(false).catch(() => undefined);
        }
      }
    };
    chrome.storage.onChanged.addListener(listener);
    unbindWatcher = () => {
      try {
        chrome.storage.onChanged.removeListener(listener);
      } catch {
        // ignore
      }
    };
  }

  async function ensureInternal(): Promise<void> {
    bindWatcherOnce();
    if (disposed) return;
    let settings: CloudConnectionSettings;
    let session: CloudSessionRecord | null;
    try {
      [settings, session] = await Promise.all([loadSettings(), loadSession()]);
    } catch (error) {
      logWarning('读取 Cloud 连接状态失败，回退本地闸门', error);
      clearCurrent();
      return;
    }
    const baseUrl = typeof settings?.baseUrl === 'string' ? settings.baseUrl.trim() : '';
    const connected = Boolean(
      baseUrl && session && (session.accessToken || session.refreshToken),
    );
    if (!connected) {
      if (currentClient || currentBaseUrl) clearCurrent();
      return;
    }
    const userId = typeof session?.userId === 'string' ? session.userId : '';
    const sameConnection = currentClient !== null
      && currentBaseUrl === baseUrl
      && currentUserId === userId;
    if (!sameConnection) {
      try {
        const api = await createApi(settings);
        const client = createDrive115GateCloudClient({
          api,
          now,
          timeoutMs: options.timeoutMs,
          clientLabel: options.clientLabel ?? 'extension',
          outboxStorage: options.outboxStorage,
          log: (level, message, data) => {
            try {
              if (level === 'error') console.error(message, data ?? '');
              else console.warn(message, data ?? '');
            } catch {
              // ignore
            }
          },
        });
        currentClient = client;
        currentBaseUrl = baseUrl;
        currentUserId = userId;
        pushedSignatures.clear();
        setPort(client);
        reconnectPending = true;
      } catch (error) {
        logWarning('创建 Cloud 闸门客户端失败，回退本地闸门', error);
        clearCurrent();
        return;
      }
    }
    const client = currentClient;
    if (!client) return;
    if (reconnectPending) {
      reconnectPending = false;
      // 重连：补报离线期间的回报事件，并把本地冷却/退避保守合并到 Cloud
      await flushOutboxInternal(true);
      await sync.syncLocalStates();
      return;
    }
    // 已连接：每次入口顺带补报 outbox（有内容才会真正发请求；受最小间隔约束）
    void sync.flushOutbox(false).catch(() => undefined);
  }

  async function flushOutboxInternal(force: boolean): Promise<number> {
    const client = currentClient;
    if (!client) return 0;
    const localNow = now();
    if (!force && localNow - lastOutboxFlushAt < OUTBOX_FLUSH_MIN_GAP_MS) return 0;
    lastOutboxFlushAt = localNow;
    try {
      return await client.flushOutbox();
    } catch (error) {
      logWarning('补报 Cloud 闸门待上报事件失败', error);
      return 0;
    }
  }

  async function syncLocalStatesInternal(): Promise<number> {
    const client = currentClient;
    if (!client) return 0;
    let states: Drive115GateState[];
    try {
      const read = await createStore().readAllAccounts();
      if (!read.ok) return 0;
      states = read.states;
    } catch (error) {
      logWarning('读取本地闸门状态失败', error);
      return 0;
    }
    const localNow = now();
    let merged = 0;
    for (const state of states) {
      if (!isCloudSyncableDrive115AccountKey(state.accountKey)) continue;
      if (!hasLocalStateToSync(state, localNow)) continue;
      const signature = localSyncSignature(state);
      if (pushedSignatures.get(state.accountKey) === signature) continue;
      const snapshot = sanitizeDrive115GateMergeSnapshot(state);
      if (!snapshot) continue;
      const result = await client.merge({ accountKey: state.accountKey, state: snapshot });
      if (!result) {
        // Cloud 不可达/被拒：停止本轮，等下次连接或本地状态变化再推
        break;
      }
      pushedSignatures.set(state.accountKey, signature);
      merged += 1;
    }
    return merged;
  }

  const sync: Drive115GateCloudSync = {
    ensure(): Promise<void> {
      if (disposed) return Promise.resolve();
      if (ensurePromise) {
        // 进行中的 ensure 完成后再按最新连接状态跑一遍（避免登出/切换账号事件被合并掉）
        ensureQueued = true;
        return ensurePromise;
      }
      ensurePromise = (async () => {
        do {
          ensureQueued = false;
          await ensureInternal();
        } while (ensureQueued && !disposed);
      })().finally(() => {
        ensurePromise = null;
      });
      return ensurePromise;
    },

    syncLocalStates(): Promise<number> {
      if (disposed) return Promise.resolve(0);
      if (syncPromise) {
        syncQueued = true;
        return syncPromise;
      }
      syncPromise = (async () => {
        let total = 0;
        do {
          syncQueued = false;
          total = await syncLocalStatesInternal();
        } while (syncQueued && !disposed);
        return total;
      })().finally(() => {
        syncPromise = null;
      });
      return syncPromise;
    },

    flushOutbox(force = false): Promise<number> {
      return flushOutboxInternal(force);
    },

    isConnected(): boolean {
      return currentClient !== null;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (unbindWatcher) {
        unbindWatcher();
        unbindWatcher = null;
      }
      currentClient = null;
      currentBaseUrl = '';
      currentUserId = '';
      reconnectPending = false;
      pushedSignatures.clear();
      setPort(null);
    },
  };

  return sync;
}

let sharedSync: Drive115GateCloudSync | null = null;

/** 后台共享实例（bootstrap / gate handler 入口调用 ensure） */
export function getDrive115GateCloudSync(): Drive115GateCloudSync {
  if (!sharedSync) sharedSync = createDrive115GateCloudSync();
  return sharedSync;
}

/**
 * 后台启动/消息入口调用：按当前 Cloud 连接注入或清空闸门端口。
 * 永远不抛错（Cloud 不可用只回退本地闸门）。
 */
export async function ensureDrive115GateCloudPort(): Promise<void> {
  try {
    await getDrive115GateCloudSync().ensure();
  } catch (error) {
    try {
      console.warn('[115Gate] 注入 Cloud 闸门端口失败，保持本地闸门', error ?? '');
    } catch {
      // ignore
    }
  }
}

/** 单测专用：重置共享实例 */
export function resetDrive115GateCloudSyncForTests(): void {
  if (sharedSync) sharedSync.dispose();
  sharedSync = null;
}
