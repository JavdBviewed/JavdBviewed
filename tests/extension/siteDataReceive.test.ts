/**
 * @file siteDataReceive.test.ts
 * @description 3.0 新域接收层五规则（母本§7.2.1，4a §1.2/§6）：
 * 纯函数判定（五规则/键形式路由/participation 模式/首次 ACK 围栏）+ DB 层原子提交
 * （记录更新+回执+outbox 移除 单事务、失败零半写、游标不推进）+ 发送器 onAcked 钩子端到端
 * （钩子失败保留待发零半写）。假 IDB：vi.mock('idb') 内存 Map 实现（与 siteDataMutation.test.ts 同模式）。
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
          const indexes = new Map<string, string>(); // 索引名 → 路径（upgrade 声明捕获）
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

import { makeSiteDataLogicalKey, makeSiteDataObservationKey, siteDataEndpointKey } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import type { SiteDataCloudEndpoint, SiteDataRecord } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import {
  decideSiteDataAckReceive,
  decideSiteDataRecord,
  decideSiteDataReceive,
  isSiteDataControlRequest,
  participationUpdateFromWire,
  siteDataCanonicalBody,
  siteDataKeyForReceivedRecord,
  siteDataSlotMapKey,
} from '../../apps/extension/src/features/siteData/siteDataReceive';
import type { SiteDataSendOutcome, SiteDataTransport, SiteDataTransportResponse } from '../../apps/extension/src/features/siteData/siteDataMutation';
import { SiteDataMutationSender } from '../../apps/extension/src/features/siteData/siteDataMutation';
import type { SiteDataValidatedResponse } from '../../apps/extension/src/features/siteData/siteDataOperations';
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};

const MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'];
const SLOT = ['field', 1, [...MOVIE], 'favorite', 'zh-Hans'] as JcsValue[];
// streamId 按 p7a 跨语言向量取 32-hex（接收层不校验长度，只要求字符串）。
const STREAM = 'ab'.repeat(16);
const OBS_ID = 'c'.repeat(64);
const NOW = 1_700_000_000_000;

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function jsonResponse(obj: unknown, status = 200): SiteDataTransportResponse {
  return { status, bodyBytes: textBytes(JSON.stringify(obj)) };
}
function successBody(actionId: string, status: 'accepted' | 'noop' = 'accepted', records: unknown[] = []): unknown {
  return { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status, changeSeq: 7, records };
}

const ANCHOR_KEY = ['site', 1, 'javbus', 'movie', 'M-1'];
const ANCHOR_KEY_HEX = siteDataKeyForReceivedRecord('site-anchor', ANCHOR_KEY).keyHex;
const HEAD_KEY = ['source-head', 1, STREAM, [...SLOT]];
const PARTICIPATION_KEY = ['source-participation', 1, STREAM, [...SLOT]];
const CANDIDATE_KEY = ['candidate', 1, [...SLOT], 'complete', 'd'.repeat(64)];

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

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
});

// ---------------------------------------------------------------------------
// 键形式路由（4a §1.1/§1.2；schema 先拒，不做 strip-then-compare 掩盖）
// ---------------------------------------------------------------------------

describe('siteDataKeyForReceivedRecord（kind↔键族）', () => {
  it('source-observation：observationId 字符串键（o: 前缀 keyHex）', () => {
    const { logical, keyHex } = siteDataKeyForReceivedRecord('source-observation', OBS_ID);
    expect(logical.label).toBe('observation-id');
    expect(logical.members).toEqual([OBS_ID]);
    expect(keyHex).toBe(`o:${[...OBS_ID].map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')}`);
  });
  it('source-observation：数组键/短 hex → record-schema', () => {
    expect(() => siteDataKeyForReceivedRecord('source-observation', [OBS_ID])).toThrow('record-schema');
    expect(() => siteDataKeyForReceivedRecord('source-observation', 'zz')).toThrow('record-schema');
  });
  it('source-head：["source-head",1,streamId,sourceSlot] 两成员', () => {
    const { logical } = siteDataKeyForReceivedRecord('source-head', HEAD_KEY);
    expect(logical.label).toBe('source-head');
    expect(logical.members).toEqual([STREAM, [...SLOT]]);
  });
  it('source-head：成员数不符 → record-schema', () => {
    expect(() => siteDataKeyForReceivedRecord('source-head', ['source-head', 1, STREAM])).toThrow('record-schema');
    expect(() => siteDataKeyForReceivedRecord('source-head', ['site', 1, 'javbus', 'movie', 'M-1'])).toThrow('record-schema');
  });
  it('site-anchor：["site",1,...SiteRef] 三成员', () => {
    const { logical } = siteDataKeyForReceivedRecord('site-anchor', ANCHOR_KEY);
    expect(logical.label).toBe('site');
    expect(logical.members).toEqual(['javbus', 'movie', 'M-1']);
  });
  it('candidate：coverage 字面闭集', () => {
    expect(siteDataKeyForReceivedRecord('source-candidate', CANDIDATE_KEY).logical.members).toEqual([[...SLOT], 'complete', 'd'.repeat(64)]);
    expect(() => siteDataKeyForReceivedRecord('source-candidate', ['candidate', 1, [...SLOT], 'weird', 'd'.repeat(64)])).toThrow('record-schema');
  });
  it('未知 kind / 字符串键用于非观察记录 → record-schema', () => {
    expect(() => siteDataKeyForReceivedRecord('source-unknown', ANCHOR_KEY)).toThrow('record-schema');
    expect(() => siteDataKeyForReceivedRecord('site-anchor', 'not-an-array')).toThrow('record-schema');
  });
  it('source-observation 的 keyHex 与逻辑键数组 keyHex 不冲突（o: 前缀）', () => {
    const obs = siteDataKeyForReceivedRecord('source-observation', OBS_ID);
    const site = siteDataKeyForReceivedRecord('site-anchor', ANCHOR_KEY);
    expect(obs.keyHex.startsWith('o:')).toBe(true);
    expect(site.keyHex.startsWith('5b')).toBe(true);
    expect(obs.keyHex).not.toBe(site.keyHex);
  });
});

// ---------------------------------------------------------------------------
// 规范正文
// ---------------------------------------------------------------------------

describe('siteDataCanonicalBody', () => {
  const base = { kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false };
  it('对象成员序差异编码后消失（JCS）', () => {
    expect(siteDataCanonicalBody({ ...base, payload: { b: 2, a: 1 } }))
      .toBe(siteDataCanonicalBody({ ...base, payload: { a: 1, b: 2 } }));
  });
  it('真实字段值差异保留', () => {
    expect(siteDataCanonicalBody({ ...base, payload: { v: 1 } }))
      .not.toBe(siteDataCanonicalBody({ ...base, payload: { v: 2 } }));
  });
  it('墓碑归一：wire payload 与本地保留 payload 都按 null 比较', () => {
    const wireTomb = { ...base, revision: 2, deleted: true, payload: null };
    const localTomb = { ...base, revision: 2, deleted: true, payload: { v: 1 } };
    expect(siteDataCanonicalBody(wireTomb)).toBe(siteDataCanonicalBody(localTomb));
  });
});

// ---------------------------------------------------------------------------
// 五规则（逐记录纯函数）
// ---------------------------------------------------------------------------

describe('decideSiteDataRecord 五规则', () => {
  const wire = (revision: number, payload: unknown, deleted = false) => ({
    kind: 'site-anchor', key: ANCHOR_KEY, revision, deleted, payload,
  });

  it('规则 1：本地无 → save（完整服务端记录，本地时间戳）', () => {
    const d = decideSiteDataRecord(wire(1, { siteId: 'javbus' }), undefined, NOW);
    expect(d.status).toBe('save');
    if (d.status === 'save') {
      expect(d.record).toMatchObject({ kind: 'site-anchor', revision: 1, deleted: false, payload: { siteId: 'javbus' }, updatedAt: NOW });
      expect(d.record.key.keyHex).toBe(ANCHOR_KEY_HEX);
    }
  });
  it('规则 1：本地已有墓碑（版本围栏是确认记录，不可当无）', () => {
    const tomb = localRecord('site-anchor', ANCHOR_KEY, 1, { siteId: 'javbus' }, true);
    // 同 revision 且双方墓碑归一 → 幂等
    expect(decideSiteDataRecord(wire(1, null, true), tomb, NOW).status).toBe('idempotent');
    // 同 revision 但删除状态/正文不同 → 完整性错误（墓碑不是「本地无」，不走 save）
    expect(() => decideSiteDataRecord(wire(1, { siteId: 'javbus' }), tomb, NOW)).toThrow('site-data-record-integrity');
  });
  it('规则 2：更高 revision → save 服务端记录（不合并本地未确认意图）', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 1, { v: 1 });
    const d = decideSiteDataRecord(wire(2, { v: 2 }), local, NOW);
    expect(d).toEqual({ status: 'save', record: expect.objectContaining({ revision: 2, payload: { v: 2 } }) });
  });
  it('规则 3：同 revision + 规范正文一致 → 幂等（成员序不变性）', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 1, { b: 2, a: 1 });
    expect(decideSiteDataRecord(wire(1, { a: 1, b: 2 }), local, NOW).status).toBe('idempotent');
  });
  it('规则 3：同 revision 墓碑双方归一 → 幂等', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 2, { v: 1 }, true);
    expect(decideSiteDataRecord(wire(2, null, true), local, NOW).status).toBe('idempotent');
  });
  it('规则 4：收到更低 revision → skipped-lower（非错误、不比对正文）', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 3, { v: 3 });
    const d = decideSiteDataRecord(wire(1, { v: 'different' }), local, NOW);
    expect(d.status).toBe('skipped-lower');
  });
  it('规则 5：同 revision 不同规范正文 → site-data-record-integrity（整批拒绝）', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 1, { v: 1 });
    expect(() => decideSiteDataRecord(wire(1, { v: 2 }), local, NOW))
      .toThrowError(expect.objectContaining({ name: 'SiteDataReceiveError' }));
    expect(() => decideSiteDataRecord(wire(1, { v: 2 }), local, NOW)).toThrow('site-data-record-integrity');
  });
  it('同键换 kind → 完整性错误（无 LWW）', () => {
    const alien: SiteDataRecord = { ...localRecord('site-anchor', ANCHOR_KEY, 1, { v: 1 }), kind: 'subscription' };
    expect(() => decideSiteDataRecord(wire(1, { v: 1 }), alien, NOW)).toThrow('site-data-record-integrity');
  });
  it('source-observation 字符串键五规则', () => {
    const obsWire = (revision: number, payload: unknown) => ({ kind: 'source-observation', key: OBS_ID, revision, deleted: false, payload });
    expect(decideSiteDataRecord(obsWire(1, { fp: 'x' }), undefined, NOW).status).toBe('save');
    const local = localRecord('source-observation', OBS_ID, 1, { fp: 'x' });
    expect(decideSiteDataRecord(obsWire(1, { fp: 'x' }), local, NOW).status).toBe('idempotent');
    expect(() => decideSiteDataRecord(obsWire(1, { fp: 'y' }), local, NOW)).toThrow('site-data-record-integrity');
  });
});

// ---------------------------------------------------------------------------
// participation 模式解析
// ---------------------------------------------------------------------------

describe('participationUpdateFromWire', () => {
  it('active/retired 闭集解析', () => {
    for (const mode of ['active', 'retired']) {
      const u = participationUpdateFromWire({ kind: 'source-participation', key: PARTICIPATION_KEY, revision: 3, deleted: false, payload: { mode } });
      expect(u).toEqual({ streamId: STREAM, sourceSlot: [...SLOT], mode, revision: 3 });
    }
  });
  it('非 participation kind → null', () => {
    expect(participationUpdateFromWire({ kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { mode: 'active' } })).toBeNull();
  });
  it('墓碑 participation → record-schema（v1 退役是 mode 变化不是删除）', () => {
    expect(() => participationUpdateFromWire({ kind: 'source-participation', key: PARTICIPATION_KEY, revision: 1, deleted: true, payload: null }))
      .toThrow('record-schema');
  });
  it('键成员数不符 / 槽非 field → record-schema', () => {
    expect(() => participationUpdateFromWire({ kind: 'source-participation', key: ['source-participation', 1, STREAM], revision: 1, deleted: false, payload: { mode: 'active' } }))
      .toThrow('record-schema');
    expect(() => participationUpdateFromWire({ kind: 'source-participation', key: ['source-participation', 1, STREAM, ['work', 1, 'x']], revision: 1, deleted: false, payload: { mode: 'active' } }))
      .toThrow('record-schema');
  });
  it('payload.mode 越出闭集 → record-schema', () => {
    expect(() => participationUpdateFromWire({ kind: 'source-participation', key: PARTICIPATION_KEY, revision: 1, deleted: false, payload: { mode: 'paused' } }))
      .toThrow('record-schema');
  });
});

// ---------------------------------------------------------------------------
// 批量判定 + 首次 ACK 围栏
// ---------------------------------------------------------------------------

describe('decideSiteDataReceive（批量）', () => {
  const participationWire = (revision: number, mode: 'active' | 'retired') => ({
    kind: 'source-participation', key: PARTICIPATION_KEY, revision, deleted: false, payload: { mode },
  });

  it('混合批次：save + 幂等 + 低 revision 跳过 逐条处置', () => {
    const local = localRecord('site-anchor', ANCHOR_KEY, 2, { v: 2 });
    const result = decideSiteDataReceive({
      records: [
        { kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { v: 1 } }, // 低于本地 → 跳过
        { kind: 'site-anchor', key: ANCHOR_KEY, revision: 2, deleted: false, payload: { v: 2 } }, // 同 → 幂等
      ],
      locals: new Map([[ANCHOR_KEY_HEX, local]]),
      now: NOW,
    });
    expect(result.dispositions.map(d => d.status)).toEqual(['skipped-lower', 'idempotent']);
    expect(result.savedCount).toBe(0);
    expect(result.idempotentCount).toBe(1);
    expect(result.skippedLower).toEqual([ANCHOR_KEY_HEX]);
  });
  it('participation 记录：save/幂等 → 产出模式更新；skipped-lower 不更新', () => {
    const local = localRecord('source-participation', PARTICIPATION_KEY, 3, { mode: 'active' });
    const result = decideSiteDataReceive({
      records: [
        participationWire(4, 'retired'), // 更高 → save + 更新
        participationWire(3, 'active'),  // 同 revision 同正文 → 幂等 + 更新
        participationWire(2, 'active'),  // 更低 → 跳过，不更新
      ],
      locals: new Map([[siteDataKeyForReceivedRecord('source-participation', PARTICIPATION_KEY).keyHex, local]]),
      now: NOW,
    });
    expect(result.dispositions.map(d => d.status)).toEqual(['save', 'idempotent', 'skipped-lower']);
    expect(result.participationUpdates).toEqual([
      { streamId: STREAM, sourceSlot: [...SLOT], mode: 'retired', revision: 4 },
      { streamId: STREAM, sourceSlot: [...SLOT], mode: 'active', revision: 3 },
    ]);
  });
  it('批次内 participation 墓碑 → 整批 record-schema', () => {
    expect(() => decideSiteDataReceive({
      records: [{ kind: 'source-participation', key: PARTICIPATION_KEY, revision: 1, deleted: true, payload: null }],
      locals: new Map(),
      now: NOW,
    })).toThrow('record-schema');
  });

  describe('首次 ACK 围栏（§4.5/§7.2.1）', () => {
    const firstAck = { streamId: STREAM, sourceSlot: [...SLOT] as JcsValue[] };
    const partKeyHex = siteDataKeyForReceivedRecord('source-participation', PARTICIPATION_KEY).keyHex;
    const partLocal = (revision: number, mode: 'active' | 'retired') =>
      localRecord('source-participation', PARTICIPATION_KEY, revision, { mode });

    it('本地仍是创建的 active rev1、无围栏、无 pending 控制 → 不围栏', () => {
      const result = decideSiteDataReceive({
        records: [participationWire(1, 'active')],
        locals: new Map([[partKeyHex, partLocal(1, 'active')]]),
        firstAck,
        pendingControlActions: 0,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(false);
    });
    it('本地 participation 已退役 → 围栏', () => {
      const result = decideSiteDataReceive({
        records: [],
        locals: new Map([[partKeyHex, partLocal(2, 'retired')]]),
        firstAck,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(true);
    });
    it('本地 participation 已知更高版本（rev2 active）→ 围栏', () => {
      const result = decideSiteDataReceive({
        records: [],
        locals: new Map([[partKeyHex, partLocal(2, 'active')]]),
        firstAck,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(true);
    });
    it('本批次已含同槽更高控制版本 → 围栏', () => {
      const result = decideSiteDataReceive({
        records: [participationWire(2, 'active')],
        locals: new Map(),
        firstAck,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(true);
    });
    it('本批次 participation 为 retired → 围栏', () => {
      const result = decideSiteDataReceive({
        records: [participationWire(1, 'retired')],
        locals: new Map(),
        firstAck,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(true);
    });
    it('存在 pending 控制 action → 围栏', () => {
      const result = decideSiteDataReceive({
        records: [],
        locals: new Map(),
        firstAck,
        pendingControlActions: 1,
        now: NOW,
      });
      expect(result.firstAckFenced).toBe(true);
    });
    it('无 firstAck 上下文 → 永不围栏', () => {
      const result = decideSiteDataReceive({ records: [], locals: new Map(), pendingControlActions: 9, now: NOW });
      expect(result.firstAckFenced).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// mutation ACK 接收判定（从校验后应答 + 原请求 op 推导）
// ---------------------------------------------------------------------------

describe('decideSiteDataAckReceive', () => {
  const actionId = 'e'.repeat(64);
  const observeOp = { op: 'observe', streamId: STREAM, sourceSlot: [...SLOT], participationRevision: 0, sampleSeq: 1, previousObservationId: null };
  const participationRec = { kind: 'source-participation', key: PARTICIPATION_KEY, revision: 1, deleted: false, payload: { mode: 'active' } };

  it('noop 应答无 records → 空处置（幂等确认）', () => {
    const result = decideSiteDataAckReceive({
      response: { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'noop', changeSeq: 0, records: [] },
      operations: [observeOp],
      locals: new Map(),
      now: NOW,
    });
    expect(result.dispositions).toEqual([]);
    expect(result.firstAckFenced).toBe(false);
  });
  it('首次 ACK（observe pr=0 + 应答含同槽 participation）→ 启用围栏检查', () => {
    const clean = decideSiteDataAckReceive({
      response: { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'accepted', changeSeq: 9, records: [participationRec] },
      operations: [observeOp],
      locals: new Map(),
      pendingControlActions: 0,
      now: NOW,
    });
    expect(clean.dispositions.map(d => d.status)).toEqual(['save']);
    expect(clean.firstAckFenced).toBe(false);
    expect(clean.participationUpdates).toEqual([{ streamId: STREAM, sourceSlot: [...SLOT], mode: 'active', revision: 1 }]);
  });
  it('首次 ACK + 本地已退役 → 围栏', () => {
    const partKeyHex = siteDataKeyForReceivedRecord('source-participation', PARTICIPATION_KEY).keyHex;
    const dirty = decideSiteDataAckReceive({
      response: { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'accepted', changeSeq: 9, records: [participationRec] },
      operations: [observeOp],
      locals: new Map([[partKeyHex, localRecord('source-participation', PARTICIPATION_KEY, 2, { mode: 'retired' })]]),
      now: NOW,
    });
    expect(dirty.firstAckFenced).toBe(true);
  });
  it('非首次（participationRevision≠0）→ 不启用围栏', () => {
    const result = decideSiteDataAckReceive({
      response: { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'accepted', changeSeq: 9, records: [participationRec] },
      operations: [{ ...observeOp, participationRevision: 1 }],
      locals: new Map(),
      pendingControlActions: 5,
      now: NOW,
    });
    expect(result.firstAckFenced).toBe(false);
  });
  it('应答 participation 属其他 stream → 不启用围栏', () => {
    const other = { ...participationRec, key: ['source-participation', 1, 'f'.repeat(32), [...SLOT]] };
    const result = decideSiteDataAckReceive({
      response: { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status: 'accepted', changeSeq: 9, records: [other] },
      operations: [observeOp],
      locals: new Map(),
      pendingControlActions: 5,
      now: NOW,
    });
    expect(result.firstAckFenced).toBe(false);
  });
});

describe('isSiteDataControlRequest', () => {
  it('observe 是普通 op；控制集 8 op 命中；混合即普通', () => {
    expect(isSiteDataControlRequest([{ op: 'observe' }])).toBe(false);
    expect(isSiteDataControlRequest([{ op: 'set-source-participation' }])).toBe(true);
    expect(isSiteDataControlRequest([{ op: 'retire-discovery' }, { op: 'ensure-anchor' }])).toBe(true);
    expect(isSiteDataControlRequest([])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DB 层原子提交（receiveSiteDataResponseRecords）
// ---------------------------------------------------------------------------

describe('receiveSiteDataResponseRecords（单事务原子提交）', () => {
  const ACTION = '1'.repeat(64);

  async function enqueuePending(kind: 'normal' | 'control' = 'normal'): Promise<void> {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: ACTION, kind, requestJson: '{"x":1}', sizeBytes: 7 });
  }

  it('save：记录写入 + 回执落盘 + outbox 移除 + 容量回补 同一结果', async () => {
    await enqueuePending();
    const disposition = decideSiteDataRecord({ kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { siteId: 'javbus' } }, undefined, NOW);
    const result = await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [{ kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { siteId: 'javbus' } }],
      locals: new Map(),
      dispositions: [disposition],
      receipt: { status: 'accepted', changeSeq: 7 },
      actionId: ACTION,
      removeActionId: ACTION,
    });
    expect(result).toEqual({ savedCount: 1, idempotentCount: 0, skippedLower: 0, opaqueCount: 0, actionRemoved: true, firstAckFenced: false });
    const stored = await dbApi.getSiteDataRecord(endpoint, makeSiteDataLogicalKey('site', ['javbus', 'movie', 'M-1']));
    expect(stored).toMatchObject({ kind: 'site-anchor', revision: 1, payload: { siteId: 'javbus' } });
    const receipt = await dbApi.getSiteDataReceipt(endpoint, ACTION);
    expect(receipt?.receipt).toEqual({ status: 'accepted', changeSeq: 7 });
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
    const ep = (await dbApi.listSiteDataEndpoints()).find(row => row.endpointKey === siteDataEndpointKey(endpoint));
    expect(ep?.normalActions).toBe(0);
    expect(ep?.normalBytes).toBe(0);
  });

  it('idempotent/skipped-lower：不写记录（本地版本保留）', async () => {
    const key = makeSiteDataLogicalKey('site', ['javbus', 'movie', 'M-1']);
    await dbApi.putSiteDataRecord(endpoint, { schemaVersion: 1, kind: 'site-anchor', key, revision: 3, deleted: false, payload: { v: 3 }, updatedAt: NOW - 1 });
    await enqueuePending();
    const local = await dbApi.getSiteDataRecord(endpoint, key);
    const result = await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [
        { kind: 'site-anchor', key: ANCHOR_KEY, revision: 3, deleted: false, payload: { v: 3 } }, // 幂等
        { kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { v: 1 } }, // 更低
      ],
      locals: new Map([[key.keyHex, local!]]),
      dispositions: [{ status: 'idempotent' }, { status: 'skipped-lower' }],
      receipt: { status: 'accepted', changeSeq: 8 },
      actionId: ACTION,
      removeActionId: ACTION,
    });
    expect(result).toMatchObject({ savedCount: 0, idempotentCount: 1, skippedLower: 1, actionRemoved: true });
    const after = await dbApi.getSiteDataRecord(endpoint, key);
    expect(after?.revision).toBe(3);
    expect(after?.payload).toEqual({ v: 3 });
  });

  it('预检复核：save 处置与本地同 revision 冲突 → receive-shape 且零写入（首条冲突）', async () => {
    await enqueuePending();
    const key = makeSiteDataLogicalKey('site', ['javbus', 'movie', 'M-1']);
    const local = localRecord('site-anchor', ANCHOR_KEY, 2, { v: 2 });
    await expect(dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [{ kind: 'site-anchor', key: ANCHOR_KEY, revision: 2, deleted: false, payload: { v: 2 } }],
      locals: new Map([[key.keyHex, local]]),
      dispositions: [{ status: 'save', record: { ...local, revision: 2, payload: { v: 2 } as JcsValue } }],
      receipt: { status: 'accepted' },
      actionId: ACTION,
      removeActionId: ACTION,
    })).rejects.toThrow('receive-shape');
    expect(await dbApi.getSiteDataReceipt(endpoint, ACTION)).toBeUndefined();
    const pending = await dbApi.listSiteDataActions(endpoint);
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe('pending');
  });

  it('records/dispositions 长度不符 → receive-shape 且零写入', async () => {
    await enqueuePending();
    await expect(dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [{ kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { x: 1 } }],
      locals: new Map(),
      dispositions: [{ status: 'idempotent' }, { status: 'skipped-lower' }],
      receipt: { status: 'accepted' },
      actionId: ACTION,
    })).rejects.toThrow('receive-shape');
    expect(await dbApi.getSiteDataReceipt(endpoint, ACTION)).toBeUndefined();
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(1);
  });

  it('opaque：未知站点完整信封与记录同事务落盘（数组键/o: 前缀/不可解析键）', async () => {
    await enqueuePending();
    const obsEnvelope = { kind: 'source-observation', key: OBS_ID, revision: 1, deleted: false, payload: { fp: 'x' } };
    const result = await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [],
      locals: new Map(),
      dispositions: [],
      receipt: { status: 'accepted' },
      actionId: ACTION,
      removeActionId: ACTION,
      opaque: [
        { siteId: 'unknown-site', record: { kind: 'site-anchor', key: ['site', 1, 'unknown-site', 'movie', 'X-9'], revision: 1, deleted: false, payload: { url: 'x' } } as JcsValue, cursor: 'cursor-arr' },
        { siteId: 'unknown-site', record: obsEnvelope as JcsValue, cursor: 'cursor-obs' },
        { siteId: 'unknown-site', record: ['unparseable'] as unknown as JcsValue, cursor: 'cursor-bad' },
      ],
    });
    expect(result.opaqueCount).toBe(3);
    const rows = await dbApi.listSiteDataOpaque(endpoint);
    expect(rows).toHaveLength(3);
    const byCursor = new Map(rows.map(row => [row.record.cursor, row]));
    expect(rows.every(row => row.record.siteId === 'unknown-site')).toBe(true);
    // 完整信封原样保留
    expect(byCursor.get('cursor-arr')!.record.record).toEqual({ kind: 'site-anchor', key: ['site', 1, 'unknown-site', 'movie', 'X-9'], revision: 1, deleted: false, payload: { url: 'x' } });
    // observation 字符串键 → o: 前缀 keyHex；不可解析 → unknown
    expect(byCursor.get('cursor-obs')!.key[2].startsWith('o:')).toBe(true);
    expect(byCursor.get('cursor-bad')!.key[2]).toBe('unknown');
  });

  it('participation 更新只应用已有观察槽，不创建新槽', async () => {
    await dbApi.appendSiteDataObservation(endpoint, STREAM, SLOT, { coverage: 'complete', valueFingerprint: 'f'.repeat(64) });
    const otherSlot = ['field', 1, [...MOVIE], 'code', 'en'] as JcsValue[];
    await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [],
      locals: new Map(),
      dispositions: [],
      receipt: { status: 'accepted' },
      actionId: ACTION,
      participationUpdates: [
        { streamId: STREAM, sourceSlot: [...SLOT], mode: 'retired', revision: 3 },
        { streamId: STREAM, sourceSlot: otherSlot, mode: 'retired', revision: 2 },
      ],
    });
    const slots = await dbApi.listSiteDataObservationSlots(endpoint, STREAM);
    expect(slots).toHaveLength(1);
    expect(slots[0].participation).toEqual({ mode: 'retired', revision: 3 });
  });

  it('游标不推进：提交不写 transport/bootstrap/consumer 游标', async () => {
    await enqueuePending();
    await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [], locals: new Map(), dispositions: [],
      receipt: { status: 'accepted', changeSeq: 99 },
      actionId: ACTION, removeActionId: ACTION,
    });
    expect(await dbApi.getSiteDataCursor(endpoint, 'transport')).toBeUndefined();
    expect(await dbApi.getSiteDataCursor(endpoint, 'bootstrap')).toBeUndefined();
    expect(await dbApi.getSiteDataCursor(endpoint, 'consumer:javbus')).toBeUndefined();
  });

  it('firstAckFenced 元数据透传（隔离语义由调用方执行）', async () => {
    const result = await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [], locals: new Map(), dispositions: [],
      receipt: { status: 'accepted' },
      actionId: ACTION,
      firstAckFenced: true,
    });
    expect(result.firstAckFenced).toBe(true);
  });

  it('control action 移除回补 control 计数', async () => {
    await enqueuePending('control');
    const result = await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records: [], locals: new Map(), dispositions: [],
      receipt: { status: 'terminal', code: 'site-data-revision-conflict' },
      actionId: ACTION, removeActionId: ACTION,
    });
    expect(result.actionRemoved).toBe(true);
    const ep = (await dbApi.listSiteDataEndpoints()).find(row => row.endpointKey === siteDataEndpointKey(endpoint));
    expect(ep?.controlActions).toBe(0);
    expect(ep?.controlBytes).toBe(0);
  });
});

describe('readSiteDataReceiveSnapshot / countSiteDataPendingControlActions', () => {
  it('快照：命中键返回本地记录，缺键不产出条目；槽按 slotMapKey 索引', async () => {
    const key = makeSiteDataLogicalKey('site', ['javbus', 'movie', 'M-1']);
    await dbApi.putSiteDataRecord(endpoint, { schemaVersion: 1, kind: 'site-anchor', key, revision: 1, deleted: false, payload: { x: 1 }, updatedAt: NOW });
    await dbApi.appendSiteDataObservation(endpoint, STREAM, SLOT, { coverage: 'complete', valueFingerprint: 'f'.repeat(64) });
    const { locals, slots } = await dbApi.readSiteDataReceiveSnapshot(endpoint, [key.keyHex, 'missing-hex']);
    expect(locals.size).toBe(1);
    expect(locals.get(key.keyHex)).toMatchObject({ kind: 'site-anchor', revision: 1 });
    expect(slots.get(siteDataSlotMapKey(STREAM, SLOT))).toMatchObject({ streamId: STREAM, nextSampleSeq: 2 });
    expect(slots.size).toBe(1);
  });
  it('pending 控制 action 计数只算 control', async () => {
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: '2'.repeat(64), kind: 'normal', requestJson: '{}', sizeBytes: 2 });
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: '3'.repeat(64), kind: 'control', requestJson: '{}', sizeBytes: 2 });
    expect(await dbApi.countSiteDataPendingControlActions(endpoint)).toBe(1);
    // 已移除后归零
    await dbApi.removeSiteDataAction(endpoint, '3'.repeat(64));
    expect(await dbApi.countSiteDataPendingControlActions(endpoint)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 发送器 onAcked 钩子端到端（母本§7.2.1 提交范围接入点）
// ---------------------------------------------------------------------------

class FakeTransport implements SiteDataTransport {
  next: SiteDataTransportResponse | (() => SiteDataTransportResponse) | Error;
  constructor(next: SiteDataTransportResponse | (() => SiteDataTransportResponse) | Error) {
    this.next = next;
  }
  calls: { url: string; requestJson: string }[] = [];
  async postTransactions(url: string, requestJson: string): Promise<SiteDataTransportResponse> {
    this.calls.push({ url, requestJson });
    if (this.next instanceof Error) throw this.next;
    return typeof this.next === 'function' ? this.next() : this.next;
  }
}

/** 生产接线：ACK → 五规则判定 → 单事务原子提交（记录+回执+outbox 移除）。 */
function receiveHook(): (actionId: string, requestJson: string, outcome: SiteDataSendOutcome) => Promise<void> {
  return async (actionId, requestJson, outcome) => {
    if (outcome.status !== 'acked') {
      // terminal：持久化回执 + 移除待发（不换 ID 重放），无记录可应用。
      await dbApi.storeSiteDataReceipt(endpoint, actionId, outcome);
      await dbApi.removeSiteDataAction(endpoint, actionId);
      return;
    }
    const response = outcome.receipt as SiteDataValidatedResponse;
    const request = JSON.parse(requestJson) as { operations: Record<string, unknown>[] };
    const records = response.records.map(rec => ({
      kind: String(rec['kind']), key: rec['key'], revision: Number(rec['revision']),
      deleted: Boolean(rec['deleted']), payload: rec['payload'],
    }));
    const keys = records.map(rec => siteDataKeyForReceivedRecord(rec.kind, rec.key).keyHex);
    const pendingControl = await dbApi.countSiteDataPendingControlActions(endpoint);
    const { locals, slots } = await dbApi.readSiteDataReceiveSnapshot(endpoint, keys);
    const result = decideSiteDataAckReceive({ response, operations: request.operations, locals, slots, pendingControlActions: pendingControl });
    await dbApi.receiveSiteDataResponseRecords(endpoint, {
      records,
      locals,
      dispositions: result.dispositions,
      participationUpdates: result.participationUpdates,
      receipt: response,
      actionId,
      removeActionId: actionId,
      firstAckFenced: result.firstAckFenced,
    });
  };
}

