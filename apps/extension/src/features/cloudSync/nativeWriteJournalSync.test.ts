/**
 * @file nativeWriteJournalSync.test.ts
 * @description 原站写记录（native_write_journal）跨端同步：上行入队、下行写回、墓碑删除、下行不回环。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncEntity } from '@javdb/sync-protocol';
import type { NativeWriteJournalEntry } from '../../shared/protocols/siteMovie';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  upsertPending: vi.fn(async (_entities: unknown[]) => undefined),
  scheduleKick: vi.fn(),
  clearPending: vi.fn(async () => undefined),
  ensureInitialPending: vi.fn(async () => 0),
  listCloudPending: vi.fn(async () => []),
  refreshPending: vi.fn(async () => 0),
}));

/** 内存假库：只实现 nativeWriteJournal store 用到的 put/get/getAll/delete 与事务 done/abort。 */
function installFakeJournalDb(initial: NativeWriteJournalEntry[] = []) {
  const rows = new Map<string, NativeWriteJournalEntry>();
  for (const row of initial) rows.set(row.id, structuredClone(row));
  const store = {
    put: async (value: NativeWriteJournalEntry) => { rows.set(value.id, structuredClone(value)); },
    get: async (id: string) => {
      const value = rows.get(id);
      return value === undefined ? undefined : structuredClone(value);
    },
    getAll: async () => [...rows.values()].map(value => structuredClone(value)),
    delete: async (id: string) => { rows.delete(id); },
  };
  const db = {
    transaction: () => ({ store, done: Promise.resolve(), abort: () => {} }),
  };
  mocks.open.mockResolvedValue(db);
  return rows;
}

vi.mock('../../platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: mocks.open,
  closeMultisiteDatabase: vi.fn(async () => undefined),
}));
vi.mock('./chromePendingStore', () => ({
  upsertCloudPending: mocks.upsertPending,
  clearCloudPending: mocks.clearPending,
  ensureInitialPending: mocks.ensureInitialPending,
  listCloudPending: mocks.listCloudPending,
  refreshCloudPendingWatchedFields: mocks.refreshPending,
}));
vi.mock('./localChangeDebounce', () => ({ scheduleCloudSyncAfterLocalChange: mocks.scheduleKick }));

const JOURNAL_ID = '11111111-2222-3333-4444-555555555555';

function makeEntry(over: Partial<NativeWriteJournalEntry> = {}): NativeWriteJournalEntry {
  return {
    id: JOURNAL_ID,
    siteId: 'javbus',
    origin: 'https://javbus.com',
    ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-123' },
    target: 'ABC-123',
    intent: 'favorite',
    at: 1000,
    result: 'unknown',
    reason: '请求未确认，结果未确认，请手动核对原站',
    ...over,
  };
}

function journalEntity(entry: NativeWriteJournalEntry, over: Partial<SyncEntity> = {}): SyncEntity {
  return {
    id: entry.id,
    type: 'native_write_journal',
    revision: 1,
    updatedAt: entry.at,
    payload: entry,
    ...over,
  };
}

describe('native_write_journal 实体映射', () => {
  it('只带出日志字段，不含响应体与令牌', async () => {
    const { nativeWriteJournalToSyncEntity } = await import('./toSyncEntity');
    const entry = makeEntry({ result: 'known-success', reason: undefined });
    // 即使本机对象上混入了多余字段，也不得被带进同步实体
    const dirty = { ...entry, token: 'secret-token', body: '{"act":"ok"}' } as unknown as NativeWriteJournalEntry;
    const entity = nativeWriteJournalToSyncEntity(dirty);
    expect(entity).not.toBeNull();
    expect(entity?.type).toBe('native_write_journal');
    expect(entity?.id).toBe(JOURNAL_ID);
    expect(entity?.updatedAt).toBe(1000);
    expect(Object.keys(entity?.payload as object).sort()).toEqual(
      ['at', 'id', 'intent', 'origin', 'ref', 'result', 'siteId', 'target'],
    );
    expect(JSON.stringify(entity)).not.toContain('secret-token');
    expect(JSON.stringify(entity)).not.toContain('"act"');
  });

  it('缺 id 的条目不产实体', async () => {
    const { nativeWriteJournalToSyncEntity } = await import('./toSyncEntity');
    expect(nativeWriteJournalToSyncEntity(makeEntry({ id: '' }))).toBeNull();
  });
});

