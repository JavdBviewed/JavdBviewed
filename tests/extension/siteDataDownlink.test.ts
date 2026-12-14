/**
 * @file siteDataDownlink.test.ts
 * @description site-data 云端下行回写订阅与发现作品：
 * 云端 subscription 写回 sourceSubscriptions；discovery-edge/state 写回 sourceWorks；
 * 下行直存不触发上行钩子（无新 outbox 任务、无补做登记）；旧云端数据缺字段不炸；
 * 本地更高 revision 时按接收层规则保留本地。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JcsValue } from '@javdb/sync-protocol';

const h = vi.hoisted(() => {
  type FakeStore = {
    rows: Map<string, Record<string, unknown>>;
    keyPath: string;
    index(name: string, path?: string): { getAll(key: unknown): Promise<Record<string, unknown>[]> };
    createIndex(name: string, path?: string): { createIndex(name: string, path?: string): Record<string, never> };
    get(key: unknown): Promise<Record<string, unknown> | undefined>;
    getAll(): Promise<Record<string, unknown>[]>;
    put(row: Record<string, unknown>): Promise<void>;
    delete(key: unknown): Promise<void>;
  };
  const databases = new Map<string, Map<string, FakeStore>>();
  const keyToString = (key: unknown): string => JSON.stringify(key);
  const openDB = async (dbName: string, _version: number, config?: {
    upgrade?: (db: { createObjectStore: (name: string, opts?: { keyPath?: string }) => FakeStore }, oldVersion: number, newVersion: number, tx: { objectStore: (name: string) => FakeStore }) => void;
  }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map<string, FakeStore>();
      databases.set(dbName, dbStores);
      const createObjectStore = (name: string, opts?: { keyPath?: string }): FakeStore => {
        const keyPath = opts?.keyPath ?? 'key';
        const rows = new Map<string, Record<string, unknown>>();
        const indexes = new Map<string, string>();
        const store: FakeStore = {
          rows,
          keyPath,
          index: (indexName: string, path?: string) => {
            const lookup = indexes.get(indexName) ?? path ?? 'partitionId';
            return { getAll: async (key: unknown) => [...rows.values()].filter(row => row[lookup] === key) };
          },
          createIndex: (indexName: string, path?: string) => {
            if (path) indexes.set(indexName, path);
            return { createIndex: () => ({}) };
          },
          get: async (key: unknown) => rows.get(keyToString(key)),
          getAll: async () => [...rows.values()],
          put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), row); },
          delete: async (key: unknown) => { rows.delete(keyToString(key)); },
        };
        dbStores?.set(name, store);
        return store;
      };
      const upgradeDb = { createObjectStore };
      const upgradeTx = {
        objectStore: (name: string): FakeStore => {
          const store = dbStores?.get(name);
          if (!store) throw new Error(`store not created: ${name}`);
          return store;
        },
      };
      config?.upgrade?.(upgradeDb, 0, _version, upgradeTx);
    }
    const makeTransaction = (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const inTx = new Map(names.map(name => [name, dbStores?.get(name)]));
      const byName = (name: string): FakeStore => {
        const store = inTx.get(name);
        if (!store) throw new Error(`store not in transaction: ${name}`);
        return store;
      };
      const tx: Record<string, unknown> = {
        store: names.length === 1 ? byName(names[0]) : byName,
        objectStore: byName,
        done: Promise.resolve(),
        abort: () => { throw new Error('abort'); },
      };
      for (const name of names) tx[name] = inTx.get(name);
      return tx;
    };
    return {
      transaction: (storeNames: string | string[]) => makeTransaction(storeNames),
      close: async () => { databases.delete(dbName); },
    };
  };
  return { clearAll: () => { databases.clear(); }, openDB };
});

vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { actorKey } from '../../apps/extension/src/shared/protocols/sourceSubscription';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import { SiteDataBootstrapPuller } from '../../apps/extension/src/features/siteData/siteDataBootstrap';
import type { SiteDataTransportResponse } from '../../apps/extension/src/features/siteData/siteDataMutation';
import { closeMultisiteDatabase, openMultisiteDatabase } from '../../apps/extension/src/platform/storage/multisiteDatabase';
import * as dbApi from '../../apps/extension/src/platform/storage/siteDataDatabase';
import { takeSiteDataReplayEntries } from '../../apps/extension/src/features/siteData/siteDataReplayQueue';

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};

const NOW = 1_700_000_000_000;
const H = 'H-100';
const ACTOR = { siteId: 'javbus', kind: 'actor', externalId: 'A-1' } as const;
const MOVIE = { siteId: 'javbus', kind: 'movie', externalId: 'M-1' } as const;
const ACTOR_SITE_REF = ['site', 1, 'javbus', 'actor', 'A-1'];
const MOVIE_SITE_REF = ['site', 1, 'javbus', 'movie', 'M-1'];
const SUB_KEY = ['subscription', 1, ACTOR_SITE_REF, 'new-works'];
const DISC_KEY = ['discovery', 1, MOVIE_SITE_REF, SUB_KEY];
const WORK_KEY = ['work', 1, MOVIE_SITE_REF];
const STATE_READ_KEY = ['discovery-state', 1, WORK_KEY, 'read'];
const STATE_HIDDEN_KEY = ['discovery-state', 1, WORK_KEY, 'hidden'];

function jsonResponse(obj: unknown): SiteDataTransportResponse {
  return { status: 200, bodyBytes: new TextEncoder().encode(JSON.stringify(obj)) };
}

function makePuller(bootstrapRecords: unknown[], changes?: unknown): SiteDataBootstrapPuller {
  const transport = {
    postBootstrap: async (): Promise<SiteDataTransportResponse> => jsonResponse({
      bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1',
    }),
    getBootstrapPage: async (): Promise<SiteDataTransportResponse> => jsonResponse({
      bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: bootstrapRecords, nextPageToken: null, changesCursor: H,
    }),
    getChanges: async (cursor?: string): Promise<SiteDataTransportResponse> => jsonResponse(changes ?? {
      cursor: cursor ?? H, nextCursor: 'H-200', epoch: 'epoch-1', changes: [],
    }),
  };
  return new SiteDataBootstrapPuller({ endpoint, transport, now: () => NOW });
}

async function readSubscription(): Promise<Record<string, unknown> | undefined> {
  const tx = (await openMultisiteDatabase()).transaction('sourceSubscriptions', 'readonly');
  const row = await tx.store.get(actorKey(ACTOR));
  await tx.done;
  return row as unknown as Record<string, unknown> | undefined;
}

async function readWork(): Promise<Record<string, unknown> | undefined> {
  const tx = (await openMultisiteDatabase()).transaction('sourceWorks', 'readonly');
  const row = await tx.store.get(siteMovieKey(MOVIE));
  await tx.done;
  return row as unknown as Record<string, unknown> | undefined;
}

beforeEach(async () => {
  vi.useRealTimers();
  await dbApi.closeSiteDataDatabase();
  await closeMultisiteDatabase();
  h.clearAll();
  await takeSiteDataReplayEntries();
});

describe('site-data 下行回写订阅/发现', () => {
  it('云端 subscription 回写本地 sourceSubscriptions，且不回环生成 outbox/补做任务', async () => {
    const puller = makePuller([
      { kind: 'subscription', key: SUB_KEY, revision: 2, deleted: false, payload: { enabled: true, subscribedAt: NOW, displayName: 'Actor A' } },
    ]);
    const outcome = await puller.runBootstrap();
    expect(outcome.savedCount).toBe(1);
    const subscription = await readSubscription();
    expect(subscription).toMatchObject({
      key: actorKey(ACTOR),
      ref: ACTOR,
      name: 'Actor A',
      enabled: true,
      revision: 2,
      createdAt: NOW,
    });
    expect(await dbApi.listSiteDataActions(endpoint, { includeIsolated: true })).toEqual([]);
    expect(await takeSiteDataReplayEntries()).toEqual([]);
  });

  it('云端 discovery-edge/state 回写本地作品与 read/hidden 状态（记录乱序也能应用）', async () => {
    const puller = makePuller([
      { kind: 'discovery-state', key: STATE_READ_KEY, revision: 1, deleted: false, payload: { value: true } },
      { kind: 'discovery-state', key: STATE_HIDDEN_KEY, revision: 1, deleted: false, payload: { value: true } },
      { kind: 'subscription', key: SUB_KEY, revision: 1, deleted: false, payload: { enabled: true, subscribedAt: NOW, displayName: 'Actor A' } },
      { kind: 'discovery-edge', key: DISC_KEY, revision: 1, deleted: false, payload: { firstDiscoveredAt: NOW, subscriptionRevision: 1, releaseDateCandidateKey: null } },
    ]);
    await puller.runBootstrap();
    const work = await readWork();
    expect(work).toMatchObject({
      key: siteMovieKey(MOVIE),
      isRead: true,
      isHidden: true,
      discoveredAt: NOW,
      stateChoices: { isRead: true, isHidden: true },
    });
    const sources = work?.['sources'] as Array<Record<string, unknown>>;
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ subscriptionKey: actorKey(ACTOR), ref: ACTOR, name: 'Actor A', discoveredAt: NOW });
    const movie = work?.['movie'] as Record<string, unknown>;
    expect(movie['ref']).toEqual(MOVIE);
    expect(await dbApi.listSiteDataActions(endpoint, { includeIsolated: true })).toEqual([]);
    expect(await takeSiteDataReplayEntries()).toEqual([]);
  });

  it('旧云端数据缺字段不炸，缺省字段按容错处理且其它记录继续应用', async () => {
    const puller = makePuller([
      { kind: 'subscription', key: SUB_KEY, revision: 1, deleted: false, payload: { enabled: true } },
      { kind: 'discovery-edge', key: DISC_KEY, revision: 1, deleted: false, payload: {} },
      { kind: 'discovery-state', key: STATE_READ_KEY, revision: 1, deleted: false, payload: {} },
    ]);
    await expect(puller.runBootstrap()).resolves.toMatchObject({ savedCount: 3 });
    const subscription = await readSubscription();
    expect(subscription).toMatchObject({ name: 'A-1', enabled: true, revision: 1, createdAt: NOW });
    const work = await readWork();
    expect(work).toMatchObject({ isRead: false, isHidden: false, discoveredAt: NOW });
    expect(await dbApi.listSiteDataActions(endpoint, { includeIsolated: true })).toEqual([]);
  });

  it('云端 revision 低于本地记录时保留本地订阅与作品状态', async () => {
    const first = makePuller([
      { kind: 'subscription', key: SUB_KEY, revision: 5, deleted: false, payload: { enabled: true, subscribedAt: NOW, displayName: 'New Name' } },
      { kind: 'discovery-edge', key: DISC_KEY, revision: 5, deleted: false, payload: { firstDiscoveredAt: NOW } },
      { kind: 'discovery-state', key: STATE_READ_KEY, revision: 5, deleted: false, payload: { value: true } },
    ]);
    await first.runBootstrap();
    const changes = {
      cursor: H,
      nextCursor: 'H-200',
      epoch: 'epoch-1',
      changes: [{
        changeSeq: 1,
        records: [
          { kind: 'subscription', key: SUB_KEY, revision: 3, deleted: false, payload: { enabled: false, displayName: 'Old Name' } },
          { kind: 'discovery-state', key: STATE_READ_KEY, revision: 3, deleted: false, payload: { value: false } },
        ],
      }],
    };
    const second = makePuller([], changes);
    const outcome = await second.pullChangesPage();
    expect(outcome.skippedLower).toBe(2);
    expect(await readSubscription()).toMatchObject({ name: 'New Name', enabled: true, revision: 5 });
    expect(await readWork()).toMatchObject({ isRead: true });
  });

  it('云端取消订阅墓碑回写本地 removedAt 与停用状态', async () => {
    const first = makePuller([
      { kind: 'subscription', key: SUB_KEY, revision: 1, deleted: false, payload: { enabled: true, subscribedAt: NOW, displayName: 'Actor A' } },
    ]);
    await first.runBootstrap();
    const changes = {
      cursor: H,
      nextCursor: 'H-200',
      epoch: 'epoch-1',
      changes: [{
        changeSeq: 1,
        records: [{ kind: 'subscription', key: SUB_KEY, revision: 2, deleted: true, payload: null }],
      }],
    };
    const second = makePuller([], changes);
    await second.pullChangesPage();
    expect(await readSubscription()).toMatchObject({ enabled: false, removedAt: NOW, revision: 2 });
    expect(await dbApi.listSiteDataActions(endpoint, { includeIsolated: true })).toEqual([]);
  });
});
