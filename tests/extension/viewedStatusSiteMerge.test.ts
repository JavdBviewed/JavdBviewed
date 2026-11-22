/**
 * @file viewedStatusSiteMerge.test.ts
 * @description 逻辑合并第 2 批（BUG3）：DB:VIEWED_STATUS_GET_MANY/_FOLDED 返回前并入新库 movieStates 状态。
 *              用例：①纯旧库行为不变 ②仅新库有状态→徽标返回新库状态（含 _FOLDED 变体、大小写折叠命中）
 *              ③同号双库取 updatedAt 新者（平手旧库在前；新库胜出透传旧库 mediaStateOverrides）
 *              ④kill-switch 关闭=纯旧库口径。另覆盖 legacyRecordId 绑定命中与新库读失败降级。
 *              假件形态仿 dbMessageRouterViewedCodeIndex.test.ts（router 级消息分发）+内存假 IDB（无 fake-indexeddb 依赖）。
 * @module tests/extension
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DAY = 24 * 60 * 60 * 1000;

const dbMock = vi.hoisted(() => ({
  viewedStatusGetMany: vi.fn(),
  viewedStatusGetManyFolded: vi.fn(),
  initDB: vi.fn(() => Promise.resolve({})),
}));

const stores = vi.hoisted(() => ({
  siteRows: [] as any[],
  siteRowsFails: false,
  legacyRecords: [] as any[],
}));

vi.mock('../../apps/extension/src/platform/storage/indexedDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/indexedDb')>();
  return { ...actual, ...dbMock };
});

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: vi.fn(async () => {
    if (stores.siteRowsFails) throw new Error('multisite broken');
    return {
      transaction: () => ({
        store: { getAll: async () => [...stores.siteRows] },
        done: Promise.resolve(),
      }),
    };
  }),
  closeMultisiteDatabase: vi.fn(),
}));

vi.mock('../../apps/extension/src/platform/storage/indexedDbConnection', () => ({
  initDB: vi.fn(async () => ({
    transaction: () => ({
      objectStore: () => ({
        get: async (key: string) => stores.legacyRecords.find((record: any) => record.id === key),
        getAllKeys: async () => stores.legacyRecords.map((record: any) => record.id),
      }),
      done: Promise.resolve(),
    }),
  })),
  resetDBConnection: vi.fn(),
}));

function siteRecord(overrides: {
  siteId?: string; externalId?: string; status?: string; updatedAt?: number;
  isFavorite?: boolean; legacyRecordId?: string;
} = {}): any {
  const siteId = overrides.siteId || 'missav';
  const externalId = overrides.externalId || 'ABC-123';
  return {
    key: JSON.stringify(['site', 1, siteId, 'movie', externalId]),
    schemaVersion: 1,
    ref: { siteId, kind: 'movie', externalId },
    status: overrides.status || 'viewed',
    updatedAt: overrides.updatedAt ?? DAY,
    bindingRevision: 0,
    ...(overrides.isFavorite !== undefined ? { isFavorite: overrides.isFavorite } : {}),
    ...(overrides.legacyRecordId ? { legacyRecordId: overrides.legacyRecordId } : {}),
  };
}

async function dispatch(type: string, ids: string[]): Promise<any> {
  const { registerDbMessageRouter } = await import('../../apps/extension/src/background/dbRouter');
  registerDbMessageRouter();
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
  if (!listener) throw new Error('DB message listener was not registered');
  return new Promise((resolve) => {
    const result = listener({ type, payload: { ids } }, {} as chrome.runtime.MessageSender, resolve);
    expect(result).toBe(true);
  });
}

describe('BUG3 列表徽标状态并库（DB:VIEWED_STATUS_GET_MANY/_FOLDED）', () => {
  beforeEach(() => {
    vi.resetModules();
    dbMock.viewedStatusGetMany.mockReset();
    dbMock.viewedStatusGetManyFolded.mockReset();
    stores.siteRows = [];
    stores.siteRowsFails = false;
    stores.legacyRecords = [];
    globalThis.localStorage?.removeItem?.('jdb.unifiedReadDisabled');
  });

  afterEach(() => {
    globalThis.localStorage?.removeItem?.('jdb.unifiedReadDisabled');
    vi.resetModules();
  });

  it('①纯旧库：新库无行时返回与旧链逐字段一致', async () => {
    const legacy = [{ id: 'ABC-123', status: 'viewed', isFavorite: true }];
    dbMock.viewedStatusGetMany.mockResolvedValue(legacy);
    const response = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123', 'DEF-456']);
    expect(response.success).toBe(true);
    expect(response.records).toEqual(legacy);
  });

  it('②仅新库有状态：徽标返回新库状态（大小写折叠命中，_FOLDED 同链）', async () => {
    dbMock.viewedStatusGetMany.mockResolvedValue([]);
    stores.siteRows = [siteRecord({ externalId: 'abc-123', status: 'want', isFavorite: true })];
    const response = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123']);
    expect(response.records).toEqual([{ id: 'ABC-123', status: 'want', isFavorite: true }]);

    dbMock.viewedStatusGetManyFolded.mockResolvedValue([]);
    const folded = await dispatch('DB:VIEWED_STATUS_GET_MANY_FOLDED', ['SSIS-001']);
    expect(folded.records).toEqual([]);
    stores.siteRows = [siteRecord({ externalId: 'ssis-001', status: 'browsed' })];
    const folded2 = await dispatch('DB:VIEWED_STATUS_GET_MANY_FOLDED', ['SSIS-001']);
    expect(folded2.records).toEqual([{ id: 'SSIS-001', status: 'browsed', isFavorite: false }]);
  });

  it('③同号双库：updatedAt 新者胜；平手旧库在前；新库胜出透传旧库 mediaStateOverrides', async () => {
    const legacySummary = { id: 'ABC-123', status: 'viewed', isFavorite: false, mediaStateOverrides: { inLibrary: true } };
    dbMock.viewedStatusGetMany.mockResolvedValue([legacySummary]);

    // 新库更新 → 新库状态生效，mediaStateOverrides 保留。
    stores.legacyRecords = [{ id: 'ABC-123', updatedAt: DAY }];
    stores.siteRows = [siteRecord({ externalId: 'ABC-123', status: 'want', updatedAt: 2 * DAY })];
    const siteWins = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123']);
    expect(siteWins.records).toEqual([{ id: 'ABC-123', status: 'want', isFavorite: false, mediaStateOverrides: { inLibrary: true } }]);

    // 旧库更新 → 原样旧库摘要。
    stores.siteRows = [siteRecord({ externalId: 'ABC-123', status: 'want', updatedAt: DAY - 1 })];
    const legacyWins = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123']);
    expect(legacyWins.records).toEqual([legacySummary]);

    // 平手 → 旧库在前（第 1 批口径）。
    stores.siteRows = [siteRecord({ externalId: 'ABC-123', status: 'want', updatedAt: DAY })];
    const tie = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123']);
    expect(tie.records).toEqual([legacySummary]);
  });

  it('④kill-switch：jdb.unifiedReadDisabled=1 时回纯旧库口径', async () => {
    const legacy = [{ id: 'ABC-123', status: 'viewed', isFavorite: false }];
    dbMock.viewedStatusGetMany.mockResolvedValue(legacy);
    stores.siteRows = [siteRecord({ externalId: 'ABC-123', status: 'want', updatedAt: 10 * DAY })];
    stores.legacyRecords = [{ id: 'ABC-123', updatedAt: DAY }];
    globalThis.localStorage?.setItem?.('jdb.unifiedReadDisabled', '1');
    const response = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123', 'ONLY-SITE']);
    expect(response.records).toEqual(legacy);
  });

  it('legacyRecordId 绑定命中 + 新库读失败降级纯旧库', async () => {
    dbMock.viewedStatusGetMany.mockResolvedValue([{ id: 'media:xyz', status: 'viewed', isFavorite: false }]);
    stores.legacyRecords = [{ id: 'media:xyz', updatedAt: DAY }];
    stores.siteRows = [siteRecord({ externalId: 'ZZZ-9', legacyRecordId: 'media:xyz', status: 'want', updatedAt: 2 * DAY })];
    const bound = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['media:xyz']);
    expect(bound.records).toEqual([{ id: 'media:xyz', status: 'want', isFavorite: false }]);

    stores.siteRowsFails = true;
    stores.siteRows = [];
    dbMock.viewedStatusGetMany.mockResolvedValue([{ id: 'ABC-123', status: 'viewed', isFavorite: false }]);
    const degraded = await dispatch('DB:VIEWED_STATUS_GET_MANY', ['ABC-123']);
    expect(degraded.records).toEqual([{ id: 'ABC-123', status: 'viewed', isFavorite: false }]);
  });
});