describe('native_write_journal 上行', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('本地 append 一条日志后产生同步实体并入队（unknown 同样入队）', async () => {
    installFakeJournalDb();
    const { appendNativeWriteJournal } = await import('../../platform/storage/nativeWriteJournalStore');
    const entry = makeEntry({ result: 'unknown' });

    await appendNativeWriteJournal(entry);
    await vi.waitFor(() => expect(mocks.upsertPending).toHaveBeenCalledTimes(1));

    const [entities] = mocks.upsertPending.mock.calls[0];
    expect(entities).toEqual([
      expect.objectContaining({
        type: 'native_write_journal',
        id: JOURNAL_ID,
        updatedAt: 1000,
        payload: entry,
      }),
    ]);
    await vi.waitFor(() => expect(mocks.scheduleKick).toHaveBeenCalled());
  });

  it('下行回声写入跳过入队（skipCloudEnqueue）', async () => {
    installFakeJournalDb();
    const { appendNativeWriteJournal } = await import('../../platform/storage/nativeWriteJournalStore');
    await appendNativeWriteJournal(makeEntry(), { skipCloudEnqueue: true });
    await Promise.resolve();
    expect(mocks.upsertPending).not.toHaveBeenCalled();
  });
});

describe('native_write_journal 下行', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('远端新增写回本地 store，本地读得到', async () => {
    const rows = installFakeJournalDb();
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const entry = makeEntry({ result: 'known-success', reason: undefined });

    await createExtensionEntityStore().applyRemote([journalEntity(entry)]);

    expect(rows.get(JOURNAL_ID)).toEqual(entry);
  });

  it('远端墓碑（deletedAt）删除本地行', async () => {
    const rows = installFakeJournalDb([makeEntry()]);
    const { createExtensionEntityStore } = await import('./extensionEntityStore');

    await createExtensionEntityStore().applyRemote([
      { type: 'native_write_journal', id: JOURNAL_ID, revision: 1, updatedAt: 2000, deletedAt: 2000, payload: null },
    ]);

    expect(rows.has(JOURNAL_ID)).toBe(false);
  });

  it('下行不回环：不产生新的入队', async () => {
    installFakeJournalDb();
    const { createExtensionEntityStore } = await import('./extensionEntityStore');
    const entry = makeEntry();

    await createExtensionEntityStore().applyRemote([
      journalEntity(entry),
      { type: 'native_write_journal', id: 'aaaaaaaa-2222-3333-4444-555555555555', revision: 2, updatedAt: 3000, deletedAt: 3000, payload: null },
    ]);
    await Promise.resolve();

    expect(mocks.upsertPending).not.toHaveBeenCalled();
    expect(mocks.scheduleKick).not.toHaveBeenCalled();
  });

  it('LWW：更旧的远端行不覆盖本地较新日志', async () => {
    const local = makeEntry({ at: 5000, result: 'known-success', reason: undefined });
    const rows = installFakeJournalDb([local]);
    const { createExtensionEntityStore } = await import('./extensionEntityStore');

    await createExtensionEntityStore().applyRemote([
      journalEntity(makeEntry({ at: 1000 }), { updatedAt: 1000 }),
    ]);

    expect(rows.get(JOURNAL_ID)).toEqual(local);
  });

  it('形状不合法的下行 payload 丢弃，不写本地', async () => {
    const rows = installFakeJournalDb();
    const { createExtensionEntityStore } = await import('./extensionEntityStore');

    await createExtensionEntityStore().applyRemote([
      { type: 'native_write_journal', id: JOURNAL_ID, revision: 1, updatedAt: 1000, payload: { id: JOURNAL_ID, token: 'x' } },
    ]);

    expect(rows.has(JOURNAL_ID)).toBe(false);
  });
});

describe('native_write_journal 覆盖断言', () => {
  it('协议矩阵、协议类型表与扩展适配器类型表一致', async () => {
    const protocol = await import('@javdb/sync-protocol');
    const { EXTENSION_SYNC_ENTITY_TYPES, assertExtensionCloudAdapterCoverage } = await import('./extensionEntityStore');
    expect(protocol.SYNC_ENTITY_TYPES).toContain('native_write_journal');
    expect(protocol.accountEntityTypesFromMatrix()).toContain('native_write_journal');
    expect(EXTENSION_SYNC_ENTITY_TYPES).toContain('native_write_journal');
    protocol.assertAccountEntityTypesComplete();
    expect(() => assertExtensionCloudAdapterCoverage()).not.toThrow();
  });
});

afterEach(() => {
  vi.clearAllMocks();
});
