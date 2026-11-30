/**
 * @file manager.subscriptionCloudEnqueue.test.ts
 * @description 11-17 incremental-sync 死角 #4：new_works_subscriptions 存储键不在云同步
 *              白名单（订阅以 new_work_subscription 实体同步）。saveSubscriptions 落盘成功后
 *              必须把本批脏/删集合显式入队，否则订阅变更永远不上行。
 * @module features/newWorks
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------- 依赖 mock（与 manager.reloadConfig.test.ts 同构） ----------

vi.mock('../../platform/storage/indexedDb', () => ({
  newWorksPut: vi.fn(),
  newWorksBulkPut: vi.fn(),
}));

vi.mock('../../utils/storage', () => ({
  getValue: vi.fn(async (_key: string, fallback?: unknown) => fallback),
  setValue: vi.fn(async () => undefined),
}));

vi.mock('../../utils/logController', () => ({
  log: {
    info: vi.fn(),
    verbose: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    privacy: vi.fn(),
    storage: vi.fn(),
    debug: vi.fn(),
  },
  logController: { initialize: vi.fn(), updateConfig: vi.fn() },
}));

vi.mock('../../utils/config', () => ({
  STORAGE_KEYS: {
    NEW_WORKS_SUBSCRIPTIONS: 'new_works_subscriptions',
    NEW_WORKS_RECORDS: 'new_works_records',
    NEW_WORKS_CONFIG: 'new_works_config',
  },
  DEFAULT_NEW_WORKS_CONFIG: {
    checkInterval: 86400000,
    requestInterval: 3,
    filters: {},
    autoCheckEnabled: false,
    showActorPageScanButton: true,
  },
}));

// 真实导出照常带进来（主播来源判定要用），只替换 actorManager 单例
vi.mock('../actors', async () => ({
  ...(await vi.importActual('../actors')),
  actorManager: { getActorById: vi.fn() },
}));

vi.mock('../../dashboard/dbClient', () => ({
  dbNewWorksQuery: vi.fn(),
  dbNewWorksStats: vi.fn(),
  dbNewWorksGet: vi.fn(),
  dbNewWorksPut: vi.fn(),
  dbNewWorksBulkPut: vi.fn(),
  dbNewWorksDelete: vi.fn(),
  dbNewWorksGetAll: vi.fn(),
  dbViewedStatusGetMany: vi.fn(),
  dbViewedPage: vi.fn(),
}));

vi.mock('./newWorksDiagnostics', () => ({
  recordNewWorksDiagnosticCounter: vi.fn(),
  recordNewWorksDiagnosticError: vi.fn(),
  recordNewWorksDiagnosticValue: vi.fn(),
  beginNewWorksDiagnosticSpan: vi.fn(() => vi.fn()),
}));

const cloudEnqueue = vi.hoisted(() => ({
  scheduleEnqueue: vi.fn((task: () => Promise<void>) => { void task(); }),
  enqueueSubscriptionChange: vi.fn(async () => undefined),
  enqueueSubscriptionDeletion: vi.fn(async () => undefined),
}));

vi.mock('../cloudSync/enqueueLocalChange', () => cloudEnqueue);

import { NewWorksManager } from './manager';
import { getValue, setValue } from '../../utils/storage';

import type { ActorSubscription } from './types';

function makeSub(id: string): ActorSubscription {
  return {
    actorId: id,
    actorName: `演员 ${id}`,
    avatarUrl: '',
    subscribedAt: 1,
    enabled: true,
  };
}

/** 内存"chrome.storage"：按 key 返回最新快照 */
let storageData: Record<string, unknown> = {};

function registerStorageMock(): void {
  vi.mocked(getValue).mockImplementation(async (key: string, fallback?: unknown) => {
    const v = (storageData as Record<string, unknown>)[key];
    if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
    return fallback;
  });
}

async function initManager(): Promise<any> {
  const manager = new NewWorksManager() as any;
  await manager.initialize();
  return manager;
}

