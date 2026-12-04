/**
 * @file CloudSettingsPage.tsx
 * @description Cloud 多端同步设置页：对齐其它设置页的卡片密度、状态反馈与操作提示
 * @module apps/dashboard/pages/settings/cloud
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DeviceInfo } from '@javdb/sync-protocol';
import { Badge } from '../../../../../ui/primitives/Badge/Badge';
import { Button } from '../../../../../ui/primitives/Button/Button';
import { Input } from '../../../../../ui/primitives/Input/Input';
import { Modal } from '../../../../../ui/primitives/Modal/Modal';
import { SettingSection } from '../../../../../ui/patterns/SettingSection/SettingSection';
import { SettingField } from '../../../../../ui/patterns/SettingField/SettingField';
import { SettingSelect } from '../../../../../ui/patterns/SettingSelect/SettingSelect';
import { SettingToggleRow } from '../../../../../ui/patterns/SettingToggleRow/SettingToggleRow';
import { SettingsPageFrame } from '../shared/settingsPageFrame';
import { SettingsHighlightNotice } from '../shared/SettingsHighlightNotice';
import { SyncHttpError } from '@javdb/sync-client';
import { showConfirm } from '../../../../../dashboard/components/confirmModal';
import type { SettingsSectionNavItem } from '../shared/SettingsSectionNav';
import {
  createExtensionCloudFacade,
  clearCloudSyncCursors,
  peekCloudCursorState,
  type CloudCursorReadout,
  CLOUD_AUTO_SYNC_LAST_FAILURE_KEY,
  loadCloudAutoSyncFailure,
  formatTypeCounts,
  humanizeCloudError,
  normalizeCloudBaseUrl,
  type CloudAutoSyncFailure,
  type CloudAutoSyncSettings,
  type CloudConnectionSettings,
  type CloudHealthAuthState,
  type CloudVersionInfo,
  type CloudSessionRecord,
  type CloudSyncProgress,
  type CloudSyncNowResult,
  type TypeCountMap,
} from '../../../../../features/cloudSync';
import { resetStarvationWatch } from '../../../../../features/cloudSync/syncStarvationWatch';
import {
  clearSiteDataPurgeNotice,
  loadSiteDataPurgeNotice,
  type SiteDataPurgeNotice,
} from '../../../../../features/siteData/siteDataPurgeNotice';
import {
  loadSiteDataQueueSummary,
  type SiteDataQueueSummary,
} from '../../../../../features/siteData/siteDataStatusSummary';
import './cloudSettings.css';

type StatusTone = 'idle' | 'ok' | 'err' | 'busy' | 'warn';
type HealthState = 'unknown' | 'ok' | 'err' | 'checking';
type AutoConnectionState = 'idle' | 'connecting' | 'failed';

type SyncReport = CloudSyncNowResult & {
  finishedAt: number;
};

type SyncProgressState = {
  open: boolean;
  stage: 'preparing' | 'uploading' | 'applying' | 'complete' | 'cancelled' | 'error';
  event?: CloudSyncProgress;
  report?: SyncReport;
  error?: string;
};

const INTERVAL_OPTIONS = [
  { value: '15', label: '15 分钟' },
  { value: '30', label: '30 分钟' },
  { value: '60', label: '1 小时' },
  { value: '180', label: '3 小时' },
];

const CLOUD_SECTION_IDS = {
  overview: 'cloud-section-overview',
  sync: 'cloud-section-sync',
  connection: 'cloud-section-connection',
  devices: 'cloud-section-devices',
  scope: 'cloud-section-scope',
} as const;

const CLOUD_SECTION_NAV_ITEMS: SettingsSectionNavItem[] = [
  { id: CLOUD_SECTION_IDS.overview, label: '状态总览', shortLabel: '总览' },
  { id: CLOUD_SECTION_IDS.sync, label: '同步', shortLabel: '同步' },
  { id: CLOUD_SECTION_IDS.connection, label: '连接服务', shortLabel: '连接' },
  { id: CLOUD_SECTION_IDS.devices, label: '已登录设备', shortLabel: '设备' },
  { id: CLOUD_SECTION_IDS.scope, label: '同步范围与说明', shortLabel: '范围' },
];

async function toast(
  message: string,
  type: 'success' | 'info' | 'error' | 'warning' | 'warn' = 'info',
): Promise<void> {
  try {
    const { showMessage } = await import('../../../../../dashboard/ui/toast');
    showMessage(message, type as 'success' | 'info' | 'error' | 'warning' | 'warn');
  } catch {
    // ignore
  }
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

/** 401/403 = 账号或密码无效（区别于地址不可达 / 服务异常） */
function isCredentialInvalidError(error: unknown): boolean {
  return error instanceof SyncHttpError && (error.status === 401 || error.status === 403);
}

/**
 * Cloud 同步设置完整页面
 */
