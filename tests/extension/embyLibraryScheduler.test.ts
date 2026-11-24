/**
 * @file embyLibraryScheduler.test.ts
 * @description Emby library scheduler 测试
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../apps/extension/src/utils/config';
import { getTabsMessages, setChromeStorage } from '../setup/chrome';

/**
 * 抖动根因（同族判例：legacyInheritance.test.ts:143-145、listsDeleteCloudTombstone.test.ts 2026-11-24 改造）：
 * 原「每个 it 内 await import(…/scheduler)」的写法，首个用例要吃下整张 scheduler 图的冷 transform/IPC
 * （可跨宏任务，见 setup/chrome.ts:275 全局假 timers 注释），高并发全量下该 await 排队逼近/顶破
 * testTimeout=60000（vitest.extension.config.cjs:11）→「Test timed out in 60000ms」；超时后用例续体
 * 迟到执行，把 chrome.alarms.create 泄漏进下一条用例 →「expected spy to not be called at all, but
 * actually been called 1 times」。修复：两张图在 collect 阶段（真实定时器、不吃用例预算）各加载一次，
 * 用例内改为从顶层命名空间同步解构，断言与注册时机完全不变。
 */
const schedulerMod = await import('../../apps/extension/src/features/embyLibrary/background/scheduler');
const alarmRouterMod = await import('../../apps/extension/src/apps/background/alarmRouter');

