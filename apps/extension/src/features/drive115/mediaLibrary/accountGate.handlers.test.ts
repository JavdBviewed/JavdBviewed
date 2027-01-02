/**
 * @file accountGate.handlers.test.ts
 * @description 115 片库扫描接入账号闸门：handlers 层（预检零请求、断点恢复、桶参数、token/401、封面/NFO、取消）
 * @module features/drive115/mediaLibrary
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../../utils/config';
import { getSettings } from '../../../utils/storage';
import { getDrive115V2Service } from '../v2';
import { getDrive115GateService, resetDrive115GateServiceForTests } from '../gate/backgroundGateService';
import { resolveDrive115AccountKeyFromSettings } from '../gate/gateProtocol';
import { createInMemoryDrive115GateStorageArea, createLocalGateStore } from '../gate/localGateStore';
import {
  DRIVE115_LIBRARY_INDEX_RESUME_ALARM,
  handleDrive115MediaLibraryCancelIndex,
  handleDrive115MediaLibraryIndex,
  handleDrive115MediaLibraryResolveCoverUrl,
  handleDrive115MediaLibraryResolveNfo,
} from './handlers';
import { indexDrive115Roots } from './indexer';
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

vi.mock('./indexer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./indexer')>();
  return {
    indexDrive115Roots: vi.fn(),
    clampScanDepth: actual.clampScanDepth,
  };
});

const emptyState = {
  version: 1 as const,
  updatedAt: 0,
  entries: [],
  stats: {
    roots: 0,
    foldersSeen: 0,
    indexed: 0,
    skipped: 0,
    unrecognized: 0,
    apiCalls: 0,
    truncatedFolders: 0,
  },
};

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

function currentAccountKey(): string {
  return resolveDrive115AccountKeyFromSettings(storageMock.settingsRef.current).accountKey;
}

async function triggerAccountCooldown(): Promise<{ cooldownUntil: number; accountKey: string }> {
  const service = getDrive115GateService();
  const accountKey = currentAccountKey();
  const reserve = await service.reserve({ accountKey, bucket: 'media-scan' });
  expect(reserve.success).toBe(true);
  if (!reserve.success || !reserve.decision.allowed || !reserve.decision.leaseId) {
    throw new Error('media-scan reserve failed');
  }
  const report = await service.report({
    accountKey,
    bucket: 'media-scan',
    leaseId: reserve.decision.leaseId,
    ok: false,
    code: '770004',
  });
  expect(report.success).toBe(true);
  const status = await service.status({ accountKey });
  if (!status.success) throw new Error('gate status failed');
  return { cooldownUntil: status.status.cooldownUntil, accountKey };
}

function callIndex(message: unknown = {}): Promise<any> {
  return new Promise((resolve) => {
    const handled = handleDrive115MediaLibraryIndex(message, resolve);
    expect(handled).toBe(true);
  });
}

function callCancel(): Promise<any> {
  return new Promise((resolve) => {
    const handled = handleDrive115MediaLibraryCancelIndex({}, resolve);
    expect(handled).toBe(true);
  });
}

function callCover(message: unknown): Promise<any> {
  return new Promise((resolve) => {
    const handled = handleDrive115MediaLibraryResolveCoverUrl(message, resolve);
    expect(handled).toBe(true);
  });
}

function callNfo(message: unknown): Promise<any> {
  return new Promise((resolve) => {
    const handled = handleDrive115MediaLibraryResolveNfo(message, resolve);
    expect(handled).toBe(true);
  });
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('waitFor timeout');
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
  vi.mocked(getSettings).mockImplementation(async () => storageMock.settingsRef.current);
  vi.mocked(indexDrive115Roots).mockReset();
  vi.mocked(getDrive115V2Service).mockReset();
  vi.stubGlobal('chrome', {
    alarms: { create: alarmCreate, clear: alarmClear },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetDrive115GateServiceForTests();
});

describe('115 片库扫描接入账号闸门 · handlers 层', () => {
  it('[J-03/J-04] 账号冷却中手动索引：零 115 请求、保存可续跑断点、给出明确错误', async () => {
    setupGate();
    const { cooldownUntil } = await triggerAccountCooldown();
    const svc = { getValidAccessToken: vi.fn(), listFiles: vi.fn() };
    vi.mocked(getDrive115V2Service).mockReturnValue(svc as never);

    const resp = await callIndex();

    expect(resp).toMatchObject({
      success: false,
      resumable: true,
      gateBlocked: true,
      gateReason: '770004-cooldown',
      retryAt: cooldownUntil,
    });
    expect(resp.message).toContain('770004');
    expect(svc.getValidAccessToken).not.toHaveBeenCalled();
    expect(svc.listFiles).not.toHaveBeenCalled();
    expect(indexDrive115Roots).not.toHaveBeenCalled();
    expect(alarmCreate).toHaveBeenCalledWith(
      DRIVE115_LIBRARY_INDEX_RESUME_ALARM,
      { when: cooldownUntil },
    );
    await expect(loadDrive115IndexCheckpoint()).resolves.toMatchObject({
      rootCids: ['root'],
      scanDepth: 2,
      rootListingComplete: false,
      nextRootOffset: 0,
      pendingQueue: [],
      resumeAt: cooldownUntil,
    });
    expect(storageMock.savedSettings.at(-1)?.drive115?.mediaLibraryLastIndexError).toContain('770004');
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS)).toMatchObject({
      phase: 'error',
      running: false,
    });
  });

  it('[J-03/J-05] 冷却到期后自动续跑：沿用断点参数、成功后清理断点与错误', async () => {
    setupGate();
    const { cooldownUntil } = await triggerAccountCooldown();
    await callIndex();
    expect(await loadDrive115IndexCheckpoint()).not.toBeNull();

    gateNow = cooldownUntil + 1;
    let captured: any;
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      captured = deps;
      return { success: true, keptPrevious: false, state: emptyState, message: '索引完成：0 条' } as never;
    });
    const svc = {
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      listFiles: vi.fn(),
    };
    vi.mocked(getDrive115V2Service).mockReturnValue(svc as never);

    const resp = await callIndex();

    expect(captured?.checkpoint).toMatchObject({
      rootCids: ['root'],
      rootListingComplete: false,
      nextRootOffset: 0,
    });
    expect(resp.success).toBe(true);
    await expect(loadDrive115IndexCheckpoint()).resolves.toBeNull();
    expect(storageMock.savedSettings.at(-1)?.drive115?.mediaLibraryLastIndexError).toBeUndefined();
  });

  it('[J-06] 扫描 listFiles 显式传 media-scan 桶，401 重试仍走同一桶且不转发 AbortSignal', async () => {
    setupGate();
    const getValidAccessToken = vi.fn()
      .mockResolvedValueOnce({ success: true, accessToken: 'initial-token' })
      .mockResolvedValueOnce({ success: true, accessToken: 'refreshed-token' });
    const listFiles = vi.fn()
      .mockResolvedValueOnce({
        success: false,
        message: '错误 40140125: access_token 无效',
        raw: { code: 40140125 },
      })
      .mockResolvedValueOnce({ success: true, data: [] });
    vi.mocked(getDrive115V2Service).mockReturnValue({ getValidAccessToken, listFiles } as never);
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      const listed = await deps.listFiles({ cid: 'root' });
      expect(listed).toMatchObject({ success: true, data: [] });
      return { success: true, keptPrevious: false, state: emptyState, message: '索引完成：0 条' } as never;
    });

    await callIndex({});

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(listFiles).toHaveBeenNthCalledWith(1, expect.objectContaining({
      accessToken: 'initial-token',
      gateBucket: 'media-scan',
      skipBackgroundProxy: true,
    }));
    expect(listFiles).toHaveBeenNthCalledWith(2, expect.objectContaining({
      accessToken: 'refreshed-token',
      gateBucket: 'media-scan',
      skipBackgroundProxy: true,
    }));
    expect((listFiles.mock.calls[0][0] as any).signal).toBeUndefined();
    expect((listFiles.mock.calls[1][0] as any).signal).toBeUndefined();
    expect(getValidAccessToken).toHaveBeenCalledWith({ forceAutoRefresh: true, forceRefresh: true });
  });

  it('[J-06/J-07] 启动时 token 刷新撞 auth-refresh 桶间距：不绕过闸门，保存断点等待恢复', async () => {
    const service = setupGate();
    const accountKey = currentAccountKey();
    const reserve = await service.reserve({ accountKey, bucket: 'auth-refresh' });
    expect(reserve.success).toBe(true);
    if (!reserve.success || !reserve.decision.allowed) throw new Error('auth-refresh reserve failed');
    const nextAllowedAt = reserve.decision.nextAllowedAt;

    const getValidAccessToken = vi.fn().mockResolvedValue({
      success: false,
      message: '距离上次自动刷新不足最小间隔',
    });
    const listFiles = vi.fn();
    vi.mocked(getDrive115V2Service).mockReturnValue({ getValidAccessToken, listFiles } as never);

    const resp = await callIndex();

    expect(resp).toMatchObject({
      success: false,
      resumable: true,
      gateBlocked: true,
      gateReason: 'request-spacing',
      retryAt: nextAllowedAt,
    });
    expect(getValidAccessToken).toHaveBeenCalledTimes(1);
    expect(listFiles).not.toHaveBeenCalled();
    expect(indexDrive115Roots).not.toHaveBeenCalled();
    await expect(loadDrive115IndexCheckpoint()).resolves.toMatchObject({ resumeAt: nextAllowedAt });
  });

  it('[J-07] 401 后 token 刷新被闸门拒绝：不立即重试 listFiles，返回闸门拒绝字段', async () => {
    const service = setupGate();
    const accountKey = currentAccountKey();
    const reserve = await service.reserve({ accountKey, bucket: 'auth-refresh' });
    expect(reserve.success).toBe(true);
    if (!reserve.success || !reserve.decision.allowed) throw new Error('auth-refresh reserve failed');
    const nextAllowedAt = reserve.decision.nextAllowedAt;

    const getValidAccessToken = vi.fn()
      .mockResolvedValueOnce({ success: true, accessToken: 'initial-token' })
      .mockResolvedValueOnce({ success: false, message: '刷新被闸门拒绝' });
    const listFiles = vi.fn().mockResolvedValueOnce({
      success: false,
      message: '错误 40140125: access_token 无效',
      raw: { code: 40140125 },
    });
    vi.mocked(getDrive115V2Service).mockReturnValue({ getValidAccessToken, listFiles } as never);
    let listedResult: any;
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      listedResult = await deps.listFiles({ cid: 'root' });
      return {
        success: false,
        keptPrevious: false,
        state: { ...emptyState, lastError: '索引已暂停：115 接口请求过于频繁，请稍后重试' },
        message: '索引已暂停：115 接口请求过于频繁，请稍后重试',
        resumable: true,
        gateBlocked: true,
        gateReason: 'request-spacing',
        retryAt: nextAllowedAt,
      } as never;
    });

    const resp = await callIndex();

    expect(listedResult).toMatchObject({
      success: false,
      gateBlocked: true,
      reason: 'request-spacing',
      retryAt: nextAllowedAt,
    });
    expect(listFiles).toHaveBeenCalledTimes(1);
    expect(getValidAccessToken).toHaveBeenNthCalledWith(2, {
      forceAutoRefresh: true,
      forceRefresh: true,
    });
    expect(resp).toMatchObject({
      success: false,
      resumable: true,
      gateBlocked: true,
      gateReason: 'request-spacing',
      retryAt: nextAllowedAt,
    });
  });

  it('[J-06/J-07] 封面下载被闸门拒绝：响应带闸门字段且不访问 CDN', async () => {
    setupGate();
    const getFileDownloadUrl = vi.fn().mockResolvedValue({
      success: false,
      gateBlocked: true,
      reason: '770004-cooldown',
      code: '770004-cooldown',
      retryAt: 12345,
      message: COOLDOWN_MESSAGE,
    });
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      getFileDownloadUrl,
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const resp = await callCover({ type: 'DRIVE115_MEDIA_LIBRARY_RESOLVE_COVER_URL', pickCode: 'cover-pick' });

    expect(resp).toMatchObject({
      success: false,
      gateBlocked: true,
      reason: '770004-cooldown',
      retryAt: 12345,
    });
    expect(getFileDownloadUrl).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[J-06] NFO 直链被闸门拒绝：停止后续候选、不访问 CDN', async () => {
    setupGate();
    const entry = {
      key: 'f1:v1',
      code: 'SSIS-001',
      title: 'SSIS-001',
      folderCid: 'f1',
      folderName: 'SSIS-001',
      rootCid: 'root',
      videoFileId: 'v1',
      pickCode: 'p1',
      fileName: 'SSIS-001.mp4',
      fileSize: 1,
      nfoPickCode: 'nfo-pick',
      nfoCandidates: [
        { fileId: 'a', fileName: 'SSIS-001.nfo', pickCode: 'a-pick' },
        { fileId: 'b', fileName: 'movie.nfo', pickCode: 'b-pick' },
      ],
      updatedAt: 1,
    };
    storageMock.map.set(STORAGE_KEYS.DRIVE115_LIBRARY_STATE, {
      ...emptyState,
      entries: [entry],
    });
    const getFileDownloadUrl = vi.fn().mockResolvedValue({
      success: false,
      gateBlocked: true,
      reason: '770004-cooldown',
      retryAt: 54321,
      message: COOLDOWN_MESSAGE,
    });
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      getFileDownloadUrl,
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const resp = await callNfo({ type: 'DRIVE115_MEDIA_LIBRARY_RESOLVE_NFO', key: 'f1:v1' });

    expect(resp).toMatchObject({
      success: false,
      gateBlocked: true,
      reason: '770004-cooldown',
      retryAt: 54321,
    });
    expect(getFileDownloadUrl).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[J-06] 封面/NFO 在 token 不可用时直接返回可读错误，不请求直链与 CDN', async () => {
    setupGate();
    const getFileDownloadUrl = vi.fn();
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: false, message: COOLDOWN_MESSAGE })),
      getFileDownloadUrl,
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const cover = await callCover({ type: 'DRIVE115_MEDIA_LIBRARY_RESOLVE_COVER_URL', pickCode: 'cover-pick' });
    expect(cover.success).toBe(false);
    expect(cover.message).toContain('770004');
    expect(getFileDownloadUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[取消] 取消不把 AbortSignal 传给 115 请求层，在途请求完成后不产生额外请求', async () => {
    setupGate();
    let resolveList: ((value: unknown) => void) | undefined;
    let listArgs: any;
    const listFiles = vi.fn((args: any) => {
      listArgs = args;
      return new Promise((resolve) => {
        resolveList = resolve;
      });
    });
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      listFiles,
    } as never);
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      const pending = deps.listFiles({ cid: 'root', signal: deps.signal });
      const listed = await pending;
      expect(listed).toMatchObject({ success: true, data: [] });
      return { success: true, keptPrevious: false, state: emptyState, message: '索引完成：0 条' } as never;
    });

    const indexPromise = callIndex();
    await waitFor(() => listFiles.mock.calls.length > 0);
    expect(listArgs.signal).toBeUndefined();

    const cancelResp = await callCancel();
    expect(cancelResp).toMatchObject({ success: true, running: true });

    resolveList?.({ success: true, data: [] });
    const resp = await indexPromise;

    expect(resp.success).toBe(true);
    expect(listArgs.signal).toBeUndefined();
    expect(listFiles).toHaveBeenCalledTimes(1);
  });

  it('[取消] 已取消后再进入 listFiles：直接返回已取消且不发 115 请求', async () => {
    setupGate();
    const listFiles = vi.fn();
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      listFiles,
    } as never);
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      const cancelPromise = callCancel();
      while (!deps.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await cancelPromise;
      const listed = await deps.listFiles({ cid: 'root', signal: deps.signal });
      expect(listed).toMatchObject({ success: false, message: '索引已取消' });
      return {
        success: false,
        cancelled: true,
        keptPrevious: false,
        state: { ...emptyState, lastError: '索引已取消' },
        message: '索引已取消',
      } as never;
    });

    const resp = await callIndex();

    expect(resp).toMatchObject({ success: false, cancelled: true });
    expect(listFiles).not.toHaveBeenCalled();
  });

  it('[J-10] 索引器因闸门中断时：handlers 保存断点/报告/历史并回传可恢复状态', async () => {
    setupGate();
    const retryAt = gateNow + 3_600_000;
    const report = {
      indexed: [],
      skipped: [],
      indexedTotal: 0,
      skippedTotal: 0,
      skipReasonCounts: {},
      truncatedList: false,
      rootsTotal: 1,
      rootsDone: 0,
      apiCalls: 1,
      truncatedFolders: 0,
      startedAt: gateNow,
      finishedAt: gateNow + 1,
      error: `索引已暂停：${COOLDOWN_MESSAGE}`,
    };
    const checkpoint = {
      version: 1,
      rootCids: ['root'],
      scanDepth: 2,
      nextRootIndex: 0,
      rootListingComplete: true,
      nextRootOffset: 0,
      pendingQueue: [{ cid: 'f1', name: 'SSIS-001', depth: 1, rootCid: 'root' }],
      stats: emptyState.stats,
      containerFoldersSeen: 0,
      report,
      consecutiveBackoffs: 1,
      resumeAt: retryAt,
      createdAt: gateNow,
      updatedAt: gateNow,
    };
    vi.mocked(getDrive115V2Service).mockReturnValue({
      getValidAccessToken: vi.fn(async () => ({ success: true, accessToken: 'tok' })),
      listFiles: vi.fn(),
    } as never);
    vi.mocked(indexDrive115Roots).mockImplementation(async (deps: any) => {
      // 真实索引器在闸门中断时会推送 error 进度，这里同步模拟
      deps.onProgress?.({
        phase: 'error',
        message: `索引已暂停：${COOLDOWN_MESSAGE}`,
        rootsTotal: 1,
        rootsDone: 0,
        foldersSeen: 0,
        indexed: 0,
        skipped: 0,
        apiCalls: 1,
      });
      return {
        success: false,
        keptPrevious: false,
        state: { ...emptyState, lastError: `索引已暂停：${COOLDOWN_MESSAGE}` },
        report,
        checkpoint,
        resumable: true,
        gateBlocked: true,
        gateReason: '770004-cooldown',
        retryAt,
        message: `索引已暂停：${COOLDOWN_MESSAGE}`,
      } as never;
    });

    const resp = await callIndex();

    expect(resp).toMatchObject({
      success: false,
      resumable: true,
      gateBlocked: true,
      gateReason: '770004-cooldown',
      retryAt,
    });
    await expect(loadDrive115IndexCheckpoint()).resolves.toMatchObject({
      rootCids: ['root'],
      pendingQueue: [{ cid: 'f1' }],
      resumeAt: retryAt,
    });
    expect(alarmCreate).toHaveBeenCalled();
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_HISTORY)).toEqual([report]);
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_REPORT)).toMatchObject({
      error: expect.stringContaining('770004'),
    });
    expect(storageMock.savedSettings.at(-1)?.drive115?.mediaLibraryLastIndexError).toContain('770004');
    expect(storageMock.map.get(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS)).toMatchObject({
      phase: 'error',
      running: false,
    });
  });
});
