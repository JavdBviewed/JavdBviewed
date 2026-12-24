/**
 * @file extensionCloudFacade.ts
 * @description 扩展 Cloud UI facade：集中暴露连接、登录态、设备、同步与错误动作
 * @module features/cloudSync
 */
import type { DeviceInfo } from '@javdb/sync-protocol';
import type { CloudScanConfigReadback, HttpTransport } from '@javdb/sync-client';
import {
  loadCloudAutoSyncSettings,
  saveCloudAutoSyncSettings,
  type CloudAutoSyncSettings,
} from './autoSyncSettings';
import {
  loadCloudSession,
  type CloudSessionRecord,
} from './chromeTokenStore';
import {
  loadCloudSettings,
  normalizeCloudBaseUrl,
  saveCloudSettings,
  type CloudConnectionSettings,
} from './cloudSettingsStorage';
import { createExtensionCloudClient } from './createExtensionCloudClient';
import { resetCloudAuthRecoveryState } from './cloudAuthRecovery';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
import {
  runCloudSyncNow,
  type CloudSyncNowOptions,
  type CloudSyncNowResult,
} from './runCloudSyncNow';
import { pushJavdbSessionVaultIfEnabled } from './javdbSessionVault';
import { pushSiteSessionsIfEnabled, restoreSiteSessionsIfEnabled } from './siteSessionVault';

export type CloudFacadeState = {
  settings: CloudConnectionSettings;
  autoSync: CloudAutoSyncSettings;
  session: CloudSessionRecord | null;
  loggedIn: boolean;
  devices: DeviceInfo[];
};

export type CloudHealthAuthState =
  | 'authenticated'
  | 'invalid'
  | 'not-logged-in'
  | 'unknown';

export type CloudHealthResult = {
  ok: boolean;
  detail: string;
  protocolVersion?: number;
  httpStatus?: number;
  /** 探测目标为已存地址时的鉴权状态（只读探测，不触发自动恢复） */
  auth?: CloudHealthAuthState;
};

export type CloudVersionInfo = {
  version: string;
  shortCommit?: string;
  buildNumber?: string;
  buildTime?: string;
  releaseChannel?: string;
  protocolVersion?: number;
};

export type CloudLoginInput = {
  identifier: string;
  password: string;
};

export type CloudConnectionInput = {
  baseUrl: string;
  deviceLabel: string;
  identifier?: string;
  password?: string;
};

export type ExtensionCloudFacadeOptions = {
  transport?: HttpTransport;
  platform?: string;
  fetchImpl?: typeof fetch;
  setupAutoSyncAlarm?: () => Promise<void>;
  syncNow?: (options?: CloudSyncNowOptions) => Promise<CloudSyncNowResult>;
};

export type ExtensionCloudFacade = {
  loadState(): Promise<CloudFacadeState>;
  saveConnection(input: CloudConnectionInput): Promise<CloudConnectionSettings>;
  checkHealth(baseUrl?: string): Promise<CloudHealthResult>;
  fetchCloudVersion(baseUrl?: string): Promise<CloudVersionInfo | null>;
  register(input: CloudLoginInput): Promise<void>;
  login(input: CloudLoginInput): Promise<CloudFacadeState>;
  logout(): Promise<CloudFacadeState>;
  listDevices(): Promise<DeviceInfo[]>;
  revokeDevice(deviceId: string): Promise<DeviceInfo[]>;
  syncNow(options?: CloudSyncNowOptions): Promise<CloudSyncNowResult>;
  setAutoSync(patch: Partial<CloudAutoSyncSettings>): Promise<CloudAutoSyncSettings>;
};

function requireCredentials(input: CloudLoginInput): { identifier: string; password: string } {
  const identifier = input.identifier.trim();
  if (!identifier || !input.password) {
    throw new Error('请填写账号与密码');
  }
  return { identifier, password: input.password };
}

async function setupAlarm(options: ExtensionCloudFacadeOptions): Promise<void> {
  if (options.setupAutoSyncAlarm) {
    await options.setupAutoSyncAlarm();
    return;
  }
  try {
    await chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_SETUP_ALARM' });
  } catch {
    // ignore
  }
}