describe('Emby library scheduler', () => {
  it('schedules automatic library sync when library status has an enabled server', async () => {
    const { EMBY_LIBRARY_SYNC_ALARM, syncEmbyLibrarySyncAlarmFromSettings } = schedulerMod;

    syncEmbyLibrarySyncAlarmFromSettings({
      emby: {
        libraryEnabled: true,
        syncIntervalMinutes: 2,
        mediaServers: [
          {
            type: 'jellyfin',
            name: 'Home Jellyfin',
            url: 'http://jellyfin.local:8096',
            apiKey: 'secret',
            enabled: true,
          },
        ],
      },
    });

    expect(chrome.alarms.clear).toHaveBeenCalledWith(EMBY_LIBRARY_SYNC_ALARM);
    expect(chrome.alarms.create).toHaveBeenCalledWith(EMBY_LIBRARY_SYNC_ALARM, {
      delayInMinutes: 5,
      periodInMinutes: 5,
    });
  });

  it('clears automatic library sync when library status is disabled', async () => {
    const { EMBY_LIBRARY_SYNC_ALARM, syncEmbyLibrarySyncAlarmFromSettings } = schedulerMod;

    syncEmbyLibrarySyncAlarmFromSettings({
      emby: {
        libraryEnabled: false,
        syncIntervalMinutes: 60,
        mediaServers: [
          {
            type: 'emby',
            name: 'Home Emby',
            url: 'http://emby.local:8096',
            apiKey: 'secret',
            enabled: true,
          },
        ],
      },
    });

    expect(chrome.alarms.clear).toHaveBeenCalledWith(EMBY_LIBRARY_SYNC_ALARM);
    expect(chrome.alarms.create).not.toHaveBeenCalled();
  });

  it('runs automatic sync and notifies content tabs when the alarm fires', async () => {
    const { EMBY_LIBRARY_SYNC_ALARM, handleEmbyLibraryAlarm } = schedulerMod;
    setChromeStorage({
      [STORAGE_KEYS.SETTINGS]: {
        ...DEFAULT_SETTINGS,
        emby: {
          ...(DEFAULT_SETTINGS as any).emby,
          libraryStatus: {
            enabled: true,
            showOnList: true,
            showOnDetail: true,
          },
          mediaServers: [
            {
              id: 'jf-main',
              type: 'jellyfin',
              name: 'Home Jellyfin',
              url: 'http://jellyfin.local:8096',
              apiKey: 'secret',
              enabled: true,
            },
          ],
        },
      },
    });
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
      { id: 2, url: 'https://example.com/' } as chrome.tabs.Tab,
    ]);
    const syncLibrary = vi.fn(async () => ({ success: true, synced: 1, failed: 0 }));

    const handled = await handleEmbyLibraryAlarm(EMBY_LIBRARY_SYNC_ALARM, { syncLibrary });

    expect(handled).toBe(true);
    expect(syncLibrary).toHaveBeenCalledWith({ manual: false });
    expect(getTabsMessages()).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(getTabsMessages()).toEqual([
      { tabId: 1, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
      { tabId: 2, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
    ]);
  });

  it('does not notify content tabs when automatic sync is skipped by interval', async () => {
    const { EMBY_LIBRARY_SYNC_ALARM, handleEmbyLibraryAlarm } = schedulerMod;
    const syncLibrary = vi.fn(async () => ({ success: true, skipped: true, synced: 0, failed: 0 }));

    const handled = await handleEmbyLibraryAlarm(EMBY_LIBRARY_SYNC_ALARM, { syncLibrary });

    expect(handled).toBe(true);
    expect(chrome.tabs.query).not.toHaveBeenCalled();
  });

  it('notifies content tabs when the library state changes in local storage', async () => {
    const { handleEmbyLibraryStateStorageChange } = schedulerMod;
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
      { id: 2, url: 'https://javdb.com/v/abc' } as chrome.tabs.Tab,
    ]);

    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: {
        oldValue: { entries: {}, updatedAt: 0 },
        newValue: { entries: {}, updatedAt: 100 },
      },
    }, 'local');
    await vi.advanceTimersByTimeAsync(50);

    expect(getTabsMessages()).toEqual([
      { tabId: 1, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
      { tabId: 2, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
    ]);
  });

  it('单 tab 广播失败不阻塞其余 tab 且留 warn 日志（A1-3）', async () => {
    const { handleEmbyLibraryStateStorageChange } = schedulerMod;
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
      { id: 2, url: 'https://javdb.com/' } as chrome.tabs.Tab,
    ]);
    const sent: Array<{ tabId: number; type: string }> = [];
    vi.mocked(chrome.tabs.sendMessage).mockImplementation(async (tabId, _message, callback) => {
      sent.push({ tabId, type: String((_message as any).type) });
      if (tabId === 2) throw new Error('tab was closed');
      callback?.({ ok: true, success: true } as never);
      return { ok: true, success: true } as never;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { oldValue: undefined, newValue: { entries: {}, updatedAt: 1 } },
    }, 'local');
    await vi.advanceTimersByTimeAsync(50);

    // tab 1 广播正常送达、tab 2 尝试后失败，失败不得静默吞（现状 catch {} 无日志）
    expect(sent).toEqual([
      { tabId: 1, type: 'EMBY_LIBRARY_STATE_UPDATED' },
      { tabId: 2, type: 'EMBY_LIBRARY_STATE_UPDATED' },
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('2');
    warn.mockRestore();
  });

  it('does not notify content tabs for ordinary settings changes', async () => {
    const { handleEmbyLibraryStateStorageChange } = schedulerMod;

    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.SETTINGS]: {
        oldValue: {},
        newValue: DEFAULT_SETTINGS,
      },
    }, 'local');
    await vi.advanceTimersByTimeAsync(50);

    expect(chrome.tabs.query).not.toHaveBeenCalled();
    expect(getTabsMessages()).toEqual([]);
  });

  it('coalesces rapid library state storage changes into one broadcast', async () => {
    const { handleEmbyLibraryStateStorageChange } = schedulerMod;
    vi.mocked(chrome.tabs.query).mockResolvedValue([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
    ]);

    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { oldValue: undefined, newValue: { entries: {}, updatedAt: 1 } },
    }, 'local');
    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { oldValue: undefined, newValue: { entries: {}, updatedAt: 2 } },
    }, 'local');
    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { oldValue: undefined, newValue: { entries: {}, updatedAt: 3 } },
    }, 'local');
    await vi.advanceTimersByTimeAsync(50);

    expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
    expect(getTabsMessages()).toEqual([
      { tabId: 1, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
    ]);
  });

  it('coalesces alarm success and storage state changes into one broadcast', async () => {
    const {
      EMBY_LIBRARY_SYNC_ALARM,
      handleEmbyLibraryAlarm,
      handleEmbyLibraryStateStorageChange,
    } = schedulerMod;
    vi.mocked(chrome.tabs.query).mockResolvedValue([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
    ]);
    const syncLibrary = vi.fn(async () => ({ success: true, synced: 1, failed: 0 }));

    const handled = await handleEmbyLibraryAlarm(EMBY_LIBRARY_SYNC_ALARM, { syncLibrary });
    handleEmbyLibraryStateStorageChange({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { oldValue: undefined, newValue: { entries: {}, updatedAt: 100 } },
    }, 'local');
    await vi.advanceTimersByTimeAsync(50);

    expect(handled).toBe(true);
    expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
    expect(getTabsMessages()).toEqual([
      { tabId: 1, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
    ]);
  });

  it('registers the background storage listener for direct library state changes', async () => {
    const { registerBackgroundSettingsChangeRouter } = alarmRouterMod;
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([
      { id: 1, url: 'https://javdb.com/' } as chrome.tabs.Tab,
    ]);

    registerBackgroundSettingsChangeRouter();
    await chrome.storage.local.set({
      [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { entries: {}, updatedAt: 100 },
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(getTabsMessages()).toEqual([
      { tabId: 1, message: { type: 'EMBY_LIBRARY_STATE_UPDATED' } },
    ]);
  });
});
