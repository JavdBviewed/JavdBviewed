/**
 * @file manager.applyViewedStatusChanges.test.ts
 * @description 番号库变化事件的局部对账：只处理命中 matchId 的新作品（三态映射 / 未命中不动 / 空入参不查库）
 * @module features/newWorks
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------- 依赖 mock（与 manager.newWorksPersist.test.ts 同构） ----------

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

vi.mock('../actors', async () => ({
  ...(await vi.importActual('../actors')),
  actorManager: {},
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

import { NewWorksManager } from './manager';
import { newWorksBulkPut } from '../../platform/storage/indexedDb';
import { getValue, setValue } from '../../utils/storage';
import {
  dbNewWorksGetAll,
  dbViewedStatusGetMany,
} from '../../dashboard/dbClient';
import type { NewWorkRecord } from './types';
import type { VideoRecord } from '../../types';

function makeWork(id: string, title: string, overrides: Partial<NewWorkRecord> = {}): NewWorkRecord {
  return {
    id,
    code: id,
    title,
    actorId: 'actor-1',
    actorName: '测试演员',
    discoveredAt: 1,
    releaseDate: '',
    isRead: false,
    status: 'new',
    ...overrides,
  } as NewWorkRecord;
}

describe('NewWorksManager.applyViewedStatusChanges 局部对账', () => {
  beforeEach(() => {
    vi.mocked(getValue).mockImplementation(async (_key: string, fallback?: unknown) => fallback);
    vi.mocked(newWorksBulkPut).mockResolvedValue(undefined);
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([]);
    vi.mocked(dbViewedStatusGetMany).mockResolvedValue([]);
  });

  it('只查命中的 matchId，并按 viewed / browsed / want 三态更新', async () => {
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([
      makeWork('w-viewed', 'ABC-001 标题'),
      makeWork('w-browsed', 'ABC-002 标题'),
      makeWork('w-want', 'ABC-003 标题', { isRead: true, status: 'viewed' }),
      makeWork('w-other', 'ZZZ-999 其它'),
    ]);
    vi.mocked(dbViewedStatusGetMany).mockResolvedValue([
      { id: 'ABC-001', status: 'viewed' },
      { id: 'ABC-002', status: 'browsed' },
      { id: 'ABC-003', status: 'want' },
    ] as Array<Pick<VideoRecord, 'id' | 'status'>>);

    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges(['ABC-001', 'ABC-002', 'ABC-003', 'NOT-EXIST']);

    // 只把命中的番号发去查库，未命中的 id 不进查询
    expect(vi.mocked(dbViewedStatusGetMany)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(dbViewedStatusGetMany)).toHaveBeenCalledWith(['ABC-001', 'ABC-002', 'ABC-003']);
    expect(result.updated).toBe(3);
    expect(result.details).toEqual([
      { id: 'w-viewed', oldStatus: 'unread', newStatus: 'read (viewed)' },
      { id: 'w-browsed', oldStatus: 'unread', newStatus: 'read (browsed)' },
      { id: 'w-want', oldStatus: 'read', newStatus: 'unread (want)' },
    ]);

    const bulkCall = vi.mocked(newWorksBulkPut).mock.calls[0][0] as NewWorkRecord[];
    expect(bulkCall.map(work => ({ id: work.id, isRead: work.isRead, status: work.status }))).toEqual([
      { id: 'w-viewed', isRead: true, status: 'viewed' },
      { id: 'w-browsed', isRead: true, status: 'browsed' },
      { id: 'w-want', isRead: false, status: 'want' },
    ]);
    expect(vi.mocked(setValue)).toHaveBeenCalledWith(
      'new_works_records',
      expect.objectContaining({
        'w-viewed': expect.objectContaining({ isRead: true, status: 'viewed' }),
        'w-want': expect.objectContaining({ isRead: false, status: 'want' }),
      }),
    );
  });

  it('标题没有番号时按作品 id 作为 matchId 匹配', async () => {
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([
      makeWork('XYZ-002', '没有番号前缀的标题'),
    ]);
    vi.mocked(dbViewedStatusGetMany).mockResolvedValue([
      { id: 'XYZ-002', status: 'browsed' },
    ] as Array<Pick<VideoRecord, 'id' | 'status'>>);

    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges(['XYZ-002']);

    expect(vi.mocked(dbViewedStatusGetMany)).toHaveBeenCalledWith(['XYZ-002']);
    expect(result.updated).toBe(1);
  });

  it('命中集合为空时直接返回，不查番号库也不写库', async () => {
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([
      makeWork('w-keep', 'ZZZ-999 其它'),
    ]);

    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges(['ABC-001']);

    expect(result).toEqual({ updated: 0, details: [] });
    expect(vi.mocked(dbViewedStatusGetMany)).not.toHaveBeenCalled();
    expect(vi.mocked(newWorksBulkPut)).not.toHaveBeenCalled();
    expect(vi.mocked(setValue)).not.toHaveBeenCalled();
  });

  it('空入参不读作品也不查番号库', async () => {
    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges([]);

    expect(result).toEqual({ updated: 0, details: [] });
    expect(vi.mocked(dbNewWorksGetAll)).not.toHaveBeenCalled();
    expect(vi.mocked(dbViewedStatusGetMany)).not.toHaveBeenCalled();
    expect(vi.mocked(newWorksBulkPut)).not.toHaveBeenCalled();
  });

  it('状态没有变化时不写回', async () => {
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([
      makeWork('ABC-001', 'ABC-001 标题', { isRead: true, status: 'viewed' }),
    ]);
    vi.mocked(dbViewedStatusGetMany).mockResolvedValue([
      { id: 'ABC-001', status: 'viewed' },
    ] as Array<Pick<VideoRecord, 'id' | 'status'>>);

    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges(['ABC-001']);

    expect(result).toEqual({ updated: 0, details: [] });
    expect(vi.mocked(newWorksBulkPut)).not.toHaveBeenCalled();
    expect(vi.mocked(setValue)).not.toHaveBeenCalled();
  });

  it('番号库读取失败时安静返回 0，由回到页面的全量对账兜底', async () => {
    vi.mocked(dbNewWorksGetAll).mockResolvedValue([
      makeWork('w-viewed', 'ABC-001 标题'),
    ]);
    vi.mocked(dbViewedStatusGetMany).mockRejectedValue(new Error('db unavailable'));

    const manager = new NewWorksManager();
    const result = await manager.applyViewedStatusChanges(['ABC-001']);

    expect(result).toEqual({ updated: 0, details: [] });
    expect(vi.mocked(newWorksBulkPut)).not.toHaveBeenCalled();
    expect(vi.mocked(setValue)).not.toHaveBeenCalled();
  });

  it('作品列表读取失败时退回内存表处理命中的作品', async () => {
    vi.mocked(dbNewWorksGetAll).mockRejectedValue(new Error('db unavailable'));
    vi.mocked(dbViewedStatusGetMany).mockResolvedValue([
      { id: 'ABC-001', status: 'viewed' },
    ] as Array<Pick<VideoRecord, 'id' | 'status'>>);

    const manager = new NewWorksManager();
    await manager.initialize();
    (manager as unknown as { newWorks: Map<string, NewWorkRecord> }).newWorks.set(
      'w-memory',
      makeWork('w-memory', 'ABC-001 标题'),
    );

    const result = await manager.applyViewedStatusChanges(['ABC-001']);

    expect(result.updated).toBe(1);
    expect(vi.mocked(newWorksBulkPut)).toHaveBeenCalled();
  });
});