describe('SiteDataMutationSender.onAcked（slice 5 接线）', () => {
  it('acked 走钩子：记录落盘 + 回执 + outbox 移除 原子生效', async () => {
    const transport = new FakeTransport(jsonResponse(undefined));
    const sender = new SiteDataMutationSender(endpoint, transport, {
      sleep: async () => { void 0; },
      onAcked: receiveHook(),
    });
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    // 应答按实际 actionId 回发（服务端回显）
    transport.next = jsonResponse(successBody(actionId, 'accepted', [
      { kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { siteId: 'javbus', validationVersion: 1 } },
    ]));
    const results = await sender.pump();
    expect(results).toHaveLength(1);
    expect(results[0].outcome.status).toBe('acked');
    const stored = await dbApi.getSiteDataRecord(endpoint, makeSiteDataLogicalKey('site', ['javbus', 'movie', 'M-1']));
    expect(stored?.revision).toBe(1);
    expect(await dbApi.getSiteDataReceipt(endpoint, actionId)).toBeDefined();
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
  });

  it('terminal 走钩子：回执持久化 + 待发移除（不换 ID）', async () => {
    const transport = new FakeTransport(jsonResponse({ message: 'site-data-revision-conflict' }, 409));
    const sender = new SiteDataMutationSender(endpoint, transport, {
      sleep: async () => { void 0; },
      onAcked: receiveHook(),
    });
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    await sender.pump();
    const receipt = await dbApi.getSiteDataReceipt(endpoint, actionId);
    expect(receipt?.receipt).toMatchObject({ status: 'terminal', code: 'site-data-revision-conflict' });
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
  });

  it('钩子抛错：原 action 保留待发、无回执（零半写，退避继续）', async () => {
    const sleeps: number[] = [];
    const transport = new FakeTransport(jsonResponse(undefined));
    const sender = new SiteDataMutationSender(endpoint, transport, {
      sleep: async ms => { sleeps.push(ms); },
      onAcked: async () => { throw new Error('disk full'); },
    });
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    transport.next = jsonResponse(successBody(actionId, 'accepted', [
      { kind: 'site-anchor', key: ANCHOR_KEY, revision: 1, deleted: false, payload: { siteId: 'javbus' } },
    ]));
    const results = await sender.pump();
    expect(results[0].outcome.status).toBe('acked'); // 服务端已接受；本地持久化失败
    const pending = await dbApi.listSiteDataActions(endpoint);
    expect(pending).toHaveLength(1);
    expect(pending[0].actionId).toBe(actionId);
    expect(pending[0].status).toBe('pending');
    expect(await dbApi.getSiteDataReceipt(endpoint, actionId)).toBeUndefined();
    expect(sleeps).toEqual([500]); // 按失败退避
  });

  it('无钩子 = slice 4 旧行为（独立回执 + 移除）', async () => {
    const transport = new FakeTransport(jsonResponse(undefined));
    const sender = new SiteDataMutationSender(endpoint, transport, { sleep: async () => { void 0; } });
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    transport.next = jsonResponse(successBody(actionId, 'accepted', []));
    await sender.pump();
    expect(await dbApi.getSiteDataReceipt(endpoint, actionId)).toBeDefined();
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
  });
});
