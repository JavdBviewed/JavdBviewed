/**
 * @file accountGate.chain.test.ts
 * @description 115 片库扫描全链路（handlers + indexer + store + 本地闸门）：闸门中断零请求、断点落盘、冷却后恢复
 * @module features/drive115/mediaLibrary
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../../utils/config';
import { getDrive115V2Service } from '../v2';
import { getDrive115GateService, resetDrive115GateServiceForTests } from '../gate/backgroundGateService';
import { createInMemoryDrive115GateStorageArea, createLocalGateStore } from '../gate/localGateStore';
import { handleDrive115MediaLibraryIndex } from './handlers';
import { loadDrive115IndexCheckpoint } from './store';

const alarmCreate = vi.hoisted(() => vi.fn());
const alarmClear = vi.hoisted(() => vi.fn(async () => undefined));

const storageMock = vi.hoisted(() => {
  const map = new Map<string, unknown>();
  const settingsRef: { current: any } = { current: {} };
  const savedSettings: any[] = [];
  return {
    map,
    settingsRef,
    savedSettings,
    getValue: vi.fn(async (key: string, fallback: unknown) => (map.has(key) ? map.get(key) : fallback)),
    setValue: vi.fn(async (key: string, value: unknown) => {
      map.set(key, value);
    }),
    getSettings: vi.fn(async () => settingsRef.current),
    saveSettings: vi.fn(async (settings: unknown) => {
      settingsRef.current = settings;
      savedSettings.push(settings);
    }),
  };
});

vi.mock('../../../utils/storage', () => ({
  getSettings: storageMock.getSettings,
  getValue: storageMock.getValue,
  saveSettings: storageMock.saveSettings,
  setValue: storageMock.setValue,
}));

vi.mock('../../embyLibrary/mediaLibraryLogger', () => ({
  mediaLog: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../v2', () => ({
  getDrive115V2Service: vi.fn(),
}));

const COOLDOWN_MESSAGE = '115 账号访问达到上限（770004），已暂停请求，请稍后重试';
let gateNow = 0;

function setupGate() {
  gateNow = Date.now();
  const store = createLocalGateStore({
    storageArea: createInMemoryDrive115GateStorageArea(),
    now: () => gateNow,
  });
  resetDrive115GateServiceForTests({ store, now: () => gateNow });
  return getDrive115GateService();
}

function callIndex(message: unknown = {}): Promise<any> {
  return new Promise((resolve) => {
    const handled = handleDrive115MediaLibraryIndex(message, resolve);
    expect(handled).toBe(true);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  storageMock.map.clear();
  storageMock.savedSettings.length = 0;
  storageMock.settingsRef.current = {
    drive115: {
      enabled: true,
      mediaLibraryRoots: [{ cid: 'root', enabled: true }],
      mediaLibraryScanDepth: 2,
    },
  };
  vi.stubGlobal('chrome', {
    alarms: { create: alarmCreate, clear: alarmClear },
  });
  vi.mocked(getDrive115V2Service).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetDrive115GateServiceForTests();
});

describe('115 片库扫描全链路 · 账号闸门', () => {
  it('[J-01/J-05] 首轮闸门中断零后续请求并落盘断点，冷却后从断点恢复', async () => {
    setupGate();
    const retryAt = gateNow + 3_600_000;
    const getValidAccessToken = vi.fn(async () => ({ success: true, accessToken: 'tok' }));
    const listFiles = vi.fn()
      .mockResolvedValueOnce({
        success: false,
        gateBlocked: true,
        reason: '770004-cooldown',
        code: '770004-cooldown',
        retryAt,
        message: COOLDOWN_MESSAGE,
      })
      .mockResolvedValueOnce({ success: true, data: [] });
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken,
      listFiles,
    } as never);

    const first = await callIndex();

    expect(first).toMatchObject({
      success: false,
      resumable: true,
      gateBlocked: true,
      gateReason: '770004-cooldown',
      retryAt,
    });
    expect(first.message).toContain('770004');
    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(listFiles).toHaveBeenCalledWith(expect.objectContaining({
      cid: 'root',
      gateBucket: 'media-scan',
      skipBackgroundProxy: true,
    }));
    expect((listFiles.mock.calls[0][0] as any).signal).toBeUndefined();
    expect(alarmCreate).toHaveBeenCalledWith(
      'drive115-library-index-resume',
      { when: retryAt },
    );

    const checkpoint = await loadDrive115IndexCheckpoint();
    expect(checkpoint).toMatchObject({
      rootCids: ['root'],
      scanDepth: 2,
      rootListingComplete: false,
      nextRootOffset: 0,
      pendingQueue: [],
      resumeAt: retryAt,
    });
    expect(first.report?.error).toContain('770004');
    expect(first.report?.skipped ?? []).toEqual([]);
    const history = storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_HISTORY) as any[];
    expect(history?.[0]?.error).toContain('770004');
    expect(storageMock.savedSettings.at(-1)?.drive115?.mediaLibraryLastIndexError).toContain('770004');
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS)).toMatchObject({
      phase: 'error',
      running: false,
    });

    // 冷却到期后自动续跑：本轮不再被闸门阻断，且从断点 rootListingComplete=false 继续
    gateNow = retryAt + 1;
    const second = await callIndex();

    expect(second.success).toBe(true);
    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(listFiles).toHaveBeenNthCalledWith(2, expect.objectContaining({
      cid: 'root',
      offset: 0,
      gateBucket: 'media-scan',
      skipBackgroundProxy: true,
    }));
    await expect(loadDrive115IndexCheckpoint()).resolves.toBeNull();
    expect(storageMock.savedSettings.at(-1)?.drive115?.mediaLibraryLastIndexError).toBeUndefined();
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS)).toMatchObject({
      phase: 'done',
      running: false,
    });
  });
});
