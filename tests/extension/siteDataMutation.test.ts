/**
 * @file siteDataMutation.test.ts
 * @description 3.0 新域 mutation 出站编排：可注入 transport（无真实网络）、outbox 入队/顺序泵、
 * ACK 分类（终态/条件性/鉴权/结果不明，4a §4.3 母本§7.2）、observe 原子入队（队尾去重/零半写，母本§4.4）。
 * 假 IDB：vi.mock('idb') 内存 Map 实现（无 fake-indexeddb 依赖）。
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
          const store = {
            rows,
            keyPath,
            index: (indexName: string, path: string) => ({
              getAll: async (key: unknown) => [...rows.values()].filter(row => row[path] === key),
            }),
            get: async (key: unknown) => rows.get(keyToString(key)),
            getAll: async () => [...rows.values()],
            put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), row); },
            delete: async (key: unknown) => { rows.delete(keyToString(key)); },
          };
          dbStores.set(name, store);
          return { createIndex: (n: string, p?: string) => { void n; void p; return { createIndex: () => { void 0; } }; } };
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

import { jcsCanonicalize, proofFingerprint, valueFingerprint } from '@javdb/sync-protocol';
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { SiteDataPartitionError } from '../../apps/extension/src/shared/protocols/siteDataPartition';
import { buildSiteDataMutation } from '../../apps/extension/src/features/siteData/siteDataOperations';
import type { SiteDataTransport, SiteDataTransportResponse } from '../../apps/extension/src/features/siteData/siteDataMutation';
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');
const {
  buildTransactionsUrl,
  classifySiteDataResponse,
  SiteDataMutationSender,
} = await import('../../apps/extension/src/features/siteData/siteDataMutation');

const endpoint: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.example.com',
  instanceId: '1',
  accountId: 'acct-1',
  schemaVersion: 1,
  datasetEpoch: 'epoch-1',
  deviceId: 'dev-1',
};

const MOVIE = ['site', 1, 'javbus', 'movie', 'M-1'] as const;
const SLOT = ['field', 1, [...MOVIE], 'favorite', 'zh-Hans'] as unknown as JcsValue[];
const STREAM = 'ab'.repeat(16);
const CAP = ['identity-proof-facts/1'];

function textBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
function jsonResponse(obj: unknown, status = 200): SiteDataTransportResponse {
  return { status, bodyBytes: textBytes(JSON.stringify(obj)) };
}
function successBody(actionId: string, status: 'accepted' | 'noop' = 'accepted', records: unknown[] = []): unknown {
  return { schemaVersion: 1, datasetEpoch: 'epoch-1', actionId, status, changeSeq: 7, records };
}

class FakeTransport implements SiteDataTransport {
  calls: { url: string; requestJson: string }[] = [];
  next: SiteDataTransportResponse | (() => SiteDataTransportResponse) | Error = jsonResponse(successBody('x'));
  async postTransactions(url: string, requestJson: string): Promise<SiteDataTransportResponse> {
    this.calls.push({ url, requestJson });
    if (this.next instanceof Error) throw this.next;
    return typeof this.next === 'function' ? this.next() : this.next;
  }
}

function makeSender(transport: SiteDataTransport, sleepMs: number[] = []): SiteDataMutationSender {
  return new SiteDataMutationSender(endpoint, transport, { sleep: async () => { sleepMs.push(-1); } });
}

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
});

describe('路由与请求体', () => {
  it('POST /v1/site-data/transactions 挂在规范 cloud url 下', () => {
    expect(buildTransactionsUrl('https://cloud.example.com/')).toBe('https://cloud.example.com/v1/site-data/transactions');
    expect(buildTransactionsUrl('https://cloud.example.com:8443')).toBe('https://cloud.example.com:8443/v1/site-data/transactions');
  });
  it('requestJson 是信封的 JCS 规范文本（复算一致）', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    const { actionId, kind } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    expect(kind).toBe('normal');
    expect(transport.calls).toHaveLength(0); // 入队不发送；泵才发送
    const rows = await dbApi.listSiteDataActions(endpoint);
    expect(rows).toHaveLength(1);
    const stored = JSON.parse(rows[0].requestJson) as { actionId: string; operations: unknown[]; preconditions: unknown[]; datasetEpoch: string };
    expect(stored.actionId).toBe(actionId);
    // 同 op/epoch/actionId 复算信封 → JCS 规范文本逐字节一致
    const env = buildSiteDataMutation(stored.datasetEpoch, stored.operations as Record<string, unknown>[], stored.preconditions as never, { actionId: stored.actionId, capabilities: CAP });
    expect(rows[0].requestJson).toBe(jcsCanonicalize(env as unknown as JcsValue));
    expect(rows[0].sizeBytes).toBe(textBytes(rows[0].requestJson).length);
  });
});

describe('classifySiteDataResponse（4a §4.3 客户端行为）', () => {
  const actionId = '2'.repeat(64);
  it('2xx accepted → acked（携带校验后的应答）', () => {
    const outcome = classifySiteDataResponse(jsonResponse(successBody(actionId)), actionId);
    expect(outcome.status).toBe('acked');
    if (outcome.status === 'acked') {
      expect(outcome.changeSeq).toBe(7);
      expect(outcome.noop).toBe(false);
    }
  });
  it('2xx pure noop → acked noop=true（不携带 records）', () => {
    const outcome = classifySiteDataResponse(jsonResponse(successBody(actionId, 'noop')), actionId);
    expect(outcome).toEqual({ status: 'acked', changeSeq: 7, noop: true, receipt: expect.objectContaining({ status: 'noop', records: [] }) });
  });
  it('2xx noop 携带完整规范记录 → acked noop=true（4a §1.4 L191，合法对账回执）', () => {
    const rec = { kind: 'subscription', key: ['subscription', 1, ['site', 1, 'javdb', 'movie', 'X-1']], revision: 1, deleted: false, payload: { enabled: true } };
    const outcome = classifySiteDataResponse(jsonResponse(successBody(actionId, 'noop', [rec])), actionId);
    expect(outcome.status).toBe('acked');
    if (outcome.status === 'acked') {
      expect(outcome.noop).toBe(true);
      expect(outcome.receipt).toEqual(expect.objectContaining({ status: 'noop', records: [rec] }));
    }
  });
  it('应答 actionId 不符 → terminal site-data-action-id-reused（不换 ID 重放）', () => {
    const outcome = classifySiteDataResponse(jsonResponse(successBody('3'.repeat(64))), actionId);
    expect(outcome).toMatchObject({ status: 'terminal', code: 'site-data-action-id-reused' });
  });
  it.each([
    ['site-data-revision-conflict', 409],
    ['site-data-group-changed', 409],
    ['site-data-restore-required', 409],
    ['site-data-observation-fork', 409],
    ['site-data-stream-retired', 409],
    ['site-data-action-id-reused', 409],
    ['site-data-epoch-mismatch', 409],
    ['site-data-cursor-reset-required', 409],
  ])('terminal %s（%d）→ 持久化回执并移除待发', (code, status) => {
    const outcome = classifySiteDataResponse({ status, bodyBytes: textBytes(JSON.stringify({ message: code, details: { operationIndex: 0 } })) }, actionId);
    expect(outcome).toMatchObject({ status: 'terminal', code });
  });
  it.each([
    ['site-data-observation-gap', 409],
    ['site-data-feature-not-supported', 409],
    ['site-data-registry-changed', 409],
    ['site-data-capacity-exceeded', 409],
  ])('conditional %s → retryable（保留待发退避）', (code) => {
    const outcome = classifySiteDataResponse({ status: 409, bodyBytes: textBytes(JSON.stringify({ message: code })) }, actionId);
    expect(outcome).toMatchObject({ status: 'retryable', code });
  });
  it('429/503/413 状态码 → retryable（即使 code 未知）', () => {
    for (const status of [413, 429, 503]) {
      const outcome = classifySiteDataResponse({ status, bodyBytes: textBytes(JSON.stringify({ message: 'site-data-whatever' })) }, actionId);
      expect(outcome).toMatchObject({ status: 'retryable' });
    }
  });
  it('401 → auth（复用既有鉴权重试语义）', () => {
    const outcome = classifySiteDataResponse(jsonResponse({ message: 'site-data-auth-failed' }, 401), actionId);
    expect(outcome).toMatchObject({ status: 'auth', code: 'site-data-auth-failed' });
  });
  it('403 → auth 设备撤销（不再提交该设备新操作）', () => {
    const outcome = classifySiteDataResponse(jsonResponse({ message: 'site-data-device-revoked' }, 403), actionId);
    expect(outcome).toMatchObject({ status: 'auth', code: 'site-data-device-revoked' });
  });
  it('结果不明（超时/断连）→ outcome-unknown（原 actionId 原正文重试）', () => {
    const outcome = classifySiteDataResponse({ status: 0, bodyBytes: new Uint8Array(), outcomeUnknown: true }, actionId);
    expect(outcome).toEqual({ status: 'outcome-unknown' });
  });
  it('应答超过 2MiB → retryable capacity（保留待发）', () => {
    const big = new Uint8Array(2097152 + 1);
    const outcome = classifySiteDataResponse({ status: 200, bodyBytes: big }, actionId);
    expect(outcome).toMatchObject({ status: 'retryable', code: 'site-data-capacity-exceeded' });
  });
  it('严格 JSON 层失败（非 strict 语法/超限）→ retryable（保留待发）', () => {
    for (const body of ['{"a":1,}', '[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[', '"x"']) {
      const outcome = classifySiteDataResponse({ status: 200, bodyBytes: textBytes(body) }, actionId);
      expect(outcome).toMatchObject({ status: 'retryable', code: 'site-data-capacity-exceeded' });
    }
  });
  it('错误应答形状非法 → retryable（不静默 ACK）', () => {
    const outcome = classifySiteDataResponse(jsonResponse({ notCode: true }, 409), actionId);
    expect(outcome).toMatchObject({ status: 'retryable' });
  });
});

describe('顺序泵与回执持久化（母本§7.2）', () => {
  it('acked：持久化回执 + 移除待发 + 容量回补', async () => {
    const actionId = 'a'.repeat(64);
    const transport = new FakeTransport();
    transport.next = jsonResponse(successBody(actionId));
    const sender = makeSender(transport);
    await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }], [], CAP);
    const [pending] = await dbApi.listSiteDataActions(endpoint);
    transport.next = jsonResponse(successBody(pending.actionId));
    const results = await sender.pump();
    expect(results).toHaveLength(1);
    expect(results[0].actionId).toBe(pending.actionId);
    expect(results[0].outcome.status).toBe('acked');
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
    const receipt = await sender.receiptFor(pending.actionId);
    expect(receipt?.receipt).toEqual(expect.objectContaining({ status: 'accepted', changeSeq: 7 }));
    const endpoints = await dbApi.listSiteDataEndpoints();
    expect(endpoints[0].normalActions).toBe(0);
    expect(endpoints[0].normalBytes).toBe(0);
  });
  it('terminal：持久化回执 + 移除待发（不重放）', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    const { actionId } = await sender.enqueueAction([{ op: 'restore', kind: 'subscription', key: ['subscription', 1, ['site', 1, 'javbus', 'actor', 'A-1'], 'new-works'], baseRevision: 1 }]);
    transport.next = { status: 409, bodyBytes: textBytes(JSON.stringify({ message: 'site-data-revision-conflict', details: { conflictCount: 2, currentVersions: [{ revision: 5 }] } })) };
    const results = await sender.pump();
    expect(results[0].outcome).toMatchObject({ status: 'terminal', code: 'site-data-revision-conflict' });
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(0);
    expect((await sender.receiptFor(actionId))?.receipt).toMatchObject({ code: 'site-data-revision-conflict' });
  });
  it('retryable：保留待发并指数退避（500→1000→封顶）', async () => {
    const transport = new FakeTransport();
    const sleeps: number[] = [];
    const sender = new SiteDataMutationSender(endpoint, transport, { sleep: async ms => { sleeps.push(ms); }, maxBackoffMs: 30000 });
    await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    transport.next = jsonResponse({ message: 'site-data-observation-gap' }, 409);
    await sender.pump();
    await sender.pump();
    expect(sleeps).toEqual([500, 1000]);
    expect((await dbApi.listSiteDataActions(endpoint))).toHaveLength(1);
  });
  it('outcome-unknown：原 actionId+原正文重试（母本§7.2 幂等）', async () => {
    const transport = new FakeTransport();
    transport.next = new Error('network down');
    const sender = makeSender(transport);
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    const rows0 = await dbApi.listSiteDataActions(endpoint);
    await sender.pump();
    // 断网一次：待发保留，正文与 actionId 不变
    const rows1 = await dbApi.listSiteDataActions(endpoint);
    expect(rows1).toHaveLength(1);
    expect(rows1[0].actionId).toBe(actionId);
    expect(rows1[0].requestJson).toBe(rows0[0].requestJson);
    // 恢复后同一 actionId 成功 → ACK
    transport.next = jsonResponse(successBody(actionId));
    const results = await sender.pump();
    expect(results[0].outcome).toMatchObject({ status: 'acked' });
    expect(transport.calls[0].url).toBe('https://cloud.example.com/v1/site-data/transactions');
  });
  it('auth 401：停止提交该设备新操作（blocked，不删账号订阅）', async () => {
    const transport = new FakeTransport();
    transport.next = jsonResponse({ message: 'site-data-auth-failed' }, 401);
    const sender = makeSender(transport);
    await sender.enqueueAction([{ op: 'ensure-anchor', subject: [...MOVIE] }]);
    const results = await sender.pump();
    expect(results[0].outcome).toMatchObject({ status: 'auth' });
    expect(sender.blocked).toBe(true);
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(1); // 待发保留
    const again = await sender.pump();
    expect(again).toHaveLength(0); // 被阻塞后不再发送
  });
});

describe('observe 出站原子性（母本§4.4）', () => {
  const value: JcsValue = { type: 'text', text: 'obs' };
  const valueFp = valueFingerprint(value);
  function observeInput(overrides: Partial<{ value: JcsValue; valueFingerprint: string }> = {}) {
    return {
      streamId: STREAM,
      sourceSlot: SLOT,
      coverage: 'complete' as const,
      value: overrides.value ?? value,
      valueFingerprint: overrides.valueFingerprint ?? valueFp,
      validationVersion: 1,
      evidence: { kind: 'screenshot', profile: 'v1' },
      observedAt: 1700000000000,
    };
  }
  it('首条 observe：槽状态与 outbox 同事务落盘（seq=1）', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    const out = await sender.enqueueObserve(observeInput());
    expect(out.status).toBe('enqueued');
    const slots = await dbApi.listSiteDataObservationSlots(endpoint, STREAM);
    expect(slots).toHaveLength(1);
    expect(slots[0].headSampleSeq).toBe(1);
    expect(slots[0].tailSignature).not.toBeNull();
    const rows = await dbApi.listSiteDataActions(endpoint);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('normal');
    const op = (JSON.parse(rows[0].requestJson) as { operations: Record<string, unknown>[] })['operations'][0];
    expect(op['sampleSeq']).toBe(1);
    expect(op['previousObservationId']).toBeNull();
    expect(op['participationRevision']).toBe(0);
  });
  it('队尾同 signature 重复：deduped，不分配 seq、不入队', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    const first = await sender.enqueueObserve(observeInput());
    const dup = await sender.enqueueObserve(observeInput());
    expect(first.status).toBe('enqueued');
    expect(dup.status).toBe('deduped');
    expect(dup.actionId).toBe(first.actionId); // 重入同 actionId → 不重复入队
    expect((await dbApi.listSiteDataActions(endpoint))).toHaveLength(1);
    const slots = await dbApi.listSiteDataObservationSlots(endpoint, STREAM);
    expect(slots[0].headSampleSeq).toBe(1);
  });
  it('A→B→A 保留：同值观察在异值之后必须成为新事件', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    const a = await sender.enqueueObserve(observeInput());
    const b = await sender.enqueueObserve(observeInput({ value: { type: 'text', text: 'other' }, valueFingerprint: valueFingerprint({ type: 'text', text: 'other' }) }));
    const a2 = await sender.enqueueObserve(observeInput());
    expect([a.status, b.status, a2.status]).toEqual(['enqueued', 'enqueued', 'enqueued']);
    const slots = await dbApi.listSiteDataObservationSlots(endpoint, STREAM);
    expect(slots[0].headSampleSeq).toBe(3);
    expect((await dbApi.listSiteDataActions(endpoint))).toHaveLength(3);
  });
  it('outbox 超容量：整事务零半写（槽状态不持久化、不分配 seq）', async () => {
    const transport = new FakeTransport();
    const sender = makeSender(transport);
    // 占满 normal 池（64MiB 预算），使 observe 入队触顶
    await dbApi.enqueueSiteDataAction(endpoint, { actionId: 'f'.repeat(64), kind: 'normal', requestJson: 'x'.repeat(64 * 1024 * 1024), sizeBytes: 64 * 1024 * 1024 });
    await expect(sender.enqueueObserve(observeInput())).rejects.toThrow(SiteDataPartitionError);
    await expect(sender.enqueueObserve(observeInput())).rejects.toThrow('outbox-capacity');
    expect(await dbApi.listSiteDataObservationSlots(endpoint, STREAM)).toHaveLength(0); // 槽状态未持久化
    expect(await dbApi.listSiteDataActions(endpoint)).toHaveLength(1); // 只有占位动作
  });
  it('code 观察带 identity-proof-facts/1 能力：携带 identityFacts + proofFingerprint（服务端重算）', async () => {
    const codeSlot = ['field', 1, [...MOVIE], 'code', 'und'] as unknown as JcsValue[];
    const facts: [string, string | boolean][] = [['region', true]];
    const v: JcsValue = { type: 'text', text: 'code-1' };
    const sender = makeSender(new FakeTransport());
    const out = await sender.enqueueObserve({
      streamId: STREAM, sourceSlot: codeSlot, coverage: 'complete', value: v,
      valueFingerprint: valueFingerprint(v), validationVersion: 1,
      evidence: { kind: 'screenshot', profile: 'v1', identityFacts: facts },
      proofFingerprint: proofFingerprint(codeSlot, facts), observedAt: 1, capabilities: CAP,
    });
    expect(out.status).toBe('enqueued');
    const rows = await dbApi.listSiteDataActions(endpoint);
    const op = (JSON.parse(rows[0].requestJson) as { operations: Record<string, unknown>[] })['operations'][0];
    const candidate = op['candidate'] as Record<string, unknown>;
    expect(candidate['proofFingerprint']).toBe(proofFingerprint(codeSlot, facts));
    expect((candidate['evidence'] as Record<string, unknown>)['identityFacts']).toEqual(facts);
  });
  it('能力缺失：code 观察按普通字段走，不携带 identityFacts/proofFingerprint（4a §2.3）', async () => {
    const codeSlot = ['field', 1, [...MOVIE], 'code', 'und'] as unknown as JcsValue[];
    const v: JcsValue = { type: 'text', text: 'code-2' };
    const sender = makeSender(new FakeTransport());
    const out = await sender.enqueueObserve({
      streamId: STREAM, sourceSlot: codeSlot, coverage: 'complete', value: v,
      valueFingerprint: valueFingerprint(v), validationVersion: 1,
      evidence: { kind: 'screenshot', profile: 'v1' },
      observedAt: 1,
    });
    expect(out.status).toBe('enqueued');
    const rows = await dbApi.listSiteDataActions(endpoint);
    const op = (JSON.parse(rows[0].requestJson) as { operations: Record<string, unknown>[] })['operations'][0];
    const candidate = op['candidate'] as Record<string, unknown>;
    expect('proofFingerprint' in candidate).toBe(false);
    expect('identityFacts' in (candidate['evidence'] as Record<string, unknown>)).toBe(false);
  });
});
