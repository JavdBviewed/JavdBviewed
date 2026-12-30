/**
 * @file siteDataBootstrap.test.ts
 * @description 3.0 新域受控 bootstrap 与 changes 增量拉取（4a §1.6/§3.2/§4.5，母本§9.1/§7.2.1）：
 * 记录→siteId 路由（10 kind 键结构）、opaque 分流（未适配站点完整信封同事务、不写 consumer 标记、
 * 预算不足停止推进不淘汰）、bootstrap 页形状（末页 changesCursor=H/合法空完成/410 受控重启）、
 * changes 页形状（cursor 回显/epoch 先核/停滞防御）、单事务原子提交（坏页零写 cursor 不动）、
 * cursor-reset-required 受控修复（同 epoch 保留 pending / 异 epoch 隔离后重 bootstrap）。
 * 假 IDB 与内存 FakeTransport（无真实网络，模式同 siteDataReceive.test.ts）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JcsValue } from '@javdb/sync-protocol';

const h = vi.hoisted(() => {
  const databases = new Map<string, Map<string, {
    rows: Map<string, Record<string, unknown>>;
    keyPath: string;
    index(name: string, path: string): { getAll(key: unknown): Promise<Record<string, unknown>[]> };
    get(key: unknown): Promise<Record<string, unknown> | undefined>;
    getAll(): Promise<Record<string, unknown>[]>;
    put(row: Record<string, unknown>): Promise<void>;
    delete(key: unknown): Promise<void>;
  }>>();
  const keyToString = (key: unknown): string => JSON.stringify(key);
  type FakeUpgradeDb = {
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      createIndex: (name: string, path?: string) => { createIndex: (name: string, path?: string) => void };
    };
  };
  const openDB = async (dbName: string, _version: number, config?: { upgrade?: (db: FakeUpgradeDb) => void }) => {
    let dbStores = databases.get(dbName);
    if (!dbStores) {
      dbStores = new Map();
      databases.set(dbName, dbStores);
      config?.upgrade?.({
        createObjectStore: (name, opts) => {
          const keyPath = opts?.keyPath ?? 'key';
          const rows = new Map<string, Record<string, unknown>>();
          const indexes = new Map<string, string>();
          const store = {
            rows,
            keyPath,
            index: (indexName: string, path?: string) => {
              const lookup = indexes.get(indexName) ?? path ?? 'partitionId';
              return { getAll: async (key: unknown) => [...rows.values()].filter(row => row[lookup] === key) };
            },
            get: async (key: unknown) => rows.get(keyToString(key)),
            getAll: async () => [...rows.values()],
            put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), row); },
            delete: async (key: unknown) => { rows.delete(keyToString(key)); },
          };
          dbStores.set(name, store);
          const makeIndex = (n: string, p?: string) => {
            if (p) indexes.set(n, p);
            return { createIndex: (n2: string, p2?: string) => { if (p2) indexes.set(n2, p2); return { createIndex: () => ({}) }; } };
          };
          return { createIndex: makeIndex };
        },
      });
    }
    const makeTransaction = (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const inTx = new Map(names.map(name => [name, dbStores!.get(name)]));
      const byName = (name: string) => {
        const store = inTx.get(name);
        if (!store) throw new Error(`store not in transaction: ${name}`);
        return store;
      };
      const tx: Record<string, unknown> = {
        store: names.length === 1 ? inTx.get(names[0]) : byName,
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
  return {
    clearAll: () => { databases.clear(); },
    openDB,
  };
});
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

import type { SiteDataCloudEndpoint, SiteDataRecord } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { siteDataKeyForReceivedRecord } from '../../apps/extension/src/features/siteData/siteDataReceive';
import {
  BUILT_IN_ADAPTED_SITE_IDS,
  SiteDataBootstrapError,
  SiteDataBootstrapPuller,
  classifySiteDataPullRecords,
  parseSiteDataBootstrapInit,
  parseSiteDataBootstrapPage,
  parseSiteDataChangesPage,
  siteIdFromSiteDataRecord,
} from '../../apps/extension/src/features/siteData/siteDataBootstrap';
import type { SiteDataTransportResponse } from '../../apps/extension/src/features/siteData/siteDataMutation';
import * as dbApi from '../../apps/extension/src/platform/storage/siteDataDatabase';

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

const BUS_MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'];
const FIX_MOVIE = ['site', 1, 'fixture', 'movie', 'F-1'];
const LEGACY_VIDEO = ['legacy', 1, 'video', 'V-9'];
const MOVIE_WORK = ['work', 1, [...BUS_MOVIE]];
const SLOT = ['field', 1, [...BUS_MOVIE], 'favorite', 'zh-Hans'] as JcsValue[];
const FIX_SLOT = ['field', 1, [...FIX_MOVIE], 'favorite', 'zh-Hans'] as JcsValue[];
const OBS_ID = 'c'.repeat(64);
const HEAD_KEY = ['source-head', 1, 'ab'.repeat(16), [...SLOT]];
const FIX_HEAD_KEY = ['source-head', 1, 'cd'.repeat(16), [...FIX_SLOT]];
const CAND_KEY = ['candidate', 1, [...SLOT], 'complete', 'd'.repeat(64)];
const SUB_KEY = ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works'];
const DISC_KEY = ['discovery', 1, [...BUS_MOVIE], [...SUB_KEY]];
const DSTATE_KEY = ['discovery-state', 1, [...MOVIE_WORK], 'read'];
const SUG_KEY = ['suggestion', 1, [...BUS_MOVIE], [...MOVIE_WORK], 'e'.repeat(64)];
const DEC_KEY = ['decision', 1, 'site', [...BUS_MOVIE]];

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function jsonResponse(obj: unknown, status = 200): SiteDataTransportResponse {
  return { status, bodyBytes: textBytes(JSON.stringify(obj)) };
}

function localRecord(kind: string, key: unknown, revision: number, payload: unknown, deleted = false): SiteDataRecord {
  const logical = siteDataKeyForReceivedRecord(kind, key).logical;
  return {
    schemaVersion: 1,
    kind: kind as SiteDataRecord['kind'],
    key: logical,
    revision,
    deleted,
    payload: (deleted ? null : payload) as JcsValue | null,
    updatedAt: NOW - 1,
  };
}

// ---------------------------------------------------------------------------
// 记录 → siteId 路由（4a §1.1 键结构；结构违规 = record-schema 整页拒绝）
// ---------------------------------------------------------------------------

describe('siteIdFromSiteDataRecord（10 kind 键结构路由）', () => {
  it('site-anchor：movie SiteRef 直列', () => {
    expect(siteIdFromSiteDataRecord('site-anchor', BUS_MOVIE, { workKey: MOVIE_WORK })).toBe('javbus');
    expect(() => siteIdFromSiteDataRecord('site-anchor', ['site', 1, 'javbus', 'movie'], { workKey: MOVIE_WORK })).toThrow('record-schema');
  });
  it('source-candidate：键内 SourceSlot 第 3 成员', () => {
    expect(siteIdFromSiteDataRecord('source-candidate', CAND_KEY, { typedValue: {} })).toBe('javbus');
    expect(() => siteIdFromSiteDataRecord('source-candidate', ['candidate', 1, [...SLOT], 'complete'], { typedValue: {} })).toThrow('record-schema');
  });
  it('source-observation：键 = observationId 字符串，站点身份取 payload.sourceSlot', () => {
    const payload = { streamId: 'ab'.repeat(16), sourceSlot: [...SLOT], sampleSeq: 1, participationRevision: 1, previousObservationId: null, candidate: { coverage: 'complete', value: 'c', valueFingerprint: 'd'.repeat(64), validationVersion: 1, evidence: { kind: 'detail-field', profile: 'p' } }, observedAt: NOW };
    expect(siteIdFromSiteDataRecord('source-observation', OBS_ID, payload)).toBe('javbus');
    const fixPayload = { ...payload, sourceSlot: [...FIX_SLOT] };
    expect(siteIdFromSiteDataRecord('source-observation', OBS_ID, fixPayload)).toBe('fixture');
    expect(() => siteIdFromSiteDataRecord('source-observation', OBS_ID, { streamId: 'x' })).toThrow('record-schema');
  });
  it('source-head / source-participation：键尾 SourceSlot', () => {
    expect(siteIdFromSiteDataRecord('source-head', HEAD_KEY, { latestObservation: OBS_ID, lastCompleteObservation: null, sampleSeq: 1 })).toBe('javbus');
    expect(siteIdFromSiteDataRecord('source-participation', ['source-participation', 1, 'ab'.repeat(16), [...FIX_SLOT]], { mode: 'active' })).toBe('fixture');
    expect(() => siteIdFromSiteDataRecord('source-head', ['source-head', 1, 'x'], { latestObservation: OBS_ID })).toThrow('record-schema');
  });
  it('subscription：actorSiteRef', () => {
    expect(siteIdFromSiteDataRecord('subscription', SUB_KEY, { enabled: true, subscribedAt: NOW })).toBe('javbus');
    expect(() => siteIdFromSiteDataRecord('subscription', ['subscription', 1, 'nope'], { enabled: true, subscribedAt: NOW })).toThrow('record-schema');
  });
  it('discovery-edge：movieSiteRef', () => {
    expect(siteIdFromSiteDataRecord('discovery-edge', DISC_KEY, { firstDiscoveredAt: NOW, releaseDateCandidateKey: null, subscriptionRevision: 1 })).toBe('javbus');
  });
  it('discovery-state：workKey 种子（SiteRef 或 LegacyRef）', () => {
    expect(siteIdFromSiteDataRecord('discovery-state', DSTATE_KEY, { value: true })).toBe('javbus');
    const legacyKey = ['discovery-state', 1, ['work', 1, [...LEGACY_VIDEO]], 'hidden'];
    expect(siteIdFromSiteDataRecord('discovery-state', legacyKey, { value: false })).toBe('legacy');
    expect(() => siteIdFromSiteDataRecord('discovery-state', ['discovery-state', 1, ['work', 1, 'nope'], 'read'], { value: true })).toThrow('record-schema');
  });
  it('binding-suggestion：subjectRef（SiteRef/LegacyRef）', () => {
    expect(siteIdFromSiteDataRecord('binding-suggestion', SUG_KEY, { targetWorkKey: MOVIE_WORK, evidenceType: 'e', candidateRefs: [] })).toBe('javbus');
    const legacyKey = ['suggestion', 1, [...LEGACY_VIDEO], [...MOVIE_WORK], 'e'.repeat(64)];
    expect(siteIdFromSiteDataRecord('binding-suggestion', legacyKey, { targetWorkKey: MOVIE_WORK, evidenceType: 'e', candidateRefs: [] })).toBe('legacy');
  });
  it('binding-decision：subject 成员 site/legacy 分流', () => {
    expect(siteIdFromSiteDataRecord('binding-decision', DEC_KEY, { mode: 'bound', targetWorkKey: MOVIE_WORK })).toBe('javbus');
    const legacyKey = ['decision', 1, 'legacy', [...LEGACY_VIDEO]];
    expect(siteIdFromSiteDataRecord('binding-decision', legacyKey, { mode: 'blocked' })).toBe('legacy');
    expect(() => siteIdFromSiteDataRecord('binding-decision', ['decision', 1, 'weird', [...BUS_MOVIE]], { mode: 'bound' })).toThrow('record-schema');
  });
  it('内建适配集 = 五站（与 adapters 字面一致）', () => {
    expect([...BUILT_IN_ADAPTED_SITE_IDS].sort()).toEqual(['avmoo', 'javbus', 'javdb', 'javlibrary', 'missav']);
  });
});

// ---------------------------------------------------------------------------
// opaque 分流
// ---------------------------------------------------------------------------

describe('classifySiteDataPullRecords（未适配站点 → opaque）', () => {
  const adapted = new Set<string>(BUILT_IN_ADAPTED_SITE_IDS);
  const anchor = { kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false, payload: { workKey: MOVIE_WORK } };
  const fixAnchor = { kind: 'site-anchor', key: FIX_MOVIE, revision: 1, deleted: false, payload: { workKey: ['work', 1, [...FIX_MOVIE]] } };
  const legacyDecision = { kind: 'binding-decision', key: ['decision', 1, 'legacy', [...LEGACY_VIDEO]], revision: 1, deleted: false, payload: { mode: 'blocked' } };

  it('已适配 + legacy 走五规则区（带 keyHex），未适配落 opaque（完整信封 + 本页 cursor）', () => {
    const out = classifySiteDataPullRecords([anchor, fixAnchor, legacyDecision], adapted, 'cursor-x');
    expect(out.adapted).toHaveLength(2);
    expect(out.adapted[0].keyHex).toBe(siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).keyHex);
    expect(out.opaque).toHaveLength(1);
    expect(out.opaque[0].siteId).toBe('fixture');
    expect(out.opaque[0].record).toEqual(fixAnchor);
    expect(out.opaque[0].cursor).toBe('cursor-x');
  });
  it('墓碑记录同样路由 opaque（依赖/墓碑不可丢，4a §6.1）', () => {
    const out = classifySiteDataPullRecords([{ kind: 'site-anchor', key: FIX_MOVIE, revision: 2, deleted: true, payload: null }], adapted, 'c');
    expect(out.opaque).toHaveLength(1);
    expect(out.opaque[0].record).toMatchObject({ deleted: true, revision: 2 });
    expect(out.adapted).toHaveLength(0);
  });
  it('空记录集 → 两区皆空', () => {
    const out = classifySiteDataPullRecords([], adapted, 'c');
    expect(out.adapted).toHaveLength(0);
    expect(out.opaque).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// bootstrap / changes 应答形状
// ---------------------------------------------------------------------------

describe('parseSiteDataBootstrapInit', () => {
  it('合法应答（epoch 先核、watermark=H、pageToken 字符串）', () => {
    const out = parseSiteDataBootstrapInit(jsonResponse({ bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' }), 'epoch-1');
    expect(out).toEqual({ bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, pageToken: 't1' });
  });
  it('空数据集合法：pageToken=null（D11）', () => {
    const out = parseSiteDataBootstrapInit(jsonResponse({ bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: null, pageSize: 100 }), 'epoch-1');
    expect(out.pageToken).toBeNull();
  });
  it('epoch 不匹配 → epoch-mismatch（零写由调用方保证：会话不落盘）', () => {
    expect(() => parseSiteDataBootstrapInit(jsonResponse({ bootstrapId: 'b1', datasetEpoch: 'epoch-2', watermark: H, pageToken: 't1' }), 'epoch-1')).toThrow('epoch-mismatch');
  });
  it('缺 watermark / pageToken 非字符串 → bootstrap-shape', () => {
    expect(() => parseSiteDataBootstrapInit(jsonResponse({ bootstrapId: 'b1', datasetEpoch: 'epoch-1', pageToken: 't1' }), 'epoch-1')).toThrow('bootstrap-shape');
    expect(() => parseSiteDataBootstrapInit(jsonResponse({ bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 1 }), 'epoch-1')).toThrow('bootstrap-shape');
  });
  it('410 过期 → bootstrap-expired（受控重启入口）', () => {
    expect(() => parseSiteDataBootstrapInit(jsonResponse({ message: 'site-data-bootstrap-expired' }, 410), 'epoch-1')).toThrow('bootstrap-expired');
  });
});

describe('parseSiteDataBootstrapPage', () => {
  const session = { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H };
  const pageBody = (nextPageToken: string | null, changesCursor?: unknown, records: unknown[] = []) => {
    const body: Record<string, unknown> = { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records, nextPageToken };
    if (changesCursor !== undefined) body['changesCursor'] = changesCursor;
    return body;
  };

  it('中间页：nextPageToken 字符串，changesCursor 可缺省', () => {
    const page = parseSiteDataBootstrapPage(jsonResponse(pageBody('t2')), session);
    expect(page.nextPageToken).toBe('t2');
    expect(page.changesCursor).toBeNull();
    expect(page.records).toHaveLength(0);
  });
  it('末页：changesCursor 必填且 = H（4a §1.6）', () => {
    const page = parseSiteDataBootstrapPage(jsonResponse(pageBody(null, H, [
      { kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false, payload: { workKey: MOVIE_WORK } },
    ])), session);
    expect(page.nextPageToken).toBeNull();
    expect(page.changesCursor).toBe(H);
    expect(page.records).toHaveLength(1);
  });
  it('末页合法空页可完成（D11）但 changesCursor 仍必须 = H', () => {
    expect(() => parseSiteDataBootstrapPage(jsonResponse(pageBody(null)), session)).toThrow('bootstrap-shape');
    const page = parseSiteDataBootstrapPage(jsonResponse(pageBody(null, H)), session);
    expect(page.records).toHaveLength(0);
    expect(page.changesCursor).toBe(H);
  });
  it('末页 changesCursor ≠ H → bootstrap-shape', () => {
    expect(() => parseSiteDataBootstrapPage(jsonResponse(pageBody(null, 'H-99')), session)).toThrow('bootstrap-shape');
  });
  it('bootstrapId/epoch/watermark 与会话不符 → 拒绝', () => {
    expect(() => parseSiteDataBootstrapPage(jsonResponse({ ...pageBody('t2'), bootstrapId: 'b2' }), session)).toThrow('bootstrap-shape');
    expect(() => parseSiteDataBootstrapPage(jsonResponse({ ...pageBody('t2'), epoch: 'epoch-2' }), session)).toThrow('epoch-mismatch');
    expect(() => parseSiteDataBootstrapPage(jsonResponse({ ...pageBody('t2'), watermark: 'H-0' }), session)).toThrow('bootstrap-shape');
  });
  it('记录数超 100 条 → bootstrap-shape（页限额 4a §1.6）', () => {
    const recs = Array.from({ length: 101 }, () => ({ kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false, payload: { workKey: MOVIE_WORK } }));
    expect(() => parseSiteDataBootstrapPage(jsonResponse(pageBody('t2', undefined, recs)), session)).toThrow('bootstrap-shape');
  });
  it('记录结构违规 → record-schema（整页拒绝）', () => {
    expect(() => parseSiteDataBootstrapPage(jsonResponse(pageBody('t2', undefined, [{ kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false }])), session)).toThrow('record-schema');
  });
});

describe('parseSiteDataChangesPage', () => {
  const rec = { kind: 'site-anchor', key: BUS_MOVIE, revision: 2, deleted: false, payload: { workKey: MOVIE_WORK } };
  it('合法页：cursor 回显、epoch 匹配、按 changeSeq 事务组织', () => {
    const out = parseSiteDataChangesPage(jsonResponse({ cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [rec] }] }), 'c1', 'epoch-1');
    expect(out).toMatchObject({ cursor: 'c1', nextCursor: 'c2', changeSeqs: [5] });
    expect(out.records).toHaveLength(1);
  });
  it('空 changes 页 = 追平（D11 空数据合法完成），cursor 仍可推进', () => {
    const out = parseSiteDataChangesPage(jsonResponse({ cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [] }), 'c1', 'epoch-1');
    expect(out.changeSeqs).toHaveLength(0);
    expect(out.nextCursor).toBe('c2');
  });
  it('cursor 回显不符 / epoch 不匹配 → 拒绝（零推进）', () => {
    expect(() => parseSiteDataChangesPage(jsonResponse({ cursor: 'c0', nextCursor: 'c2', epoch: 'epoch-1', changes: [] }), 'c1', 'epoch-1')).toThrow('changes-cursor-mismatch');
    expect(() => parseSiteDataChangesPage(jsonResponse({ cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-2', changes: [] }), 'c1', 'epoch-1')).toThrow('epoch-mismatch');
  });
  it('有事务但 cursor 不前进 → 停滞防御（禁止无限重放）', () => {
    expect(() => parseSiteDataChangesPage(jsonResponse({ cursor: 'c1', nextCursor: 'c1', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [rec] }] }), 'c1', 'epoch-1')).toThrow('changes-cursor-stalled');
  });
  it('409 cursor-reset-required → 受控修复入口（先核 epoch）', () => {
    expect(() => parseSiteDataChangesPage(jsonResponse({ message: 'site-data-cursor-reset-required' }, 409), 'c1', 'epoch-1')).toThrow('cursor-reset-required');
  });
});

// ---------------------------------------------------------------------------
// DB 层：页原子提交 / bootstrap 会话
// ---------------------------------------------------------------------------

describe('commitSiteDataPullPage（单事务原子）', () => {
  beforeEach(async () => {
    await dbApi.closeSiteDataDatabase();
    h.clearAll();
  });

  it('records + opaque + transport cursor 同事务落盘', async () => {
    const rec = siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE);
    const record: SiteDataRecord = {
      schemaVersion: 1, kind: 'site-anchor', key: rec.logical, revision: 1, deleted: false, payload: { workKey: MOVIE_WORK } as JcsValue, updatedAt: NOW,
    };
    await dbApi.commitSiteDataPullPage(endpoint, {
      dispositions: [{ status: 'save', record }],
      opaque: [{ siteId: 'fixture', record: { kind: 'site-anchor', key: FIX_MOVIE, revision: 1, deleted: false, payload: { workKey: ['work', 1, [...FIX_MOVIE]] } }, cursor: 't1' }],
      cursor: H,
      now: NOW,
    });
    const stored = await dbApi.getSiteDataRecord(endpoint, rec.logical);
    expect(stored?.revision).toBe(1);
    const opaque = await dbApi.listSiteDataOpaque(endpoint);
    expect(opaque).toHaveLength(1);
    expect(opaque[0].record.siteId).toBe('fixture');
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe(H);
  });

  it('缺省不推进游标（页提交失败/不完整时 cursor 保持原值）', async () => {
    await dbApi.commitSiteDataPullPage(endpoint, { dispositions: [], now: NOW });
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
  });

  it('bootstrap 会话落盘/读取/清除', async () => {
    await dbApi.commitSiteDataBootstrapSession(endpoint, { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, committedAt: NOW });
    expect(await dbApi.readSiteDataBootstrapSession(endpoint)).toMatchObject({ bootstrapId: 'b1', watermark: H });
    const opaque = await dbApi.listSiteDataOpaque(endpoint);
    expect(opaque).toHaveLength(0); // 会话只写 cursors，不触碰数据区
    await dbApi.clearSiteDataBootstrapSession(endpoint);
    expect(await dbApi.readSiteDataBootstrapSession(endpoint)).toBeUndefined();
  });

  it('bootstrap 完成标记（epoch + H）', async () => {
    await dbApi.commitSiteDataPullPage(endpoint, { dispositions: [], cursor: H, bootstrapCompletion: { epoch: 'epoch-1', watermark: H }, now: NOW });
    expect(await dbApi.readSiteDataBootstrapCompletion(endpoint)).toMatchObject({ epoch: 'epoch-1', watermark: H });
  });
});

// ---------------------------------------------------------------------------
// Puller 端到端（内存 FakeTransport，无真实网络）
// ---------------------------------------------------------------------------

function makePuller(opts: {
  bootstrapInit?: unknown;
  bootstrapPages?: { status?: number; body: unknown }[];
  changesPages?: { status?: number; body: unknown }[];
  capabilities?: unknown;
  adaptedSiteIds?: readonly string[];
  opaqueMaxBytes?: number;
  maxRestarts?: number;
}): { puller: SiteDataBootstrapPuller; calls: string[] } {
  const calls: string[] = [];
  const bootstrapQueue = [...(opts.bootstrapPages ?? [])];
  let changesCall = 0;
  const transport = {
    postBootstrap: async () => {
      calls.push('postBootstrap');
      return jsonResponse(opts.bootstrapInit ?? { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' });
    },
    // FIFO 出队：同页重试 / 受控重启后重新 GET 会消费下一页（脚本化序列）。
    getBootstrapPage: async (id: string, token: string) => {
      calls.push(`getBootstrapPage:${id}:${token}`);
      const page = bootstrapQueue.shift() ?? { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [], nextPageToken: null, changesCursor: H } };
      return { status: page.status ?? 200, bodyBytes: textBytes(JSON.stringify(page.body)) };
    },
    getChanges: async (cursor?: string) => {
      calls.push(`getChanges:${cursor ?? 'start'}`);
      const page = (opts.changesPages ?? [])[changesCall] ?? { body: { cursor: cursor ?? 'c0', nextCursor: 'c-empty', epoch: 'epoch-1', changes: [] } };
      changesCall += 1;
      return { status: page.status ?? 200, bodyBytes: textBytes(JSON.stringify(page.body)) };
    },
    getCapabilities: opts.capabilities !== undefined
      ? async () => {
          calls.push('getCapabilities');
          return jsonResponse(opts.capabilities);
        }
      : undefined,
  };
  const puller = new SiteDataBootstrapPuller({
    endpoint,
    transport,
    adaptedSiteIds: opts.adaptedSiteIds,
    opaqueMaxBytes: opts.opaqueMaxBytes,
    maxRestarts: opts.maxRestarts,
    now: () => NOW,
  });
  return { puller, calls };
}

const anchorRec = (key = BUS_MOVIE, revision = 1) => ({ kind: 'site-anchor', key, revision, deleted: false, payload: { workKey: ['work', 1, [...key]] } });
const fixAnchorRec = (revision = 1) => ({ kind: 'site-anchor', key: FIX_MOVIE, revision, deleted: false, payload: { workKey: ['work', 1, [...FIX_MOVIE]] } });

describe('SiteDataBootstrapPuller 受控 bootstrap', () => {
  beforeEach(async () => {
    await dbApi.closeSiteDataDatabase();
    h.clearAll();
  });

  it('多页 bootstrap：五规则落盘 + opaque 同事务 + 末页 cursor=H + 完成标记', async () => {
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [anchorRec(), fixAnchorRec()], nextPageToken: 't2' } },
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [anchorRec(BUS_MOVIE, 2)], nextPageToken: null, changesCursor: H } },
      ],
    });
    const out = await puller.runBootstrap();
    expect(out.pages).toBe(2);
    expect(out.changesCursor).toBe(H);
    // 末页 rev2 覆盖首页 rev1 → 最终 rev2（五规则规则 2）。
    const stored = await dbApi.getSiteDataRecord(endpoint, siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical);
    expect(stored?.revision).toBe(2);
    // 未适配站点 fixture 完整信封在 opaque 区，且无站点 consumer 完成标记（不消费，4a §6.1）。
    const opaque = await dbApi.listSiteDataOpaque(endpoint);
    expect(opaque).toHaveLength(1);
    expect(opaque[0].record.siteId).toBe('fixture');
    const cursors = await h.openDB('javdb_sitedata_v1').then(db => db.transaction('cursors', 'readonly') as { store: { getAll(): Promise<{ name: string; value: string }[]> } });
    const names = (await cursors.store.getAll()).map(row => row.name);
    expect(names).toContain('transport');
    expect(names).toContain('bootstrap-completed');
    expect(names).not.toContain('consumer:fixture');
    expect(await dbApi.readSiteDataBootstrapCompletion(endpoint)).toMatchObject({ epoch: 'epoch-1', watermark: H });
  });

  it('空数据集：POST pageToken=null → 零页直接完成（D11），cursor=H + 完成标记', async () => {
    const { puller, calls } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: null },
    });
    const out = await puller.runBootstrap();
    expect(out.pages).toBe(0);
    expect(out.changesCursor).toBe(H);
    expect(calls).toEqual(['postBootstrap']);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe(H);
    expect(await dbApi.readSiteDataBootstrapCompletion(endpoint)).toMatchObject({ watermark: H });
  });

  it('410 过期 → 清会话受控重启（丢本轮临时页不清旧库），第二次成功', async () => {
    const { puller, calls } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { status: 410, body: { message: 'site-data-bootstrap-expired' } },
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [], nextPageToken: null, changesCursor: H } },
      ],
    });
    // 第一次 POST 正常、页 1 过期 → 清会话受控重启；第二次 POST 的页 1 = 末页。
    const out = await puller.runBootstrap();
    expect(out.changesCursor).toBe(H);
    expect(calls.filter(c => c === 'postBootstrap')).toHaveLength(2);
  });

  it('镜像修复：本地更高 revision 保留（不回滚），同 rev 同正文幂等，低 rev 跳过', async () => {
    await dbApi.ensureSiteDataPartition(endpoint);
    const logical = siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical;
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 3, { workKey: MOVIE_WORK }));
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [anchorRec(BUS_MOVIE, 2), { kind: 'site-anchor', key: ['site', 1, 'missav', 'movie', 'M-9'], revision: 1, deleted: false, payload: { workKey: ['work', 1, ['site', 1, 'missav', 'movie', 'M-9']] } }], nextPageToken: null, changesCursor: H } },
      ],
    });
    const out = await puller.runBootstrap();
    expect(out.skippedLower).toBe(1); // 本地 rev3 > 页内 rev2：不回滚（4a §3.2 镜像修复）
    expect(out.savedCount).toBe(1); // missav 新站记录正常保存
    expect((await dbApi.getSiteDataRecord(endpoint, logical))?.revision).toBe(3);
    expect(out.changesCursor).toBe(H);
  });

  it('同 rev 异正文 → 完整性错误整页拒绝：零写入、cursor 不动', async () => {
    await dbApi.ensureSiteDataPartition(endpoint);
    const logical = siteDataKeyForReceivedRecord('site-anchor', BUS_MOVIE).logical;
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 1, { workKey: MOVIE_WORK }));
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        // 同 rev1 但正文不同（workKey 变化）→ 规则 5 完整性错误
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [{ kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false, payload: { workKey: ['work', 1, ['site', 1, 'missav', 'movie', 'M-9']] } }], nextPageToken: null, changesCursor: H } },
      ],
    });
    await expect(puller.runBootstrap()).rejects.toThrow('site-data-record-integrity');
    expect((await dbApi.getSiteDataRecord(endpoint, logical))?.payload).toEqual({ workKey: MOVIE_WORK }); // 零半写
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined(); // 游标不动
  });

  it('opaque 预算不足 → 停止推进并明确容量（不淘汰、零写、游标不动）', async () => {
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [fixAnchorRec()], nextPageToken: null, changesCursor: H } },
      ],
      opaqueMaxBytes: 10,
    });
    await expect(puller.runBootstrap()).rejects.toThrow('opaque-capacity');
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
    expect(await dbApi.listSiteDataOpaque(endpoint)).toHaveLength(0);
  });

  it('epoch 不匹配 → 零写（会话不落盘、游标不动）', async () => {
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-2', watermark: H, pageToken: 't1' },
    });
    await expect(puller.runBootstrap()).rejects.toThrow('epoch-mismatch');
    expect(await dbApi.readSiteDataBootstrapSession(endpoint)).toBeUndefined();
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
  });
});

describe('SiteDataBootstrapPuller changes 增量', () => {
  beforeEach(async () => {
    await dbApi.closeSiteDataDatabase();
    h.clearAll();
    await dbApi.commitSiteDataPullPage(endpoint, { dispositions: [], cursor: 'c1', now: NOW });
  });

  it('拉一页：五规则落盘 + cursor 推进到 nextCursor', async () => {
    const { puller } = makePuller({
      changesPages: [
        { body: { cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [anchorRec(BUS_MOVIE, 1)] }] } },
      ],
    });
    const out = await puller.pullChangesPage();
    expect(out.nextCursor).toBe('c2');
    expect(out.changeSeqs).toEqual([5]);
    expect(out.savedCount).toBe(1);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c2');
  });

  it('低 revision 记录跳过（规则 4）但整页仍原子提交、cursor 照常推进', async () => {
    await dbApi.ensureSiteDataPartition(endpoint);
    await dbApi.putSiteDataRecord(endpoint, localRecord('site-anchor', BUS_MOVIE, 3, { workKey: MOVIE_WORK }));
    const { puller } = makePuller({
      changesPages: [
        { body: { cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [anchorRec(BUS_MOVIE, 1)] }] } },
      ],
    });
    const out = await puller.pullChangesPage();
    expect(out.skippedLower).toBe(1);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c2');
  });

  it('未适配站点记录同页 opaque + cursor 同事务推进', async () => {
    const { puller } = makePuller({
      changesPages: [
        { body: { cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [fixAnchorRec()] }] } },
      ],
    });
    const out = await puller.pullChangesPage();
    expect(out.opaqueCount).toBe(1);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c2');
    const opaque = await dbApi.listSiteDataOpaque(endpoint);
    expect(opaque[0].record.cursor).toBe('c2'); // 本页 cursor 随 opaque 持久化（4a §6.1）
  });

  it('多页追平：空 changes 页 = 合法追平（D11），停止拉取', async () => {
    const { puller } = makePuller({
      changesPages: [
        { body: { cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [anchorRec(BUS_MOVIE, 1)] }] } },
        { body: { cursor: 'c2', nextCursor: 'c3', epoch: 'epoch-1', changes: [] } },
      ],
    });
    const out = await puller.pullChanges();
    expect(out.stopped).toBe('empty');
    expect(out.pages).toBe(2);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c3');
  });

  it('无 transport cursor（未 bootstrap）→ bootstrap-required（先受控 bootstrap，母本§9.2）', async () => {
    const db = await h.openDB('javdb_sitedata_v1');
    const partitionId = await dbApi.ensureSiteDataPartition(endpoint);
    const tx = db.transaction('cursors', 'readwrite') as { store: { delete(k: unknown): Promise<void> } };
    // 假 store 对传入 key 做 JSON.stringify 编码，须传原始数组键。
    await tx.store.delete([partitionId, 'transport']);
    const { puller } = makePuller({});
    await expect(puller.pullChangesPage()).rejects.toThrow('bootstrap-required');
  });

  it('坏页（记录 schema 违规）→ 零写、cursor 不动、从原 cursor 重拉', async () => {
    const { puller } = makePuller({
      changesPages: [
        { body: { cursor: 'c1', nextCursor: 'c2', epoch: 'epoch-1', changes: [{ changeSeq: 5, records: [{ kind: 'site-anchor', key: BUS_MOVIE, revision: 1, deleted: false }] }] } },
      ],
    });
    await expect(puller.pullChangesPage()).rejects.toThrow('record-schema');
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c1'); // 游标不动
  });
});

describe('SiteDataBootstrapPuller cursor-reset 受控修复（4a §3.2）', () => {
  beforeEach(async () => {
    await dbApi.closeSiteDataDatabase();
    h.clearAll();
    await dbApi.commitSiteDataPullPage(endpoint, { dispositions: [], cursor: 'c-stale', now: NOW });
  });

  it('同 epoch：保留有效 pending（outbox 原样）+ 受控 bootstrap 修复游标/镜像', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'a'.repeat(64), kind: 'normal', requestJson: '{}', sizeBytes: 2 });
    const { puller } = makePuller({
      capabilities: { schemaVersion: 1, datasetEpoch: 'epoch-1' },
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [], nextPageToken: null, changesCursor: H } },
      ],
    });
    const out = await puller.repairCursorViaBootstrap();
    expect(out.epochChanged).toBe(false);
    expect(out.bootstrap.changesCursor).toBe(H);
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe(H);
    const pending = await dbApi.listSiteDataActions(endpoint);
    expect(pending).toHaveLength(1); // pending 保留（不清空、不贴新 epoch）
    expect(pending[0].actionId).toBe('a'.repeat(64));
  });

  it('epoch 已变化：新分区下隔离旧 pending + 受控 bootstrap（旧分区原样保留）', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'a'.repeat(64), kind: 'normal', requestJson: '{}', sizeBytes: 2 });
    const { puller } = makePuller({
      capabilities: { schemaVersion: 1, datasetEpoch: 'epoch-2' },
      bootstrapInit: { bootstrapId: 'b2', datasetEpoch: 'epoch-2', watermark: 'H-200', pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b2', epoch: 'epoch-2', watermark: 'H-200', records: [], nextPageToken: null, changesCursor: 'H-200' } },
      ],
    });
    const out = await puller.repairCursorViaBootstrap();
    expect(out.epochChanged).toBe(true);
    expect(out.isolatedActions).toBe(1);
    expect(out.bootstrap.changesCursor).toBe('H-200');
    // 旧分区 pending 标 isolated（不清空）；新分区 cursor = H-200。
    const newEndpoint: SiteDataCloudEndpoint = { ...endpoint, datasetEpoch: 'epoch-2' };
    const oldPending = await dbApi.listSiteDataActions(endpoint, { includeIsolated: true });
    expect(oldPending).toHaveLength(1);
    expect(oldPending[0].status).toBe('isolated');
    expect(await dbApi.getSiteDataCursor(newEndpoint, 'transport')).toBe('H-200');
    // 旧分区 cursor 原样保留（4a §2.4 不自动取旧分区值/不覆盖）。
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBe('c-stale');
  });

  it('capabilities 不可得 → 保守按同 epoch 处理（零隔离）', async () => {
    const { puller } = makePuller({
      bootstrapInit: { bootstrapId: 'b1', datasetEpoch: 'epoch-1', watermark: H, pageToken: 't1' },
      bootstrapPages: [
        { body: { bootstrapId: 'b1', epoch: 'epoch-1', watermark: H, records: [], nextPageToken: null, changesCursor: H } },
      ],
    });
    const out = await puller.repairCursorViaBootstrap();
    expect(out.epochChanged).toBe(false);
    expect(out.isolatedActions).toBe(0);
  });
});