describe('NewWorksManager.saveSubscriptions 云同步入队（11-17 死角 #4）', () => {
  beforeEach(() => {
    storageData = {};
    registerStorageMock();
    vi.mocked(setValue).mockReset();
    vi.mocked(setValue).mockImplementation(async () => undefined);
    cloudEnqueue.scheduleEnqueue.mockClear();
    cloudEnqueue.scheduleEnqueue.mockImplementation((task: () => Promise<void>) => { void task(); });
    cloudEnqueue.enqueueSubscriptionChange.mockClear();
    cloudEnqueue.enqueueSubscriptionDeletion.mockClear();
  });

  it('脏订阅落盘后入队变更、删除入队墓碑，集合清空', async () => {
    storageData = {
      new_works_subscriptions: { A: makeSub('A'), B: makeSub('B') },
      new_works_records: {},
    };
    const manager = await initManager();
    (manager as any).dirtySubscriptionIds.add('B');
    (manager as any).localDeletedSubscriptionIds.add('A');

    await manager.saveSubscriptions();

    expect(cloudEnqueue.enqueueSubscriptionDeletion).toHaveBeenCalledWith('A');
    expect(cloudEnqueue.enqueueSubscriptionChange).toHaveBeenCalledTimes(1);
    const [changedId, payload] = cloudEnqueue.enqueueSubscriptionChange.mock.calls[0];
    expect(changedId).toBe('B');
    expect(payload).toMatchObject({ actorId: 'B' });
    expect((manager as any).dirtySubscriptionIds.size).toBe(0);
    expect((manager as any).localDeletedSubscriptionIds.size).toBe(0);
    expect(cloudEnqueue.scheduleEnqueue).toHaveBeenCalledTimes(1);
  });

  it('先删后加（同 id 既脏又删且内存仍在）：按变更上行而非墓碑', async () => {
    storageData = {
      new_works_subscriptions: { A: makeSub('A') },
      new_works_records: {},
    };
    const manager = await initManager();
    (manager as any).dirtySubscriptionIds.add('A');
    (manager as any).localDeletedSubscriptionIds.add('A');

    await manager.saveSubscriptions();

    expect(cloudEnqueue.enqueueSubscriptionDeletion).not.toHaveBeenCalled();
    expect(cloudEnqueue.enqueueSubscriptionChange).toHaveBeenCalledWith('A', expect.objectContaining({ actorId: 'A' }));
  });

  it('脏 id 已从内存移除（删除+入队竞态形态）：兜底入墓碑', async () => {
    storageData = {
      new_works_subscriptions: { A: makeSub('A') },
      new_works_records: {},
    };
    const manager = await initManager();
    (manager as any).dirtySubscriptionIds.add('Z');
    manager.subscriptions.delete('Z');

    await manager.saveSubscriptions();

    expect(cloudEnqueue.enqueueSubscriptionDeletion).toHaveBeenCalledWith('Z');
    expect(cloudEnqueue.enqueueSubscriptionChange).not.toHaveBeenCalled();
  });

  it('无脏无删：不触发入队（避免空转请求）', async () => {
    storageData = {
      new_works_subscriptions: { A: makeSub('A') },
      new_works_records: {},
    };
    const manager = await initManager();

    await manager.saveSubscriptions();

    expect(cloudEnqueue.scheduleEnqueue).not.toHaveBeenCalled();
  });

  it('落盘失败：不入队（脏集合保留，下次保存重试）', async () => {
    storageData = {
      new_works_subscriptions: { A: makeSub('A') },
      new_works_records: {},
    };
    const manager = await initManager();
    (manager as any).dirtySubscriptionIds.add('A');
    vi.mocked(setValue).mockRejectedValueOnce(new Error('storage quota'));

    await expect(manager.saveSubscriptions()).rejects.toThrow('storage quota');

    expect(cloudEnqueue.scheduleEnqueue).not.toHaveBeenCalled();
    expect((manager as any).dirtySubscriptionIds.has('A')).toBe(true);
  });
});