export function createExtensionCloudFacade(
  options: ExtensionCloudFacadeOptions = {},
): ExtensionCloudFacade {
  async function loadState(): Promise<CloudFacadeState> {
    const [settings, autoSync, session] = await Promise.all([
      loadCloudSettings(),
      loadCloudAutoSyncSettings(),
      loadCloudSession(),
    ]);
    let devices: DeviceInfo[] = [];
    let activeSession = session;
    if (session?.accessToken) {
      try {
        const { api } = await createExtensionCloudClient(settings, {
          transport: options.transport,
        });
        devices = await api.listDevices();
      } catch {
        // 401 会在 ApiClient 中清除 token；重新读取以免 UI 继续显示过期会话。
        activeSession = await loadCloudSession();
      }
    }
    return {
      settings,
      autoSync,
      session: activeSession,
      loggedIn: Boolean(activeSession?.accessToken),
      devices,
    };
  }

  async function saveConnection(input: CloudConnectionInput): Promise<CloudConnectionSettings> {
    const baseUrl = normalizeCloudBaseUrl(input.baseUrl);
    if (!baseUrl) {
      throw new Error('请填写有效的 Cloud 地址，例如 http://127.0.0.1:18080');
    }
    return saveCloudSettings({
      baseUrl,
      deviceLabel: input.deviceLabel.trim() || '浏览器扩展',
      ...(typeof input.identifier === 'string'
        ? { accountIdentifier: input.identifier.trim() }
        : {}),
      ...(typeof input.password === 'string' ? { accountPassword: input.password } : {}),
    });
  }

  /** 用已存令牌裸 GET /v1/devices 判定鉴权状态；只读，不触发任何自动恢复。 */
  async function probeAuthState(
    fetcher: typeof fetch,
    root: string,
  ): Promise<CloudHealthAuthState> {
    try {
      const session = await loadCloudSession();
      if (!session?.accessToken) return 'not-logged-in';
      const res = await fetcher(`${root}/v1/devices`, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      if (res.status === 401 || res.status === 403) return 'invalid';
      if (res.ok) return 'authenticated';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async function checkHealth(baseUrl?: string): Promise<CloudHealthResult> {
    const settings = await loadCloudSettings();
    const savedRoot = normalizeCloudBaseUrl(settings.baseUrl);
    const root = normalizeCloudBaseUrl(baseUrl ?? settings.baseUrl);
    if (!root) {
      return { ok: false, detail: '地址无效' };
    }
    const fetcher = options.fetchImpl ?? fetch;
    try {
      const res = await fetcher(`${root}/health`);
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        protocolVersion?: number;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, detail: `异常 · HTTP ${res.status}`, httpStatus: res.status };
      }
      const result: CloudHealthResult = {
        ok: true,
        detail: `在线 · 协议 v${data.protocolVersion ?? '?'}`,
        protocolVersion: data.protocolVersion,
        httpStatus: res.status,
      };
      // 仅探测目标=已存地址时附带鉴权状态；探测别的地址不能误判已存会话。
      if (root === savedRoot) {
        result.auth = await probeAuthState(fetcher, root);
      }
      return result;
    } catch {
      return { ok: false, detail: '无法连接' };
    }
  }

  async function fetchCloudVersion(
    baseUrl?: string,
  ): Promise<CloudVersionInfo | null> {
    const settings = await loadCloudSettings();
    const root = normalizeCloudBaseUrl(baseUrl ?? settings.baseUrl);
    if (!root) {
      return null;
    }
    const fetcher = options.fetchImpl ?? fetch;
    try {
      const res = await fetcher(`${root}/version`);
      if (!res.ok) {
        return null;
      }
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const version =
        typeof data.version === 'string' ? data.version.trim() : '';
      if (!version) {
        return null;
      }
      const pick = (key: string): string | undefined => {
        const value = data[key];
        return typeof value === 'string' && value ? value : undefined;
      };
      const protocolVersion =
        typeof data.protocolVersion === 'number' ? data.protocolVersion : undefined;
      return {
        version,
        shortCommit: pick('shortCommit'),
        buildNumber: pick('buildNumber'),
        buildTime: pick('buildTime'),
        releaseChannel: pick('releaseChannel'),
        protocolVersion,
      };
    } catch {
      return null;
    }
  }

  async function register(input: CloudLoginInput): Promise<void> {
    const credentials = requireCredentials(input);
    const settings = await saveCloudSettings({
      accountIdentifier: credentials.identifier,
      accountPassword: credentials.password,
    });
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    await api.register(credentials);
  }

  async function login(input: CloudLoginInput): Promise<CloudFacadeState> {
    const credentials = requireCredentials(input);
    const settings = await saveCloudSettings({
      accountIdentifier: credentials.identifier,
      accountPassword: credentials.password,
    });
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    await api.login({
      ...credentials,
      device: {
        id: settings.deviceId,
        label: settings.deviceLabel,
        clientType: 'extension',
        platform: options.platform ?? navigator.userAgent.slice(0, 120),
      },
    });
    // 用户主动登录成功：清除「密码失效」退避与通知去重状态，
    // 保证之后再次发生同类失效时能重新通知
    await resetCloudAuthRecoveryState();
    await setupAlarm(options);
    return loadState();
  }

  async function logout(): Promise<CloudFacadeState> {
    const settings = await loadCloudSettings();
    // C′（10-13 裁决）：登出连带清已存密码（保留 baseUrl+账号）；
    // 修复①（四跑根因）：密码清写必须先落盘再清 session——
    // session 移除事件会并发触发 ensure-session 恢复（storage.onChanged → alarm
    // 再评估 → recoverCloudAuthSession），其 settings 新鲜读必须见空密码
    // （no-credentials，不重登），闭合「session 已清、密码未清」竞态窗
    await saveCloudSettings({ accountPassword: '' });
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    try {
      await api.logout();
    } catch {
      await api.tokens.clear();
    }
    await setupAlarm(options);
    return loadState();
  }

  async function listDevices(): Promise<DeviceInfo[]> {
    const settings = await loadCloudSettings();
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    return api.listDevices();
  }

  async function revokeDevice(deviceId: string): Promise<DeviceInfo[]> {
    const settings = await loadCloudSettings();
    if (deviceId === settings.deviceId) {
      throw new Error('不能移除本机设备，请使用「退出登录」');
    }
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    await api.revokeDevice(deviceId);
    return api.listDevices();
  }

  async function setAutoSync(
    patch: Partial<CloudAutoSyncSettings>,
  ): Promise<CloudAutoSyncSettings> {
    const next = await saveCloudAutoSyncSettings(patch);
    await setupAlarm(options);
    return next;
  }

  return {
    loadState,
    saveConnection,
    checkHealth,
    fetchCloudVersion,
    register,
    login,
    logout,
    listDevices,
    revokeDevice,
    syncNow(syncOptions) {
      const run = (options.syncNow ?? runCloudSyncNow)(syncOptions);
      return run.then((result) => {
        // 手动同步成功 → 随推一次 javdb 会话 vault（10-19 线 2：未开启零动作，失败仅 warn）
        void pushJavdbSessionVaultIfEnabled('manual-sync');
        // site-cookie-sync：javbus/missav 会话 vault 随推 + 三站下行恢复（同一开关门控，失败仅 warn）
        void pushSiteSessionsIfEnabled('manual-sync');
        void restoreSiteSessionsIfEnabled('manual-sync');
        return result;
      });
    },
    setAutoSync,
  };
}

/**
 * 读云端扫描配置（10-27-ext-scan-config-readback 回读提示；端点路径由 sync-client 读端点统一定义）。
 * 任一失败形态（503/401/403/网络/异常）静默降级 null：不 toast、不抛错、至多一条 warn。
 */
export async function getCloudScanConfig(
  options: Pick<ExtensionCloudFacadeOptions, 'transport'> = {},
): Promise<CloudScanConfigReadback | null> {
  try {
    const settings = await loadCloudSettings();
    const { api } = await createExtensionCloudClient(settings, {
      transport: options.transport,
    });
    return await api.getScanConfig();
  } catch (err) {
    recordLogCenter('WARN', '[SYNC] 云端扫描配置回读失败', { error: describeLogError(err) });
    return null;
  }
}

export const extensionCloudFacade = createExtensionCloudFacade();
