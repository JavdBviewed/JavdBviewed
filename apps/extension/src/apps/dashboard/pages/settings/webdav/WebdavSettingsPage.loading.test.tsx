/**
 * @vitest-environment jsdom
 * @file WebdavSettingsPage.loading.test.tsx
 * @description WebDAV 设置页首帧即时呈现与迟到读取竞态保护回归测试
 * @module apps/dashboard/pages/settings/webdav
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionSettings } from '../../../../../types';

const mocks = vi.hoisted(() => ({
  getCachedSettingsSnapshot: vi.fn(),
  getSettings: vi.fn(),
  loadWebdavClients: vi.fn(),
  persistWebdavForm: vi.fn(),
  fetchNextSyncTime: vi.fn(),
  toast: vi.fn(),
  scheduleSave: vi.fn(),
  flush: vi.fn(),
}));

vi.mock('../shared/settingsPersist', () => ({
  getCachedSettingsSnapshot: mocks.getCachedSettingsSnapshot,
  getSettings: mocks.getSettings,
  useDebouncedSettingsSave: () => ({
    scheduleSave: mocks.scheduleSave,
    flush: mocks.flush,
    mountedRef: { current: true },
  }),
}));

vi.mock('./webdavSettingsActions', () => ({
  backupAllWebdavConfigs: vi.fn(),
  backupWebdavConfig: vi.fn(),
  copyText: vi.fn(),
  diagnoseActiveWebdavConnection: vi.fn(),
  loadWebdavClients: mocks.loadWebdavClients,
  persistWebdavForm: mocks.persistWebdavForm,
  fetchNextSyncTime: mocks.fetchNextSyncTime,
  testActiveWebdavConnection: vi.fn(),
  testTempWebdavConfig: vi.fn(),
  toast: mocks.toast,
  updateDeviceLabel: vi.fn(),
}));

vi.mock('../../../../../dashboard/components/confirmModal', () => ({
  showConfirm: vi.fn(async () => true),
}));

import { WebdavSettingsPage } from './WebdavSettingsPage';

type SettingsFixtureOptions = {
  enabled?: boolean;
  syncInterval?: number;
  configName?: string;
};

function buildSettings(options: SettingsFixtureOptions = {}): ExtensionSettings {
  return {
    webdav: {
      enabled: options.enabled ?? true,
      autoSync: false,
      syncInterval: options.syncInterval ?? 45,
      retentionDays: 12,
      warningDays: 5,
      backupRange: {
        coreData: true,
        actorData: false,
        newWorksData: false,
        systemConfig: true,
        logsData: false,
      },
      configs: [
        {
          id: 'cfg-1',
          name: options.configName ?? '缓存配置',
          url: 'https://dav.example.com/dav/',
          username: 'alice',
          password: 'pw',
          provider: 'custom',
          updatedAt: 1,
          lastSync: null,
        },
      ],
      activeConfigId: 'cfg-1',
      clientId: 'client-1',
      deviceLabel: '测试设备',
    },
  } as unknown as ExtensionSettings;
}

function currentDevice() {
  return {
    clientId: 'client-1',
    deviceLabel: '测试设备',
    browserName: 'Chrome',
    lastSeenAt: 1,
    lastKnownAt: 1,
    extensionVersion: '3.0.0',
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.persistWebdavForm.mockResolvedValue({ success: true });
  mocks.fetchNextSyncTime.mockResolvedValue(null);
  mocks.toast.mockResolvedValue(undefined);
  mocks.loadWebdavClients.mockResolvedValue({ current: currentDevice(), others: [] });
  document.body.innerHTML = '<div id="webdav-loading-root"></div>';
  container = document.getElementById('webdav-loading-root') as HTMLDivElement;
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  document.body.innerHTML = '';
});

describe('WebdavSettingsPage 首帧与竞态', () => {
  it('有设置快照时首帧直接呈现完整配置，设备信息保留局部加载态', async () => {
    let resolveSettings: (value: ExtensionSettings) => void = () => undefined;
    let resolveClients: (value: { current: unknown; others: never[] }) => void = () => undefined;
    mocks.getCachedSettingsSnapshot.mockReturnValue(buildSettings({ configName: '缓存配置' }));
    mocks.getSettings.mockReturnValue(
      new Promise<ExtensionSettings>((resolve) => {
        resolveSettings = resolve;
      }),
    );
    mocks.loadWebdavClients.mockReturnValue(
      new Promise((resolve) => {
        resolveClients = resolve as typeof resolveClients;
      }),
    );

    act(() => {
      root.render(createElement(WebdavSettingsPage));
    });

    // 同步首帧已有完整页面，不再出现整页骨架与“加载中…”
    expect(container.querySelector('#webdav-settings')).not.toBeNull();
    expect(container.textContent).toContain('缓存配置');
    expect(container.textContent).not.toContain('加载中…');
    expect(
      container.querySelector('[aria-busy="true"][aria-label="正在加载设备信息"]'),
    ).not.toBeNull();

    await act(async () => {
      resolveSettings(buildSettings({ configName: '缓存配置' }));
      await Promise.resolve();
    });
    await settle();
    expect(mocks.loadWebdavClients).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[aria-busy="true"][aria-label="正在加载设备信息"]'),
    ).not.toBeNull();

    await act(async () => {
      resolveClients({ current: currentDevice(), others: [] });
      await Promise.resolve();
    });
    await settle();
    expect(container.querySelector('[aria-label="正在加载设备信息"]')).toBeNull();
    expect(container.textContent).toContain('当前设备');
  });

  it('迟到读取不覆盖用户已切换的表单值', async () => {
    let resolveSettings: (value: ExtensionSettings) => void = () => undefined;
    mocks.getCachedSettingsSnapshot.mockReturnValue(
      buildSettings({ enabled: true, configName: '缓存配置' }),
    );
    mocks.getSettings.mockReturnValue(
      new Promise<ExtensionSettings>((resolve) => {
        resolveSettings = resolve;
      }),
    );

    act(() => {
      root.render(createElement(WebdavSettingsPage));
    });

    const toggle = container.querySelector('#webdavEnabled') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    act(() => {
      toggle.click();
    });
    expect(toggle.checked).toBe(false);
    expect(mocks.flush).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSettings(buildSettings({ enabled: true, configName: '迟到的配置' }));
      await Promise.resolve();
    });
    await settle();

    expect((container.querySelector('#webdavEnabled') as HTMLInputElement).checked).toBe(false);
    expect(container.textContent).toContain('缓存配置');
    expect(container.textContent).not.toContain('迟到的配置');
  });

  it('无快照时先显示默认值，读取到达后叠加用户编辑并保存合并结果', async () => {
    let resolveSettings: (value: ExtensionSettings) => void = () => undefined;
    mocks.getCachedSettingsSnapshot.mockReturnValue(null);
    mocks.getSettings.mockReturnValue(
      new Promise<ExtensionSettings>((resolve) => {
        resolveSettings = resolve;
      }),
    );

    act(() => {
      root.render(createElement(WebdavSettingsPage));
    });

    expect(container.querySelector('#webdav-settings')).not.toBeNull();
    expect(container.textContent).not.toContain('加载中…');
    const toggle = container.querySelector('#webdavEnabled') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(container.textContent).toContain('还没有 WebDAV 配置');

    act(() => {
      toggle.click();
    });
    expect(toggle.checked).toBe(true);
    // 本地基线尚未读取完成，不把仅含默认值的表单写入存储
    expect(mocks.flush).not.toHaveBeenCalled();

    await act(async () => {
      resolveSettings(buildSettings({ enabled: false, syncInterval: 45, configName: '存储配置' }));
      await Promise.resolve();
    });
    await settle();

    expect((container.querySelector('#webdavEnabled') as HTMLInputElement).checked).toBe(true);
    expect(container.textContent).toContain('存储配置');
    expect(container.textContent).not.toContain('还没有 WebDAV 配置');
    expect(mocks.flush).toHaveBeenCalledTimes(1);
    const saved = mocks.flush.mock.calls[0][0] as {
      enabled: boolean;
      syncInterval: number;
      configs: { name: string }[];
    };
    expect(saved.enabled).toBe(true);
    expect(saved.syncInterval).toBe(45);
    expect(saved.configs[0]?.name).toBe('存储配置');
  });
});
