/**
 * @file manager.streamerSubscription.test.ts
 * @description 隔离用例：直播平台主播不产生新作品订阅（订阅上行会让云端反复抓不存在的 JavDB 演员页）
 * @module features/newWorks
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STREAMER = vi.hoisted(() => ({
  id: 'live-1',
  name: 'newbie',
  source: 'stripchat',
  aliases: [] as string[],
  gender: 'unknown',
  category: 'unknown',
  profileUrl: 'https://zh.stripchat.com/newbie',
  createdAt: 1,
  updatedAt: 1,
}));

const JAVDB_ACTOR = vi.hoisted(() => ({
  id: 'javdb-1',
  name: '有码女优',
  aliases: [] as string[],
  gender: 'female',
  category: 'censored',
  profileUrl: 'https://javdb.com/actors/javdb-1',
  createdAt: 1,
  updatedAt: 1,
}));

vi.mock('../../platform/storage/indexedDb', () => ({
  newWorksPut: vi.fn(),
  newWorksBulkPut: vi.fn(),
}));

vi.mock('../../utils/storage', () => ({
  getValue: vi.fn(async (_key: string, fallback?: unknown) => fallback),
  setValue: vi.fn(async () => undefined),
}));

vi.mock('../../utils/logController', () => ({
  log: { info: vi.fn(), verbose: vi.fn(), warn: vi.fn(), error: vi.fn(), privacy: vi.fn(), storage: vi.fn(), debug: vi.fn() },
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

vi.mock('../actors', async () => ({
  ...(await vi.importActual('../actors')),
  actorManager: {
    getActorById: vi.fn(async (id: string) => (id === 'live-1' ? STREAMER : id === 'javdb-1' ? JAVDB_ACTOR : null)),
  },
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

vi.mock('../cloudSync/enqueueLocalChange', () => ({
  enqueueSubscriptionChange: vi.fn(),
  enqueueSubscriptionDeletion: vi.fn(),
  scheduleEnqueue: vi.fn((task?: () => void) => {
    if (typeof task === 'function') task();
  }),
}));

import { NewWorksManager } from './manager';
import { enqueueSubscriptionChange } from '../cloudSync/enqueueLocalChange';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('主播不进新作品订阅集合', () => {
  it('给主播订阅会被挡下，原因说人话，且不入队上行', async () => {
    const manager = new NewWorksManager();

    await expect(manager.addSubscription('live-1')).rejects.toThrow(/StripChat/);

    expect(await manager.getSubscriptions()).toEqual([]);
    expect(enqueueSubscriptionChange).not.toHaveBeenCalled();
  });

  it('提示语里不出现内部说法', async () => {
    const manager = new NewWorksManager();
    let message = '';
    try {
      await manager.addSubscription('live-1');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('没有新作品可订阅');
    for (const banned of ['墓碑', '幂等', 'LWW', '闭环', '收口', '落库']) {
      expect(message).not.toContain(banned);
    }
  });

  it('JavDB 演员照旧能订阅（零行为变化）', async () => {
    const manager = new NewWorksManager();

    await manager.addSubscription('javdb-1');

    const subs = await manager.getSubscriptions();
    expect(subs.map(sub => sub.actorId)).toEqual(['javdb-1']);
  });
});