export function CloudSettingsPage() {
  const [settings, setSettings] = useState<CloudConnectionSettings | null>(null);
  const [baseUrlDraft, setBaseUrlDraft] = useState('');
  const [deviceLabelDraft, setDeviceLabelDraft] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [session, setSession] = useState<CloudSessionRecord | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [healthState, setHealthState] = useState<HealthState>('unknown');
  const [healthDetail, setHealthDetail] = useState('尚未检测');
  const [authProbe, setAuthProbe] = useState<CloudHealthAuthState | null>(null);
  const [cloudVersion, setCloudVersion] = useState<CloudVersionInfo | null>(null);
  const [banner, setBanner] = useState<{ text: string; tone: StatusTone } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  const [syncProgress, setSyncProgress] = useState<SyncProgressState>({
    open: false,
    stage: 'preparing',
  });
  const [connDirty, setConnDirty] = useState(false);
  const [connectionEditorOpen, setConnectionEditorOpen] = useState(false);
  const [autoConnectionState, setAutoConnectionState] = useState<AutoConnectionState>('idle');
  const [autoSync, setAutoSync] = useState<CloudAutoSyncSettings>({
    enabled: true,
    intervalMinutes: 30,
    updatedAt: 0,
  });
  const autoConnectAttemptRef = useRef('');
  const syncAbortControllerRef = useRef<AbortController | null>(null);
  const [autoSyncFailure, setAutoSyncFailure] = useState<CloudAutoSyncFailure | null>(null);
  const [siteDataPurge, setSiteDataPurge] = useState<SiteDataPurgeNotice | null>(null);
  // 只读对账读数：帮助用户自己分清「云端有但本机没拉到」与「展示口径差异」
  const [cursorReadout, setCursorReadout] = useState<CloudCursorReadout | null>(null);
  const [siteDataQueue, setSiteDataQueue] = useState<SiteDataQueueSummary | null>(null);
  const [siteDataQueueNote, setSiteDataQueueNote] = useState<string | null>(null);
  const [siteDataQueueBusy, setSiteDataQueueBusy] = useState(false);
  const refreshCursorReadout = useCallback(async () => {
    try {
      setCursorReadout(await peekCloudCursorState());
    } catch {
      setCursorReadout(null);
    }
  }, []);

  // 站点数据待发队列概览：先问后台（它知道哪一路在用），拿不到再本地直读。
  // 读失败不伪装成"队列为空"，单独给一句提示。
  const refreshSiteDataQueue = useCallback(async () => {
    setSiteDataQueueBusy(true);
    try {
      const summary = await loadSiteDataQueueSummary();
      setSiteDataQueue(summary);
      setSiteDataQueueNote(null);
    } catch {
      setSiteDataQueue(null);
      setSiteDataQueueNote('读取失败（本机站点数据数据库不可用）');
    } finally {
      setSiteDataQueueBusy(false);
    }
  }, []);

  const facade = useMemo(() => createExtensionCloudFacade(), []);
  const busy = busyAction != null;
  const loggedIn = Boolean(session?.accessToken);
  const normalizedDraft = useMemo(
    () => normalizeCloudBaseUrl(baseUrlDraft),
    [baseUrlDraft],
  );
  const connectionReady = Boolean(normalizedDraft);
  const baseUrlInvalid = baseUrlDraft.trim().length > 0 && !connectionReady;
  const configuredBaseUrl = normalizeCloudBaseUrl(settings?.baseUrl || '') || '未配置地址';
  const hasSavedCredentials = Boolean(settings?.accountIdentifier && settings?.accountPassword);
  // 登录已失效：已存凭据存在，且健康探测判定凭据无效，或自动连接尝试失败而服务在线
  const authInvalid =
    !loggedIn &&
    hasSavedCredentials &&
    (authProbe === 'invalid' ||
      (autoConnectionState === 'failed' && healthState === 'ok'));

  const setStatus = useCallback((text: string, tone: StatusTone) => {
    setBanner({ text, tone });
  }, []);

  // 自动同步最近失败留痕：挂载时读一次，之后经 storage.onChanged 实时刷新（SW 写入）
  useEffect(() => {
    let cancelled = false;
    const apply = (value: CloudAutoSyncFailure | null) => {
      if (!cancelled) setAutoSyncFailure(value);
    };
    void loadCloudAutoSyncFailure().then(apply).catch(() => apply(null));
    const onStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !(CLOUD_AUTO_SYNC_LAST_FAILURE_KEY in changes)) return;
      const raw = changes[CLOUD_AUTO_SYNC_LAST_FAILURE_KEY]?.newValue as
        | CloudAutoSyncFailure
        | undefined
        | null;
      const valid =
        raw
        && typeof raw.at === 'number'
        && typeof raw.code === 'string'
        && typeof raw.message === 'string';
      setAutoSyncFailure(valid ? raw : null);
    };
    try {
      chrome.storage.onChanged.addListener(onStorageChanged);
    } catch {
      // chrome 不可用时仅保留挂载时读取
    }
    return () => {
      cancelled = true;
      try {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      } catch {
        // ignore
      }
    };
  }, []);

  // 站点数据清理留痕：挂载时读一次即可（它是历史事实，不是会自愈的瞬时状态，
  // 由用户点「知道了」清除，故不再挂 storage 监听省一次 churn）
  useEffect(() => {
    let cancelled = false;
    const apply = (value: SiteDataPurgeNotice | null) => {
      if (!cancelled) setSiteDataPurge(value);
    };
    void loadSiteDataPurgeNotice().then(apply).catch(() => apply(null));
    return () => {
      cancelled = true;
    };
  }, []);

  // 游标读数：挂载读一次，之后每轮同步结束（syncReport 变化）再读一次
  useEffect(() => {
    void refreshCursorReadout();
  }, [refreshCursorReadout, syncReport]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const summary = await loadSiteDataQueueSummary();
        if (!cancelled) {
          setSiteDataQueue(summary);
          setSiteDataQueueNote(null);
        }
      } catch {
        if (!cancelled) setSiteDataQueueNote('读取失败（本机站点数据数据库不可用）');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [syncReport]);

  const withBusy = useCallback(async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    if (!loggedIn) {
      setDevices([]);
      return;
    }
    try {
      setDevices(await facade.listDevices());
    } catch {
      // token 可能过期
    }
  }, [facade, loggedIn]);

  const persistConnection = useCallback(async () => {
    try {
      const next = await facade.saveConnection({
        baseUrl: baseUrlDraft,
        deviceLabel: deviceLabelDraft,
        identifier: identifier.trim(),
        password,
      });
      setSettings(next);
      setBaseUrlDraft(next.baseUrl);
      setDeviceLabelDraft(next.deviceLabel);
      setConnDirty(false);
      return next;
    } catch (e) {
      const msg = humanizeCloudError(e);
      setStatus(msg, 'err');
      await toast('请填写有效的 Cloud 地址', 'warning');
      return null;
    }
  }, [baseUrlDraft, deviceLabelDraft, facade, identifier, password, setStatus]);

  const probeHealthUrl = useCallback(
    async (baseUrl: string, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      const root = normalizeCloudBaseUrl(baseUrl);
      if (!root) {
        setHealthState('err');
        setHealthDetail('地址无效');
        setAuthProbe(null);
        if (!silent) {
          setStatus('请填写有效的 Cloud 地址', 'err');
          await toast('地址无效', 'warning');
        }
        return false;
      }
      if (!silent) setHealthState('checking');
      try {
        const result = await facade.checkHealth(root);
        if (!result.ok) {
          setHealthState('err');
          setHealthDetail(result.detail);
          setAuthProbe(null);
          if (!silent) {
            setStatus('健康检查失败：请确认 Cloud 服务已启动且地址端口正确', 'err');
            await toast(result.detail === '地址无效' ? '地址无效' : '连接失败', 'error');
          }
          return false;
        }
        setHealthState('ok');
        setHealthDetail(result.detail);
        setAuthProbe(result.auth ?? null);
        if (!silent) {
          setStatus('已连通 Cloud 服务', 'ok');
          await toast('✓ 连接正常', 'success');
        }
        return true;
      } catch (e) {
        setHealthState('err');
        setHealthDetail('无法连接');
        if (!silent) {
          const msg = humanizeCloudError(e);
          setStatus(msg, 'err');
          await toast(msg, 'error');
        }
        return false;
      }
    },
    [facade, setStatus],
  );

  const refreshCloudVersion = useCallback(async (baseUrl: string) => {
    const root = normalizeCloudBaseUrl(baseUrl);
    if (!root) {
      setCloudVersion(null);
      return;
    }
    // 静默拉取：/version 是 Cloud 公开端点，失败不影响页面其它功能。
    const info = await facade.fetchCloudVersion(root);
    setCloudVersion(info);
  }, [facade]);

  const runSyncWithProgress = useCallback(async (showProgress = true, opts: { full?: boolean } = {}): Promise<SyncReport> => {
    const controller = showProgress ? new AbortController() : null;
    if (controller) syncAbortControllerRef.current = controller;
    if (showProgress) setSyncProgress({ open: true, stage: 'preparing' });
    try {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      const result = await facade.syncNow({
        signal: controller?.signal,
        // 手动按钮=全量兜底（本机全量整包对账）；登录/自动链路保持增量语义
        forceFullSnapshot: opts.full === true,
        onProgress: (event) => {
          if (!showProgress) return;
          setSyncProgress({ open: true, stage: event.stage, event });
        },
      });
      const report: SyncReport = { ...result, finishedAt: Date.now() };
      setSyncReport(report);
      if (showProgress) setSyncProgress({ open: true, stage: 'complete', report });
      setStatus(
        result.message || `同步完成：↑${result.pushed} ↓${result.pulled}`,
        result.code === 'SYNC_PARTIAL' ? 'warn' : 'ok',
      );
      try {
        setDevices(await facade.listDevices());
      } catch {
        // 同步成功不依赖设备列表刷新
      }
      return report;
    } finally {
      if (controller && syncAbortControllerRef.current === controller) {
        syncAbortControllerRef.current = null;
      }
    }
  }, [facade, setStatus]);

  const loginAndSync = useCallback(async (showProgress = true) => {
    if (!identifier.trim() || !password) {
      throw new Error('请填写账号与密码');
    }
    const state = await facade.login({ identifier: identifier.trim(), password });
    setSettings(state.settings);
    setAutoSync(state.autoSync);
    setSession(state.session);
    setDevices(state.devices);
    setShowPassword(false);
    void refreshCloudVersion(state.settings.baseUrl);
    await runSyncWithProgress(showProgress);
  }, [facade, identifier, password, refreshCloudVersion, runSyncWithProgress]);

  // 仅挂载加载一次，避免输入被 effect 覆盖
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let loadedSettings: CloudConnectionSettings | null = null;
      try {
        const state = await facade.loadState();
        if (cancelled) return;
        loadedSettings = state.settings;
        setSettings(state.settings);
        setBaseUrlDraft(state.settings.baseUrl);
        setDeviceLabelDraft(state.settings.deviceLabel);
        setIdentifier(state.settings.accountIdentifier || '');
        setPassword(state.settings.accountPassword || '');
        setAutoSync(state.autoSync);
        setSession(state.session);
        setDevices(state.devices);
      } finally {
        if (!cancelled) setLoading(false);
      }
      if (cancelled || !loadedSettings) return;
      if (normalizeCloudBaseUrl(loadedSettings.baseUrl)) {
        void probeHealthUrl(loadedSettings.baseUrl, { silent: true });
        void refreshCloudVersion(loadedSettings.baseUrl);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [facade, probeHealthUrl, refreshCloudVersion]);

  useEffect(() => {
    if (loading || !loggedIn) return;
    void refreshDevices();
  }, [loading, loggedIn, session?.accessToken, refreshDevices]);

  const onSaveConnection = () =>
    void withBusy('save', async () => {
      try {
        const saved = await persistConnection();
        if (!saved) return;
        // 保存仅更新连接草稿；登录与同步分别由测试连接和摘要卡操作触发。
        autoConnectAttemptRef.current = `${saved.updatedAt}:${saved.baseUrl}:${saved.accountIdentifier}`;
        setAutoConnectionState('idle');
        setStatus('连接配置已保存，请使用摘要卡中的“立即同步”', 'ok');
        await toast('✓ 连接配置已保存', 'success');
      } catch (e) {
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
      }
    });

  const onTestConnection = () =>
    void withBusy('test', async () => {
      try {
        if (!identifier.trim() || !password) {
          setStatus('请填写账号与密码', 'err');
          await toast('请填写账号与密码', 'warning');
          return;
        }
        const saved = await persistConnection();
        if (!saved) return;
        const ok = await probeHealthUrl(saved.baseUrl, { silent: true });
        if (!ok) {
          setStatus('无法连接 Cloud，请先确认地址与服务状态', 'err');
          await toast('连接失败', 'error');
          return;
        }
        void refreshCloudVersion(saved.baseUrl);
        const state = await facade.login({ identifier: identifier.trim(), password });
        setSettings(state.settings);
        setAutoSync(state.autoSync);
        setSession(state.session);
        setDevices(state.devices);
        setShowPassword(false);
        setStatus('测试连接成功，尚未执行同步', 'ok');
        await toast('✓ 连接正常，未执行同步', 'success');
      } catch (e) {
        const invalidCredentials = isCredentialInvalidError(e);
        const msg = invalidCredentials
          ? 'Cloud 地址可连通，但账号或密码无效（若改过密码，请更新后重试）'
          : humanizeCloudError(e);
        setStatus(msg, 'err');
        await toast(invalidCredentials ? '账号或密码无效' : msg, 'error');
      }
    });

  const openConnectionEditor = () => {
    if (!settings) return;
    setBaseUrlDraft(settings.baseUrl);
    setDeviceLabelDraft(settings.deviceLabel);
    setIdentifier(settings.accountIdentifier || '');
    setPassword(settings.accountPassword || '');
    setShowPassword(false);
    setConnDirty(false);
    setConnectionEditorOpen(true);
  };

  const closeConnectionEditor = () => {
    if (!settings || busyAction) return;
    setBaseUrlDraft(settings.baseUrl);
    setDeviceLabelDraft(settings.deviceLabel);
    setIdentifier(settings.accountIdentifier || '');
    setPassword(settings.accountPassword || '');
    setShowPassword(false);
    setConnDirty(false);
    setConnectionEditorOpen(false);
  };

  // 兼容旧版本只保存账号密码但尚未建立本机会话的用户：进入设置后自动恢复并同步一次。
  useEffect(() => {
    if (loading || loggedIn || !settings || busyAction) return;
    if (!settings.accountIdentifier || !settings.accountPassword) return;
    const attemptKey = `${settings.updatedAt}:${settings.baseUrl}:${settings.accountIdentifier}`;
    if (autoConnectAttemptRef.current === attemptKey) return;
    autoConnectAttemptRef.current = attemptKey;
    setAutoConnectionState('connecting');
    void withBusy('auto-connect', async () => {
      try {
        if (!await probeHealthUrl(settings.baseUrl, { silent: true })) {
          setAutoConnectionState('failed');
          setStatus('自动连接失败：请检查 Cloud 服务地址', 'err');
          return;
        }
        await loginAndSync(false);
        setAutoConnectionState('idle');
        setStatus('已自动登录并完成首次同步', 'ok');
      } catch (e) {
        setAutoConnectionState('failed');
        const msg = isCredentialInvalidError(e)
          ? 'Cloud 密码可能已变更：请在「编辑连接」中更新账号密码后，使用「测试连接」验证'
          : `自动连接或同步失败：${humanizeCloudError(e)}`;
        setStatus(msg, 'err');
      }
    });
  }, [busyAction, loading, loggedIn, loginAndSync, probeHealthUrl, setStatus, settings, withBusy]);

  const onReconnect = () => {
    if (busy || !hasSavedCredentials) return;
    void withBusy('reconnect', async () => {
      setAutoConnectionState('connecting');
      try {
        if (!await probeHealthUrl(settings?.baseUrl || '', { silent: true })) {
          setAutoConnectionState('failed');
          setStatus('重新连接失败：请检查 Cloud 服务地址', 'err');
          return;
        }
        await loginAndSync(true);
        setAutoConnectionState('idle');
        setStatus('已重新连接并完成同步', 'ok');
      } catch (e) {
        setAutoConnectionState('failed');
        setStatus(`重新连接或同步失败：${humanizeCloudError(e)}`, 'err');
      }
    });
  };

  const onLogout = () =>
    void withBusy('logout', async () => {
      try {
        const state = await facade.logout();
        setSettings(state.settings);
        setAutoSync(state.autoSync);
        setSession(state.session);
        setDevices(state.devices);
        setSyncReport(null);
        setStatus('已退出本机 Cloud 会话', 'ok');
        await toast('已退出登录', 'info');
      } catch (e) {
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
        await toast(msg, 'error');
      }
    });

  const onRefreshDevices = () =>
    void withBusy('devices', async () => {
      try {
        const list = await facade.listDevices();
        setDevices(list);
        setStatus(`设备列表已更新（${list.length} 台）`, 'ok');
        await toast(`✓ 已刷新 ${list.length} 台设备`, 'success');
      } catch (e) {
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
        await toast(msg, 'error');
      }
    });

  const onRevokeDevice = async (device: DeviceInfo): Promise<void> => {
    if (!settings) return;
    if (device.id === settings.deviceId) {
      setStatus('不能移除本机设备，请使用「退出登录」', 'warn');
      void toast('不能踢出本机设备', 'warning');
      return;
    }
    const label = device.label || device.id.slice(0, 8);
    const confirmed = await showConfirm({
      title: '移除设备',
      message: `确定踢出设备「${label}」？\n该设备需重新登录后才能同步。`,
      type: 'danger',
      confirmText: '移除设备',
    });
    if (!confirmed) {
      return;
    }
    void withBusy(`revoke:${device.id}`, async () => {
      try {
        setDevices(await facade.revokeDevice(device.id));
        setStatus(`已踢出「${label}」`, 'ok');
        await toast(`✓ 已踢出 ${label}`, 'success');
      } catch (e) {
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
        await toast(msg, 'error');
      }
    });
  };

  // 可观测性 C：显式「游标归零并重拉」——唯一的与云对账自愈入口，严禁任何自动路径调用
  const onResetCursors = async () => {
    if (busy) return;
    const confirmed = await showConfirm({
      title: '游标归零并重拉',
      message:
        '将清除本地全部类型同步游标，并立即执行一次全量同步：云端会把全部历史条目重新下发一遍。'
        + '数据量大时耗时与流量明显升高，仅在怀疑本地与云端数据不一致时使用。确定继续吗？',
      type: 'danger',
      confirmText: '归零并重拉',
    });
    if (!confirmed) return;
    await withBusy('sync', async () => {
      try {
        await clearCloudSyncCursors();
        // 重拉后必须复位停摆计数，否则旧的停摆轮次会立刻再次报警
        await resetStarvationWatch();
        await runSyncWithProgress(true, { full: true });
        void toast('已清除游标并触发全量重拉', 'success');
      } catch (e) {
        if (isAbortError(e)) {
          setStatus('同步已取消（游标已清除，下次同步仍会全量下发）', 'warn');
          return;
        }
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
        setSyncProgress({ open: true, stage: 'error', error: msg });
      }
    });
  };

  const onSyncNow = () => {
    if (!loggedIn || busy) return;
    void withBusy('sync', async () => {
      try {
        await runSyncWithProgress(true, { full: true });
      } catch (e) {
        if (isAbortError(e)) {
          setStatus('同步已取消', 'warn');
          return;
        }
        const msg = humanizeCloudError(e);
        setStatus(msg, 'err');
        setSyncProgress({ open: true, stage: 'error', error: msg });
      }
    });
  };

  const onCancelSync = () => {
    syncAbortControllerRef.current?.abort();
    setSyncProgress((state) => ({ ...state, open: false, stage: 'cancelled' }));
    setStatus('正在取消同步请求…', 'busy');
  };

  const onToggleAutoSync = (enabled: boolean) =>
    void withBusy('auto', async () => {
      const next = await facade.setAutoSync({ enabled });
      setAutoSync(next);
      setStatus(enabled ? '已开启后台自动同步' : '已关闭后台自动同步', 'ok');
      await toast(enabled ? '✓ 已开启自动同步' : '已关闭自动同步', 'info');
    });

  const onChangeInterval = (value: string) =>
    void withBusy('auto', async () => {
      const minutes = Number(value);
      const next = await facade.setAutoSync({ intervalMinutes: minutes });
      setAutoSync(next);
      setStatus(`自动同步间隔：${next.intervalMinutes} 分钟`, 'ok');
      await toast(`✓ 间隔已设为 ${next.intervalMinutes} 分钟`, 'success');
    });

  if (loading || !settings) {
    return (
      <SettingsPageFrame
        title="Cloud 多端同步"
        description="连接自建 JavdBviewed-Cloud，多端共享用户资产"
        rootDataAttrs={{ 'data-cloud-settings-react': '1' }}
      >
        <div className="flex items-center gap-3 rounded-[var(--radius-3)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-6 shadow-[var(--shadow-1)]">
          <span className="inline-block h-4 w-4 animate-pulse rounded-full bg-[var(--color-primary)]/60" />
          <div>
            <p className="m-0 text-sm font-semibold text-[var(--color-fg)]">正在加载 Cloud 设置…</p>
            <p className="mt-1 mb-0 text-[12.5px] text-[var(--color-fg-muted)]">
              读取本机连接配置与登录会话
            </p>
          </div>
        </div>
      </SettingsPageFrame>
    );
  }

  const loginDetail = loggedIn
    ? `${settings.deviceLabel}${session?.userId ? ` · ${shortId(session.userId, 10)}` : ''}`
    : '登录后可同步用户资产';

  return (
    <SettingsPageFrame
      title="Cloud 多端同步"
      description="多浏览器 / 多端共用的账号数据中枢。与 WebDAV 冷备份并存，互不替代。"
      rootDataAttrs={{ 'data-cloud-settings-react': '1' }}
      sectionNavItems={CLOUD_SECTION_NAV_ITEMS}
    >
      <div id="cloud-settings" className="cloud-settings">
        <SettingsHighlightNotice title="Cloud 功能仍在测试中">
          多端同步已开放给自建服务使用。首次使用请先阅读{' '}
          <a
            href="https://docs.we-together.club/download/#cloud-deploy"
            target="_blank"
            rel="noopener noreferrer"
          >
            Cloud 部署文档
          </a>{' '}，完成服务部署后再连接。仍可能遇到连接、合并或兼容问题；遇到异常可以到{' '}
          <a
            href="https://github.com/JavdBviewed/JavdBviewed/issues"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub Issues
          </a>{' '}
          反馈现象、截图和日志。
        </SettingsHighlightNotice>

        {/* 总览条 */}
      <div id={CLOUD_SECTION_IDS.overview} className="cloud-overview-grid">
        <OverviewCard
          label="服务"
          badge={healthBadge(healthState)}
          detail={healthDetail}
          meta={cloudVersion ? `${configuredBaseUrl} · Cloud ${cloudVersion.version}` : configuredBaseUrl}
        />
        <OverviewCard
          label="登录"
          badge={
            loggedIn ? (
              <Badge tone="success">已登录</Badge>
            ) : (
              <Badge tone="warning">未登录</Badge>
            )
          }
          detail={loginDetail}
          meta={loggedIn ? '本机会话有效' : settings.accountIdentifier ? '已保存账号，将自动连接并同步' : '完成下方账号登录'}
        />
        <OverviewCard
          label="上次同步"
          badge={
            syncReport ? (
              <Badge
                tone={
                  syncReport.code === 'SYNC_PARTIAL'
                    ? 'warning'
                    : syncReport.code === 'SYNC_EMPTY'
                      ? 'neutral'
                      : 'primary'
                }
              >
                {syncCodeLabel(syncReport.code)}
              </Badge>
            ) : (
              <Badge tone="neutral">尚无</Badge>
            )
          }
          detail={
            syncReport
              ? `↑${syncReport.stats?.uploaded ?? syncReport.pushed}  ↓${syncReport.stats?.downloaded ?? syncReport.pulled}${syncReport.stats?.rejected ? `  ⚠冲突 ${syncReport.stats.rejected}` : ''}`
              : loggedIn
                ? '点击「立即同步」'
                : '登录后可用'
          }
          meta={syncReport ? formatTime(syncReport.finishedAt) : '—'}
        />
      </div>

      {banner ? (
        <div
          className={`cloud-banner flex items-start gap-2 rounded-[var(--radius-2)] border px-3.5 py-2.5 text-[13px] leading-snug shadow-[var(--shadow-1)] ${bannerClass(banner.tone)}`}
          role="status"
        >
          {busy ? (
            <span className="mt-1 inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-current" />
          ) : (
            <span className="mt-0.5 shrink-0 text-[14px]" aria-hidden>
              {banner.tone === 'err' ? '!' : banner.tone === 'warn' ? '△' : '✓'}
            </span>
          )}
          <span className="min-w-0 flex-1">{banner.text}</span>
          <button
            type="button"
            className="shrink-0 text-[12px] opacity-70 hover:opacity-100"
            onClick={() => setBanner(null)}
            aria-label="关闭提示"
          >
            关闭
          </button>
        </div>
      ) : null}

      {autoSyncFailure ? (
        <Callout tone="warn" title="自动同步最近失败">
          <p className="m-0 text-[var(--color-fg)]">
            {formatTime(autoSyncFailure.at)} · 原因码 <code>{autoSyncFailure.code || 'AUTO_SYNC'}</code>：{autoSyncFailure.message}
          </p>
          <p className="cloud-sync-hint mt-1.5 mb-0">
            自动同步已静默停摆。下次同步成功后本提示自动消失；怀疑与云端不一致可用下方「游标归零并重拉」自愈。
          </p>
        </Callout>
      ) : null}

      {siteDataPurge ? (
        <Callout tone="warn" title="已丢弃失效服务端的站点数据状态">
          <p className="m-0 text-[var(--color-fg)]">
            {formatTime(siteDataPurge.at)} · 服务端 <code>{siteDataPurge.hosts.join('、') || '未知'}</code>
            ：待发变更 {siteDataPurge.actions} 条（其中未发送 {siteDataPurge.pending} 条）、缓存记录 {siteDataPurge.records} 条已清除
          </p>
          <p className="cloud-sync-hint mt-1.5 mb-0">
            连接地址、云端账号或本机设备标识变化后，旧身份下的站点数据状态不会再发送，也不会与新账号混用；
            本机作品记录与站点标记本身不受影响。若这并非你预期的变化，请先确认当前连接的服务端与账号。
          </p>
          <button
            type="button"
            className="cloud-sync-btn"
            onClick={() => {
              void clearSiteDataPurgeNotice().then(() => setSiteDataPurge(null));
            }}
          >
            知道了
          </button>
        </Callout>
      ) : null}

      {/* 同步设置 */}
      {loggedIn ? (
        <SettingSection
          id={CLOUD_SECTION_IDS.sync}
          title="同步设置"
          description="手动同步在「连接服务」摘要卡中执行。"
          contentClassName="cloud-sync-grid"        >
          <SettingToggleRow
            id="cloud-auto-sync"
            label="后台自动同步"
            description="扩展后台按间隔执行（浏览器需允许扩展后台运行）"
            checked={autoSync.enabled}
            disabled={busy}
            className="cloud-sync-span"
            onChange={(checked) => onToggleAutoSync(checked)}
          />
          <SettingField id="cloud-auto-interval" label="同步间隔" className="cloud-sync-field">
            <SettingSelect
              id="cloud-auto-interval"
              value={String(autoSync.intervalMinutes)}
              options={INTERVAL_OPTIONS}
              disabled={busy || !autoSync.enabled}
              onChange={(v) => onChangeInterval(v)}
            />
          </SettingField>

          <div className="cloud-sync-span flex min-w-0 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void onResetCursors()}
              >
                游标归零并重拉
              </Button>
              <span className="cloud-sync-hint">仅手动自愈用；不会自动触发</span>
            </div>
            <p className="cloud-sync-hint m-0">
              清除本地全部类型同步游标后立即执行一次全量同步，云端将重新下发全部历史条目；数据量大时耗时与流量明显升高。
            </p>
          </div>

          <div className="cloud-sync-span min-w-0">
            <p className="cloud-sync-hint m-0">
              <strong className="text-[var(--color-fg)]">本机游标对账</strong>
              {'：'}
              {cursorReadout === null
                ? '读取中…'
                : cursorReadout.shape === 'absent'
                  ? '本机暂无游标（下次同步按全量下载）'
                  : Object.keys(cursorReadout.cursors).length === 0
                    ? cursorReadout.shape === 'envelope'
                      ? `游标归属账号 …${(cursorReadout.ownerUserId || '').slice(-6)}，但各类型游标均为空`
                      : '游标记录为空'
                    : `${Object.entries(cursorReadout.cursors)
                        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
                        .map(([type, seq]) => `${type} ${seq}`)
                        .join(' / ')}${
                        cursorReadout.ownerUserId
                          ? `（归属 …${cursorReadout.ownerUserId.slice(-6)}）`
                          : '（旧格式，无归属戳）'
                      }`}
            </p>
            {cursorReadout && cursorReadout.shape === 'flat' ? (
              <p className="cloud-sync-hint m-0">
                游标仍是旧格式{cursorReadout.hasStrayMarker ? '（含被旧版本写回的残留标记）' : ''}，
                升级到带归属戳的版本并完成一次同步后会自动改写。
              </p>
            ) : null}
            {cursorReadout && cursorReadout.ownerMatchesSession === false ? (
              <p className="cloud-sync-hint m-0">
                游标归属的云端账号与当前登录账号不一致——本机游标对新库无效，
                怀疑数据对不上时用上方「游标归零并重拉」自愈。
              </p>
            ) : null}
          </div>

          <div className="cloud-sync-span min-w-0">
            <p className="cloud-sync-hint m-0">
              <strong className="text-[var(--color-fg)]">站点数据待发队列</strong>
              {'：'}
              {siteDataQueueNote
                ? siteDataQueueNote
                : siteDataQueue === null
                  ? '读取中…'
                  : siteDataQueue.endpoints.length === 0
                    ? '本机没有站点数据队列（尚未与任何服务端协商过分区分区）'
                    : `${siteDataQueue.endpoints.length} 路服务端身份，合计待发 ${siteDataQueue.endpoints.reduce((n, r) => n + r.totals.outboxPending, 0)} 条 / 隔离 ${siteDataQueue.endpoints.reduce((n, r) => n + r.totals.outboxIsolated, 0)} 条`}
              {siteDataQueue && siteDataQueue.source === 'local' ? '（本地直读，未能确认哪一路在用）' : null}
            </p>
            {siteDataQueue && siteDataQueue.endpoints.length > 0 ? (
              <ul className="cloud-sync-hint m-0 pl-4">
                {siteDataQueue.endpoints.map((row) => (
                  <li key={`${row.host}-${row.instanceId}`}>
                    {row.host} · 实例 {row.instanceId} · 账号 …{row.accountIdTail}
                    {row.isCurrent === true ? '（当前在用）' : row.isCurrent === false ? '（已失效，下个同步周期会清）' : ''}
                    {'：待发 '}{row.totals.outboxPending} / 隔离 {row.totals.outboxIsolated} · 记录 {row.totals.records}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="cloud-sync-actions">
              <Button
                variant="secondary"
                size="sm"
                disabled={siteDataQueueBusy}
                onClick={() => void refreshSiteDataQueue()}
              >
                刷新队列概览
              </Button>
              <span className="cloud-sync-hint">只读本机队列，不发网络请求</span>
            </div>
          </div>

          <CloudSyncHelp />

          <div className="cloud-sync-span min-w-0">
            {syncReport ? <SyncResultPanel report={syncReport} /> : <EmptySyncHint />}
          </div>
        </SettingSection>
      ) : (
        <Callout tone="info" title="开始使用">
          <p className="m-0 text-[var(--color-fg)]">
            在下方「连接服务」中填写地址、测试连接并登录账号，完成后可直接从服务摘要卡同步。
          </p>
          <p className="cloud-sync-hint mt-1.5 mb-0">
            本机 Docker 默认地址多为 <code className="text-[var(--color-fg)]">http://127.0.0.1:18080</code>
            （Windows 常占用 8080）。
          </p>
        </Callout>
      )}

      {/* 连接 */}
      <SettingSection
        id={CLOUD_SECTION_IDS.connection}
        title="连接服务"
        description="当前仅支持一个自建 Cloud 服务；连接参数在编辑弹窗中统一管理。"
      >
        <CloudConnectionSummary
          baseUrl={configuredBaseUrl}
          healthState={healthState}
          healthDetail={healthDetail}
          cloudVersion={cloudVersion}
          loggedIn={loggedIn}
          authInvalid={authInvalid}
          hasSavedCredentials={hasSavedCredentials}
          autoConnectionState={autoConnectionState}
          deviceLabel={settings.deviceLabel || '未命名设备'}
          syncBusy={busyAction === 'sync'}
          disabled={busy}
          onEdit={openConnectionEditor}
          onReLogin={openConnectionEditor}
          onReconnect={onReconnect}
          onSync={onSyncNow}
        />

        <CloudConnectionEditDialog
          open={connectionEditorOpen}
          baseUrlDraft={baseUrlDraft}
          deviceLabelDraft={deviceLabelDraft}
          deviceId={settings.deviceId}
          baseUrlInvalid={baseUrlInvalid}
          connectionReady={connectionReady}
          connDirty={connDirty}
          busyAction={busyAction}
          loggedIn={loggedIn}
          session={session}
          identifier={identifier}
          password={password}
          showPassword={showPassword}
          onBaseUrlChange={(value) => {
            setBaseUrlDraft(value);
            setConnDirty(true);
          }}
          onDeviceLabelChange={(value) => {
            setDeviceLabelDraft(value);
            setConnDirty(true);
          }}
          onIdentifierChange={(value) => {
            setIdentifier(value);
            setConnDirty(true);
          }}
          onPasswordChange={(value) => {
            setPassword(value);
            setConnDirty(true);
          }}
          onTogglePassword={() => setShowPassword((value) => !value)}
          onClose={closeConnectionEditor}
          onSave={onSaveConnection}
          onTestConnection={onTestConnection}
          onLogout={onLogout}
        />
      </SettingSection>

      {/* 设备 */}
      <SettingSection
        id={CLOUD_SECTION_IDS.devices}
        title="已登录设备"
        description="同一 Cloud 账号下的客户端。可踢出其它设备（本机请用退出登录）。"
      >
        <div className="flex flex-wrap gap-2 px-2 py-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy || !loggedIn}
            onClick={() => onRefreshDevices()}
          >
            <i className="fas fa-sync-alt" aria-hidden="true" />{' '}
            {busyAction === 'devices' ? '刷新中…' : '刷新列表'}
          </Button>
        </div>
        {!loggedIn ? (
          <p className="px-3 py-2 text-[13px] text-[var(--color-fg-muted)]">登录后显示设备</p>
        ) : devices.length === 0 ? (
          <p className="px-3 py-2 text-[13px] text-[var(--color-fg-muted)]">
            暂无设备数据，可点刷新
          </p>
        ) : (
          <ul className="m-0 list-none space-y-2.5 px-2 pb-2">
            {devices.map((d) => {
              const isCurrent = d.id === settings.deviceId;
              const revoking = busyAction === `revoke:${d.id}`;
              return (
                <li
                  key={d.id}
                  className={`cloud-device-item rounded-[var(--radius-2)] border px-3 py-2.5 ${
                    isCurrent
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary-soft,#eef5ff)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface)]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[13.5px] font-semibold text-[var(--color-fg)]">
                        <span className="truncate">{d.label || '未命名设备'}</span>
                        {isCurrent ? <Badge tone="primary">本机</Badge> : null}
                        <Badge tone="neutral">{d.clientType || 'client'}</Badge>
                      </div>
                      <p className="mt-1 mb-0 text-[12px] leading-snug text-[var(--color-fg-muted)]">
                        {d.platform ? d.platform.slice(0, 80) : '无平台信息'}
                      </p>
                      <p className="mt-0.5 mb-0 text-[11.5px] text-[var(--color-fg-muted)]">
                        最近活跃 {formatDeviceTime(d.lastSeenAt)}
                        {d.createdAt ? ` · 注册 ${formatDeviceTime(d.createdAt)}` : ''}
                      </p>
                    </div>
                    {!isCurrent ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => onRevokeDevice(d)}
                      >
                        <i className="fas fa-user-slash" aria-hidden="true" />{' '}
                        {revoking ? '踢出中…' : '踢出'}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingSection>

      {/* 说明：常显，不折叠 */}
      <div id={CLOUD_SECTION_IDS.scope} className="cloud-scope-card">
        <div className="text-[13px] font-bold text-[var(--color-fg)]">同步范围与说明</div>
        <div className="mt-2 space-y-2 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">
          <p className="m-0">
            <span className="font-semibold text-[var(--color-fg)]">会同步：</span>
            视频状态、演员、清单、新作品与订阅、资料、搜索方案、部分显示/同步偏好。
          </p>
          <p className="m-0">
            <span className="font-semibold text-[var(--color-fg)]">不会同步：</span>
            运行/磁力日志、磁力缓存、Emby 本机库、遥测与登录会话令牌。
          </p>
          <p className="m-0">
            <span className="font-semibold text-[var(--color-fg)]">WebDAV：</span>
            仍是冷备份兜底，与 Cloud live 同步并存。Device ID 与关于页一致。
          </p>
        </div>
      </div>
      <CloudSyncProgressDialog
        state={syncProgress}
        onClose={() => setSyncProgress((state) => ({ ...state, open: false }))}
        onCancel={onCancelSync}
        onRetry={onSyncNow}
      />
      </div>
    </SettingsPageFrame>
  );
}

/* ---------- presentational helpers ---------- */

function CloudConnectionSummary(props: {
  baseUrl: string;
  healthState: HealthState;
  healthDetail: string;
  cloudVersion?: CloudVersionInfo | null;
  loggedIn: boolean;
  authInvalid: boolean;
  hasSavedCredentials: boolean;
  autoConnectionState: AutoConnectionState;
  deviceLabel: string;
  syncBusy: boolean;
  disabled: boolean;
  onEdit: () => void;
  onReLogin: () => void;
  onReconnect: () => void;
  onSync: () => void;
}) {
  return (
    <div className="cloud-connection-summary mx-2 mb-2 rounded-[var(--radius-2)] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-bold text-[var(--color-fg)]" title={props.baseUrl}>
            {props.baseUrl}
          </div>
          <dl className="mt-2 mb-0 grid gap-x-5 gap-y-2 text-[12px] sm:grid-cols-3">
            <div>
              <dt className="text-[var(--color-fg-muted)]">健康状态</dt>
              <dd className="cloud-readonly-value m-0 mt-1" title={props.healthDetail}>
                {healthBadge(props.healthState)}
                <span className="truncate">{props.healthDetail}</span>
              </dd>
            </div>
            <div>
              <dt className="text-[var(--color-fg-muted)]">登录状态</dt>
              <dd className="cloud-readonly-value m-0 mt-1">
                <span className="truncate">
                  {props.loggedIn ? '已登录' : props.authInvalid ? '登录已失效' : '未登录'}
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-[var(--color-fg-muted)]">本机设备名</dt>
              <dd className="cloud-readonly-value m-0 mt-1" title={props.deviceLabel}>
                <span className="truncate">{props.deviceLabel}</span>
              </dd>
            </div>
            {props.cloudVersion ? (
              <div>
                <dt className="text-[var(--color-fg-muted)]">Cloud 版本</dt>
                <dd
                  className="cloud-readonly-value m-0 mt-1"
                  title={`Cloud ${props.cloudVersion.version}${props.cloudVersion.shortCommit ? `（commit ${props.cloudVersion.shortCommit}）` : ''}`}
                >
                  <span className="truncate">
                    {props.cloudVersion.version}
                    {props.cloudVersion.shortCommit ? (
                      <span className="ml-1 text-[var(--color-fg-muted)]">
                        {props.cloudVersion.shortCommit}
                      </span>
                    ) : null}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={props.disabled || (!props.loggedIn && !props.hasSavedCredentials)}
            title={
              props.loggedIn
                ? '全量同步：上传本机全部数据并与云端对账（日常改动会自动增量同步）'
                : props.authInvalid
                  ? '已保存的密码可能已失效，点击打开编辑连接更新账号密码'
                  : props.autoConnectionState === 'connecting'
                    ? '正在自动连接并同步'
                    : props.hasSavedCredentials
                      ? '重新连接并同步 Cloud'
                      : '请先配置账号密码'
            }
            onClick={
              props.loggedIn
                ? props.onSync
                : props.authInvalid
                  ? props.onReLogin
                  : props.hasSavedCredentials ? props.onReconnect : props.onEdit
            }
          >
            <i className="fas fa-sync-alt" aria-hidden="true" />{' '}
            {props.autoConnectionState === 'connecting'
              ? '正在自动连接…'
              : props.syncBusy
                ? '同步中…'
                : props.loggedIn
                  ? '立即同步'
                  : props.authInvalid
                    ? '重新登录'
                    : props.hasSavedCredentials ? '重新连接' : '配置账号'}
          </Button>
          <Button variant="secondary" size="sm" disabled={props.disabled} onClick={props.onEdit}>
            <i className="fas fa-edit" aria-hidden="true" /> 编辑连接
          </Button>
        </div>
      </div>
    </div>
  );
}

function CloudConnectionEditDialog(props: {
  open: boolean;
  baseUrlDraft: string;
  deviceLabelDraft: string;
  deviceId: string;
  baseUrlInvalid: boolean;
  connectionReady: boolean;
  connDirty: boolean;
  busyAction: string | null;
  loggedIn: boolean;
  session: CloudSessionRecord | null;
  identifier: string;
  password: string;
  showPassword: boolean;
  onBaseUrlChange: (value: string) => void;
  onDeviceLabelChange: (value: string) => void;
  onIdentifierChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onTogglePassword: () => void;
  onClose: () => void;
  onSave: () => void;
  onTestConnection: () => void;
  onLogout: () => void;
}) {
  const connectionBusy = props.busyAction != null;

  return (
    <Modal
      open={props.open}
      title="连接服务"
      onClose={props.onClose}
      className="cloud-connection-edit-modal max-h-[calc(100vh-2rem)] !max-w-3xl overflow-y-auto"
      footer={
        <>
          <Button variant="secondary" disabled={connectionBusy} onClick={props.onClose}>
            <i className="fas fa-times" aria-hidden="true" /> 取消
          </Button>
          <Button
            variant="primary"
            disabled={connectionBusy || !props.connectionReady}
            onClick={props.onSave}
          >
            <i className="fas fa-save" aria-hidden="true" />{' '}
            {props.busyAction === 'save' ? '保存中…' : '保存连接'}
          </Button>
        </>
      }
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <SettingField
          id="cloud-base-url"
          label="Cloud 地址"
          description={
            props.baseUrlInvalid
              ? '地址格式无效'
              : props.connDirty
                ? '有未保存修改'
                : '例 http://127.0.0.1:18080'
          }
        >
          <Input
            id="cloud-base-url"
            value={props.baseUrlDraft}
            invalid={props.baseUrlInvalid}
            onChange={(event) => props.onBaseUrlChange(event.currentTarget.value)}
            placeholder="http://127.0.0.1:18080"
            autoComplete="off"
            spellCheck={false}
            disabled={connectionBusy}
          />
        </SettingField>
        <SettingField
          id="cloud-device-label"
          label="本机设备名称"
          description="出现在已登录设备列表"
        >
          <Input
            id="cloud-device-label"
            value={props.deviceLabelDraft}
            onChange={(event) => props.onDeviceLabelChange(event.currentTarget.value)}
            placeholder="浏览器扩展"
            autoComplete="off"
            disabled={connectionBusy}
          />
        </SettingField>
        <div className="sm:col-span-2 rounded-[var(--radius-2)] border border-[var(--color-border)] bg-[var(--color-bg-muted,#f4f5f7)] px-3 py-2">
          <div className="text-[12px] font-semibold text-[var(--color-fg-muted)]">设备 ID</div>
          <p className="mt-1 mb-0 break-all font-mono text-[11.5px] text-[var(--color-fg)]">
            {props.deviceId}
          </p>
          <p className="mt-1 mb-0 text-[11.5px] leading-snug text-[var(--color-fg-muted)]">
            与「关于」页 / WebDAV 的 Device ID 为同一本机身份。
          </p>
        </div>
        {props.connDirty ? (
          <span className="sm:col-span-2 text-[12px] text-[var(--color-warning,#d68910)]">
            当前修改尚未保存
          </span>
        ) : null}
      </div>
      <div className="mt-5 border-t border-[var(--color-border)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-bold text-[var(--color-fg)]">账号与会话</div>
            <p className="mt-0.5 mb-0 text-[12px] leading-snug text-[var(--color-fg-muted)]">
              {props.loggedIn
                ? '当前浏览器已连接到该 Cloud 账号。'
                : '填写 Cloud 管理员账号后，测试连接成功即可从服务摘要卡同步。'}
            </p>
          </div>
          {props.loggedIn ? <Badge tone="success">已登录</Badge> : <Badge tone="warning">未登录</Badge>}
        </div>
        {props.loggedIn ? (
          <div className="mt-3 rounded-[var(--radius-2)] border border-[var(--color-success,#27ae60)]/30 bg-[var(--color-success,#27ae60)]/8 px-3 py-2.5">
            <dl className="m-0 grid gap-2 text-[12px] sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-[var(--color-fg-muted)]">用户 ID</dt>
                <dd className="m-0 mt-0.5 truncate font-mono text-[var(--color-fg)]">{props.session?.userId || '—'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[var(--color-fg-muted)]">登录状态</dt>
                <dd className="m-0 mt-0.5 font-semibold text-[var(--color-success,#1e8449)]">本机会话有效</dd>
              </div>
            </dl>
            <div className="mt-3">
              <Button type="button" variant="ghost" size="sm" disabled={connectionBusy} onClick={props.onLogout}>
                {props.busyAction === 'logout' ? '退出中…' : '退出登录'}
              </Button>
            </div>
            <p className="mt-2 mb-0 text-[11.5px] leading-relaxed text-[var(--color-fg-muted)]">
              修改账号或密码后，请先测试连接并保存配置。Cloud 改密会使旧会话失效。
            </p>
          </div>
        ) : null}
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <SettingField id="cloud-identifier" label="账号">
            <Input
              id="cloud-identifier"
              value={props.identifier}
              onChange={(event) => props.onIdentifierChange(event.currentTarget.value)}
              placeholder="admin"
              autoComplete="username"
              disabled={connectionBusy}
            />
          </SettingField>
          <SettingField id="cloud-password" label="密码">
            <div className="relative">
              <Input
                id="cloud-password"
                type={props.showPassword ? 'text' : 'password'}
                value={props.password}
                onChange={(event) => props.onPasswordChange(event.currentTarget.value)}
                placeholder="••••••••"
                autoComplete="current-password"
                disabled={connectionBusy}
                className="pr-10"
              />
              <button
                type="button"
                disabled={connectionBusy}
                aria-label={props.showPassword ? '隐藏密码' : '显示密码'}
                title={props.showPassword ? '隐藏密码' : '显示密码'}
                onClick={props.onTogglePassword}
                className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-[var(--radius-2)] text-[var(--color-fg-muted)] transition-colors hover:text-[var(--color-fg)] focus-visible:outline-none focus-visible:shadow-[var(--ring-focus)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <i className={props.showPassword ? 'fas fa-eye-slash' : 'fas fa-eye'} aria-hidden="true" />
              </button>
            </div>
          </SettingField>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={connectionBusy || !props.connectionReady || !props.identifier.trim() || !props.password}
            onClick={props.onTestConnection}
          >
            <i className="fas fa-plug" aria-hidden="true" />{' '}
            {props.busyAction === 'test' ? '测试中…' : '测试连接'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function CloudSyncProgressDialog(props: {
  state: SyncProgressState;
  onClose: () => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const working = ['preparing', 'uploading', 'applying'].includes(props.state.stage);
  const title =
    props.state.stage === 'complete'
      ? '同步完成'
      : props.state.stage === 'cancelled'
        ? '同步已取消'
      : props.state.stage === 'error'
        ? '同步失败'
        : '正在同步 Cloud';
  const status =
    props.state.stage === 'preparing'
      ? '正在整理本机数据'
      : props.state.stage === 'uploading'
        ? '正在发送同步请求'
        : props.state.stage === 'applying'
          ? '正在应用 Cloud 结果'
        : props.state.stage === 'complete'
          ? props.state.report?.message || '本次同步已完成'
          : props.state.stage === 'cancelled'
            ? '已取消同步请求，未完成的变更会保留到下次同步。'
          : props.state.error || '同步过程中发生未知错误';

  return (
    <Modal
      open={props.state.open}
      title={title}
      onClose={working ? props.onCancel : props.onClose}
      className="cloud-sync-progress-modal !max-w-xl"
      footer={
        working ? (
          <Button variant="secondary" onClick={props.onCancel}><i className="fas fa-times" aria-hidden="true" /> 取消同步</Button>
        ) : props.state.stage === 'error' ? (
          <>
            <Button variant="secondary" onClick={props.onClose}><i className="fas fa-times" aria-hidden="true" /> 关闭</Button>
            <Button variant="primary" onClick={props.onRetry}><i className="fas fa-redo" aria-hidden="true" /> 重试同步</Button>
          </>
        ) : (
          <Button variant="primary" onClick={props.onClose}><i className="fas fa-check" aria-hidden="true" /> 完成</Button>
        )
      }
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <span
            className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${
              props.state.stage === 'error'
                ? 'bg-[var(--color-danger,#c0392b)]/12 text-[var(--color-danger,#c0392b)]'
                : props.state.stage === 'complete'
                  ? 'bg-[var(--color-success,#27ae60)]/12 text-[var(--color-success,#1e8449)]'
                  : props.state.stage === 'cancelled'
                    ? 'bg-[var(--color-warning,#d68910)]/12 text-[var(--color-warning,#b9770e)]'
                  : 'bg-[var(--color-primary-soft,#eef5ff)] text-[var(--color-primary)]'
            }`}
            aria-hidden
          >
            {props.state.stage === 'error' ? '!' : props.state.stage === 'complete' ? '✓' : props.state.stage === 'cancelled' ? '!' : '…'}
          </span>
          <div>
            <p className="m-0 font-semibold text-[var(--color-fg)]">{status}</p>
            {working ? (
              <p className="mt-1 mb-0 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
                可通过右上角关闭按钮或下方按钮取消正在发送的同步请求。
              </p>
            ) : null}
          </div>
        </div>

        <ol className="m-0 grid list-none gap-2 p-0 text-[12px]">
          <SyncProgressStep label="整理本机数据" active={props.state.stage === 'preparing'} done={['uploading', 'applying', 'complete', 'cancelled'].includes(props.state.stage)} />
          <SyncProgressStep
            label="发送同步请求"
            active={props.state.stage === 'uploading'}
            done={['applying', 'complete'].includes(props.state.stage)}
            failed={props.state.stage === 'error'}
          />
          <SyncProgressStep label="应用 Cloud 结果" active={props.state.stage === 'applying'} done={props.state.stage === 'complete'} />
          <SyncProgressStep label="完成" done={props.state.stage === 'complete'} />
        </ol>

        <div className="flex h-1.5 overflow-hidden rounded-[var(--radius-2)] bg-[var(--color-bg-muted,#f4f5f7)]" aria-label="同步阶段进度">
          {[0, 1, 2, 3].map((step) => {
            const activeStep = props.state.stage === 'preparing' ? 0 : props.state.stage === 'uploading' ? 1 : props.state.stage === 'applying' ? 2 : props.state.stage === 'cancelled' ? 1 : 3;
            return <span key={step} className={`flex-1 border-r border-[var(--color-bg)] last:border-r-0 ${step <= activeStep && props.state.stage !== 'error' ? 'bg-[var(--color-primary)]' : ''}`} />;
          })}
        </div>
        {props.state.event ? <p className="m-0 text-[12px] text-[var(--color-fg-muted)]">{syncProgressDetail(props.state.event)}</p> : null}

        {props.state.report ? <SyncResultPanel report={props.state.report} /> : null}
      </div>
    </Modal>
  );
}

function SyncProgressStep(props: {
  label: string;
  active?: boolean;
  done?: boolean;
  failed?: boolean;
}) {
  const tone = props.failed
    ? 'border-[var(--color-danger,#c0392b)]/35 bg-[var(--color-danger,#c0392b)]/8 text-[var(--color-danger,#c0392b)]'
    : props.done
      ? 'border-[var(--color-success,#27ae60)]/35 bg-[var(--color-success,#27ae60)]/8 text-[var(--color-success,#1e8449)]'
      : props.active
        ? 'border-[var(--color-primary)]/35 bg-[var(--color-primary-soft,#eef5ff)] text-[var(--color-primary)]'
        : 'border-[var(--color-border)] bg-[var(--color-bg-muted,#f4f5f7)] text-[var(--color-fg-muted)]';
  const marker = props.failed ? '!' : props.done ? '✓' : props.active ? '…' : '•';

  return (
    <li className={`flex items-center gap-2 rounded-[var(--radius-2)] border px-3 py-2 ${tone}`}>
      <span className={props.active ? 'animate-pulse' : ''} aria-hidden>{marker}</span>
      <span className="font-medium">{props.label}</span>
    </li>
  );
}

function OverviewCard(props: {
  label: string;
  badge: ReactNode;
  detail: string;
  meta?: string;
  action?: ReactNode;
}) {
  return (
    <div className="cloud-overview-card">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-bold uppercase tracking-wide text-[var(--color-fg-muted)]">
          {props.label}
        </span>
        <div className="flex items-center gap-1.5">
          {props.badge}
          {props.action}
        </div>
      </div>
      <p
        className="m-0 truncate text-[13.5px] font-semibold text-[var(--color-fg)]"
        title={props.detail}
      >
        {props.detail}
      </p>
      {props.meta ? (
        <p className="mt-0.5 mb-0 truncate text-[11.5px] text-[var(--color-fg-muted)]" title={props.meta}>
          {props.meta}
        </p>
      ) : null}
    </div>
  );
}

function Callout(props: {
  tone: 'info' | 'neutral' | 'warn';
  title: string;
  children: ReactNode;
  compact?: boolean;
}) {
  const tone =
    props.tone === 'warn'
      ? 'border-[var(--color-warning,#d68910)]/35 bg-[var(--color-warning,#d68910)]/8'
      : props.tone === 'info'
        ? 'border-[var(--color-primary)]/25 bg-[var(--color-primary-soft,#eef5ff)]'
        : 'border-[var(--color-border)] bg-[var(--color-bg-muted,#f4f5f7)]';
  return (
    <div
      className={`mx-2 my-1 rounded-[var(--radius-2)] border px-3 ${props.compact ? 'py-2' : 'py-2.5'} ${tone}`}
    >
      <p className="m-0 text-[12.5px] font-bold text-[var(--color-fg)]">{props.title}</p>
      <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">
        {props.children}
      </div>
    </div>
  );
}

function CloudSyncHelp() {
  // 对齐 cloud 管理台 settings-help 惯例：超过一行的解释收纳进原生 details 折叠
  return (
    <details className="cloud-sync-help cloud-sync-span">
      <summary>同步范围与入队说明</summary>
      <p className="m-0">日常改动已自动增量同步（约 1 秒内入队上行，后台休眠时最迟 1 分钟补发）；「立即同步」为兜底：把本机全部数据整包与云端对账，新者胜出、设置类字段逐项保留。空云首传不会清空本地。</p>
      <p className="m-0">
        <span className="font-semibold text-[var(--color-fg)]">同步范围：</span>
        自动同步全部数据类型（无范围开关）：观看记录、本地清单（清单/系列/标签，含清单内作品归属）、
        演员、新作品、订阅与相关设置等。本地清单与作品归属的变更会随下一次同步送达其它设备。
      </p>
    </details>
  );
}

function EmptySyncHint() {
  return (
    <p className="mx-2 mb-2 mt-1 rounded-[var(--radius-2)] border border-dashed border-[var(--color-border)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">
      同步完成后，这里会显示服务端统计的上传 / 下载 / 合并 / 拒绝与类型分布。
    </p>
  );
}

function SyncResultPanel({ report }: { report: SyncReport }) {
  const serverByType: TypeCountMap = report.stats?.byType ?? {};
  const hasServerTypes = Object.keys(serverByType).length > 0;
  const downloadedTypes: TypeCountMap = report.downloadedByType ?? {};
  const uploadedTypes: TypeCountMap = report.uploadedByType ?? {};
  const partial = report.code === 'SYNC_PARTIAL';

  return (
    <div
      className={`mx-2 mb-2 mt-1 rounded-[var(--radius-2)] border p-3 ${
        partial
          ? 'border-[var(--color-warning,#d68910)]/40 bg-[var(--color-warning,#d68910)]/8'
          : 'border-[var(--color-border)] bg-[var(--color-bg-muted,#f4f5f7)]'
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-bold text-[var(--color-fg)]">同步结果</span>
        {report.code ? (
          <Badge
            tone={
              partial ? 'warning' : report.code === 'SYNC_EMPTY' ? 'neutral' : 'success'
            }
          >
            {report.code}
          </Badge>
        ) : null}
      </div>
      {report.message ? (
        <p className="mt-0 mb-2 text-[12.5px] leading-relaxed text-[var(--color-fg)]">
          {report.message}
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="上传" value={String(report.stats?.uploaded ?? report.pushed)} />
        <Metric label="下载" value={String(report.stats?.downloaded ?? report.pulled)} />
        <Metric label="合并" value={String(report.stats?.merged ?? 0)} />
        <Metric
          label="拒绝"
          value={String(report.stats?.rejected ?? 0)}
          emphasize={Boolean(report.stats?.rejected)}
        />
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Metric label="请求大小（实际传输）" value={formatBytes(report.requestBytes)} />
        <Metric label="会话耗时" value={formatDuration(report.sessionDurationMs)} />
        <Metric label="会话平均速率" value={formatRate(report.averageSessionRateBytesPerSecond)} />
        <Metric label="总耗时" value={formatDuration(report.totalDurationMs)} />
      </div>
      <p className="mt-1.5 mb-0 text-[11px] text-[var(--color-fg-muted)]">请求会优先使用 gzip 压缩传输；实际传输 {formatBytes(report.requestBytes)}，压缩前 JSON 大小 {formatBytes(report.uncompressedRequestBytes)}。会话平均速率包含 Cloud 处理与响应等待，用于定位同步瓶颈，并非纯网络带宽。</p>
      <p className="mt-2 mb-0 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
        <span className="font-semibold text-[var(--color-fg)]">下载类型：</span>
        {Object.keys(downloadedTypes).length > 0
          ? formatTypeCounts(downloadedTypes)
          : hasServerTypes
            ? formatTypeCounts(serverByType)
            : '无'}
      </p>
      <p className="mt-1 mb-0 text-[12px] leading-relaxed text-[var(--color-fg-muted)]">
        <span className="font-semibold text-[var(--color-fg)]">上传类型：</span>
        {Object.keys(uploadedTypes).length > 0
          ? formatTypeCounts(uploadedTypes)
          : 'Cloud 未上报（升级 Cloud 后可见）'}
      </p>
      <details className="mt-1.5 text-[12px] text-[var(--color-fg-muted)]">
        <summary className="cursor-pointer select-none font-semibold text-[var(--color-fg)]">
          本地库快照（非权威）
        </summary>
        <p className="mt-1 mb-0 leading-relaxed">{formatTypeCounts(report.localByType)}</p>
        <p className="mt-1 mb-0 text-[11px]">
          pending {report.pendingBefore}
          {report.enqueuedNow ? ` · 入队 ${report.enqueuedNow}` : ''}
          {` · 本地实体 ${report.localEntityCount}`}
        </p>
      </details>
      <p className="mt-1.5 mb-0 text-[11px] text-[var(--color-fg-muted)]">
        {formatTime(report.finishedAt)}
      </p>
    </div>
  );
}

function Metric(props: { label: string; value: string; emphasize?: boolean }) {
  // 对齐 cloud 管理台卡内键值顺序：label 在上、value 在下（card-label → card-value）
  return (
    <div
      className={`rounded-[var(--radius-2)] border bg-[var(--color-surface)] px-2 py-1.5 ${
        props.emphasize && props.value !== '0'
          ? 'border-[var(--color-warning,#d68910)]/50'
          : 'border-[var(--color-border)]'
      }`}
    >
      <div className="cloud-metric-label">{props.label}</div>
      <div className="cloud-metric-value">{props.value}</div>
    </div>
  );
}

function healthBadge(state: HealthState): ReactNode {
  if (state === 'ok') return <Badge tone="success">在线</Badge>;
  if (state === 'err') return <Badge tone="danger">异常</Badge>;
  if (state === 'checking') return <Badge tone="info">检测中</Badge>;
  return <Badge tone="neutral">未检测</Badge>;
}

function syncCodeLabel(code?: string): string {
  if (code === 'SYNC_EMPTY') return '无变更';
  if (code === 'SYNC_PARTIAL') return '部分成功';
  if (code === 'SYNC_OK') return '完成';
  return code || '完成';
}

function bannerClass(tone: StatusTone): string {
  if (tone === 'err') {
    return 'border-[var(--color-danger,#c0392b)]/30 bg-[var(--color-danger,#c0392b)]/8 text-[var(--color-danger,#c0392b)]';
  }
  if (tone === 'warn') {
    return 'border-[var(--color-warning,#d68910)]/35 bg-[var(--color-warning,#d68910)]/10 text-[var(--color-warning,#b9770e)]';
  }
  if (tone === 'ok') {
    return 'border-[var(--color-success,#27ae60)]/30 bg-[var(--color-success,#27ae60)]/8 text-[var(--color-success,#1e8449)]';
  }
  return 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-fg-muted)]';
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function formatBytes(value: number): string {
  if (value < 1_024) return `${value} B`;
  if (value < 1_024 * 1_024) return `${(value / 1_024).toFixed(1)} KB`;
  return `${(value / (1_024 * 1_024)).toFixed(1)} MB`;
}

function formatDuration(value: number): string {
  return value < 1_000 ? `${value} ms` : `${(value / 1_000).toFixed(1)} s`;
}

function formatRate(value: number): string {
  return `${formatBytes(value)}/s`;
}

function syncProgressDetail(event: CloudSyncProgress): string {
  if (event.stage === 'preparing') return `本地实体 ${event.localEntityCount} 条 · 待上传 ${event.pendingCount} 条`;
  if (event.stage === 'uploading') return `待上传 ${event.pendingCount} 条 · 预计请求大小（压缩前）${formatBytes(event.requestBytes)}`;
  if (event.stage === 'applying') return `服务端确认上传 ${event.uploaded} 条 · 下载 ${event.downloaded} 条`;
  return `实际传输 ${formatBytes(event.requestBytes)} · 压缩前 JSON ${formatBytes(event.uncompressedRequestBytes)} · 会话平均速率 ${formatRate(event.averageSessionRateBytesPerSecond)}`;
}

function formatDeviceTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '未知';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

function shortId(id: string, n = 8): string {
  if (!id) return '—';
  return id.length <= n ? id : `${id.slice(0, n)}…`;
}
