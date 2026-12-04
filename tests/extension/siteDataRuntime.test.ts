/**
 * @file siteDataRuntime.test.ts
 * @description P7b 第 3 步同步循环测试：假 IDB + mock cloudSync 身份模块 + mock fetch 全链路。
 * 覆盖：未配置/未登录跳过、capabilities 缓存与 instanceId "default"→"1" 绕行（缺陷①）、
 * stream 注册与挂起、首周期 bootstrap→changes 拉取（save/opaque/游标推进）、
 * transactions acked 落库清 outbox、terminal 回执保留语义、409 registry-changed retryable
 * 保留待发、changes/auth 分诊（recoverCloudAuthSession 触发）。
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
          const indexPaths = new Map<string, string>();
          const store = {
            rows,
            keyPath,
            index: (indexName: string, path?: string) => ({
              getAll: async (key: unknown) => {
                const p2 = path ?? indexPaths.get(indexName) ?? 'partitionId';
                return [...rows.values()].filter(row => row[p2] === key);
              },
            }),
            get: async (key: unknown) => rows.get(keyToString(key)),
            getAll: async () => [...rows.values()],
            put: async (row: Record<string, unknown>) => { rows.set(keyToString(row[keyPath]), row); },
            delete: async (key: unknown) => { rows.delete(keyToString(key)); },
          };
          dbStores.set(name, store);
          return { createIndex: (n: string, ip?: string) => { if (ip) indexPaths.set(n, ip); return { createIndex: () => { void 0; } }; } };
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
  return { clearAll: () => { databases.clear(); }, openDB };
});
const recordPurgeNotice = vi.hoisted(() => vi.fn());

// 留痕模块自己另有专测；这里只钉「周期清掉了东西 ⇒ 必须落一条摘要」
vi.mock('../../apps/extension/src/features/siteData/siteDataPurgeNotice', () => ({
  recordSiteDataPurgeNotice: recordPurgeNotice,
}));

vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

const boxes = vi.hoisted(() => ({
  settings: { current: { baseUrl: 'https://cloud.test', deviceId: 'dev-1' } as { baseUrl: string; deviceId: string } },
  session: { current: { accessToken: 'tok', refreshToken: 'r', userId: '42', deviceId: 'dev-1', savedAt: 0 } as { accessToken: string; userId: string } | null },
  fetch: { handler: null as null | ((method: string, url: string, body: string | null, headers: Record<string, string>) => Promise<{ status: number; json: unknown }>) },
  recover: null as null | ReturnType<typeof vi.fn>,
}));
boxes.recover = vi.fn(async () => ({ status: 'recovered' }));

vi.mock('../../apps/extension/src/features/cloudSync/cloudSettingsStorage', () => ({
  loadCloudSettings: async () => boxes.settings.current,
  normalizeCloudBaseUrl: (u: string) => String(u ?? '').trim().replace(/\/+$/, ''),
}));
vi.mock('../../apps/extension/src/features/cloudSync/chromeTokenStore', () => ({
  loadCloudSession: async () => boxes.session.current,
}));
vi.mock('../../apps/extension/src/features/cloudSync/cloudAuthRecovery', () => ({
  recoverCloudAuthSession: async (...args: unknown[]) => (boxes.recover as ReturnType<typeof vi.fn>)(...args),
}));

const { valueFingerprint } = await import('@javdb/sync-protocol');
const runtime = await import('../../apps/extension/src/features/siteData/siteDataRuntime');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');
const { siteDataPartitionId } = await import('../../apps/extension/src/shared/protocols/siteDataPartition');
const dropCounters = await import('../../apps/extension/src/features/siteData/siteDataDropCounters');
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';

const ENDPOINT: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42',
  schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1',
};

const requests: { method: string; url: string; body: string | null; headers: Record<string, string> }[] = [];

function defaultHandler(method: string, url: string, body: string | null): { status: number; json: unknown } {
  if (url.endsWith('/v1/site-data/capabilities')) {
    return { status: 200, json: { schemaVersion: 1, schemaVersions: [1], instanceId: 'default', datasetEpoch: 'e1', capabilities: ['identity-proof-facts/1', 'archive/1', 'restore/1'] } };
  }
  if (url.endsWith('/v1/site-data/streams') && method === 'POST') {
    return { status: 200, json: { schemaVersion: 1, datasetEpoch: 'e1', streamId: JSON.parse(String(body)).streamId, status: 'registered', changeSeq: 1 } };
  }
  if (url.endsWith('/v1/site-data/bootstrap') && method === 'POST') {
    return { status: 200, json: { schemaVersion: 1, bootstrapId: 'b1', datasetEpoch: 'e1', epoch: 'e1', watermark: '0', pageToken: null, pageSize: 0, records: [], nextPageToken: null, changesCursor: '0' } };
  }
  if (url.includes('/v1/site-data/changes')) {
    return { status: 200, json: { schemaVersion: 1, datasetEpoch: 'e1', epoch: 'e1', cursor: '0', nextCursor: '0', changes: [] } };
  }
  if (url.endsWith('/v1/site-data/transactions') && method === 'POST') {
    const envelope = JSON.parse(String(body)) as { actionId: string; datasetEpoch: string };
    return { status: 200, json: { schemaVersion: 1, datasetEpoch: envelope.datasetEpoch, actionId: envelope.actionId, status: 'accepted', changeSeq: 7, records: [] } };
  }
  return { status: 404, json: { message: 'site-data-not-found' } };
}

async function runFetch(url: string, init?: { method?: string; body?: string | null; headers?: Record<string, string> }) {
  const m = init?.method ?? 'GET';
  const body = init?.body ?? null;
  const headers = { ...(init?.headers ?? {}) };
  requests.push({ method: m, url, body, headers });
  const result = await (boxes.fetch.handler ?? defaultHandler)(m, url, body, headers);
  const bytes = new TextEncoder().encode(JSON.stringify(result.json));
  return { status: result.status, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

async function cycle() {
  return runtime.runSiteDataSyncCycle();
}

beforeEach(async () => {
  // tests/setup/chrome.ts 全局 vi.useFakeTimers()：本文件退避走真实 setTimeout，须切回真实定时器
  vi.useRealTimers();
  requests.length = 0;
  boxes.settings.current = { baseUrl: 'https://cloud.test', deviceId: 'dev-1' };
  boxes.session.current = { accessToken: 'tok', userId: '42' };
  boxes.fetch.handler = null;
  (boxes.recover as ReturnType<typeof vi.fn>).mockClear();
  runtime.clearSiteDataRuntimeContext();
  await dbApi.closeSiteDataDatabase();
  h.clearAll();
  await chrome.storage.local.remove(['site_data_runtime_cache_v1', 'site_data_stream_cache_v1']);
  vi.stubGlobal('fetch', runFetch);
  await dbApi.ensureSiteDataPartition(ENDPOINT);
});

describe('siteDataRuntime 同步循环', () => {
  it('未配置 baseUrl：skipped=not-configured，context 清空', async () => {
    boxes.settings.current = { baseUrl: '', deviceId: 'dev-1' };
    const summary = await cycle();
    expect(summary.skipped).toBe('not-configured');
    expect(runtime.peekSiteDataRuntimeContext()).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('焐热：未配置时确实跑了一轮周期；同窗口内第二次调用被节流', async () => {
    boxes.settings.current = { baseUrl: '', deviceId: 'dev-1' };
    const first = await runtime.warmSiteDataRuntime('sw-start', () => 1_000);
    expect(first?.skipped).toBe('not-configured');
    // 上一轮没置上 context，但 1ms 后的重复触发不该再打一遍网络
    const second = await runtime.warmSiteDataRuntime('write-miss', () => 1_001);
    expect(second).toBeNull();
    // 越过最小间隔后才允许再次尝试
    const third = await runtime.warmSiteDataRuntime('write-miss', () => 1_000 + runtime.SITE_DATA_WARMUP_MIN_INTERVAL_MS + 1);
    expect(third?.skipped).toBe('not-configured');
    expect(requests).toHaveLength(0);
  });

  it('未登录（无 userId）：不同步', async () => {
    boxes.session.current = null;
    const summary = await cycle();
    expect(summary.skipped).toBe('not-configured');
  });

  it('capabilities instanceId "default" → endpoint "1"；stream 注册后 context 就绪；首周期 bootstrap 完成并落游标', async () => {
    const summary = await cycle();
    const ctx = runtime.peekSiteDataRuntimeContext();
    expect(summary.skipped).toBeNull();
    expect(ctx).not.toBeNull();
    expect(ctx!.endpoint).toEqual(ENDPOINT); // 缺陷①绕行：'default'→'1'，其余身份逐字。
    expect(ctx!.capabilities).toContain('identity-proof-facts/1');
    expect(ctx!.streamId).toMatch(/^[0-9a-f]{32}$/);
    const streamsReq = requests.find(r => r.url.endsWith('/v1/site-data/streams'));
    expect(streamsReq!.headers['Authorization']).toBe('Bearer tok');
    expect(JSON.parse(streamsReq!.body!)).toEqual({ datasetEpoch: 'e1', schemaVersion: 1, streamId: ctx!.streamId });
    const bootReq = requests.find(r => r.url.endsWith('/v1/site-data/bootstrap'));
    expect(bootReq!.body).toBe(''); // Go: body-must-be-empty
    expect(await dbApi.getSiteDataCursor(ENDPOINT, 'transport')).toBe('0');
    // 零页 bootstrap 后本轮继续拉一页空 changes（追平证明，D11）。
    expect(summary.pull).toEqual({ bootstrapPages: 0, pullPages: 1, saved: 0, opaque: 0 });
    const rows = await dbApi.listSiteDataProducerStreamsByPartition(ENDPOINT, siteDataPartitionId(ENDPOINT));
    expect(rows.map(r => r.streamId)).toEqual([ctx!.streamId]);
    const cached = await chrome.storage.local.get('site_data_runtime_cache_v1');
    expect(Object.values(cached['site_data_runtime_cache_v1'] as Record<string, { instanceId: string }>)[0].instanceId).toBe('default'); // 缓存保留服务端原值，绕行只发生在 endpoint 派生
  });

/**
 * 冷窗口丢弃的补做（工单 2026-11-25-ticket-site-data-cold-window-drop §5 后半）：
 * 周期在身份确认之后调用登记的补做实现，让窗口里丢掉的标记按当前真值补上；
 * 补做是旁路——它出错绝不能把周期本身带崩。
 */
describe('siteDataRuntime 补做冷窗口丢弃', () => {
  it('登记了补做实现：周期调用它并把条数带进 summary', async () => {
    const flush = vi.fn(async () => 3);
    runtime.registerSiteDataReplayFlush(flush);
    try {
      const summary = await cycle();
      expect(summary.skipped).toBeNull();
      expect(flush).toHaveBeenCalledTimes(1);
      expect(summary.replayed).toBe(3);
    } finally {
      runtime.registerSiteDataReplayFlush(null);
    }
  });

  it('补做实现抛错：summary.replayed=-1，周期其余部分照常', async () => {
    runtime.registerSiteDataReplayFlush(async () => { throw new Error('replay-boom'); });
    try {
      const summary = await cycle();
      expect(summary.replayed).toBe(-1);
      expect(summary.pull).toEqual({ bootstrapPages: 0, pullPages: 1, saved: 0, opaque: 0 });
    } finally {
      runtime.registerSiteDataReplayFlush(null);
    }
  });

  it('没登记实现时不报错（replayed=null）', async () => {
    const summary = await cycle();
    expect(summary.replayed).toBeNull();
  });
});

  it('同步周期清掉失效服务端身份留下的滞留待发（工单 outbox-stranding）', async () => {
    const stale: SiteDataCloudEndpoint = { ...ENDPOINT, canonicalCloudUrl: 'https://old.test' };
    await dbApi.ensureSiteDataPartition(stale);
    await dbApi.enqueueSiteDataAction(stale, { actionId: 'stale-1', kind: 'normal', requestJson: '{}', sizeBytes: 2 });
    expect(await dbApi.listSiteDataActions(stale)).toHaveLength(1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const summary = await cycle();

    expect(summary.skipped).toBeNull();
    // 旧身份整份消失，当前身份只剩自己
    expect(await dbApi.listSiteDataActions(stale)).toHaveLength(0);
    expect((await dbApi.listSiteDataEndpoints()).map(r => r.accountId)).toEqual(['42']);
    expect(warn.mock.calls.some(call => String(call[0]).includes('清理失效服务端身份的本地状态'))).toBe(true);
    warn.mockRestore();
    // 同一次清理必须落一条界面可见的摘要，且只带主机名与条数
    expect(recordPurgeNotice).toHaveBeenCalledTimes(1);
    expect(recordPurgeNotice).toHaveBeenCalledWith(expect.objectContaining({
      removedEndpoints: 1,
      strandedPending: 1,
      staleHosts: ['old.test'],
    }));
  });

  it('没有失效身份状态时不落清理摘要', async () => {
    await cycle();
    expect(recordPurgeNotice).not.toHaveBeenCalled();
    // 再跑一轮（当前身份已就位）仍不该落
    await cycle();
    expect(recordPurgeNotice).not.toHaveBeenCalled();
  });

  it('第二周期命中 capabilities 缓存：不再 GET capabilities', async () => {
    await cycle();
    requests.length = 0;
    await cycle();
    expect(requests.some(r => r.url.includes('/capabilities'))).toBe(false);
    expect(requests.some(r => r.url.endsWith('/streams'))).toBe(true); // stream 注册每周期幂等回放
  });

  /**
   * 本地历史回填的收尾补做（localBackupBackfill.flushSiteDataAfterBackfill）直接复用这条互斥：
   * 「已有周期在飞就不再另起一轮」不是它自己判的，而是这里兜住的，故把它钉成用例。
   */
  it('周期在飞：重复触发复用同一个 Promise，只跑一轮拉取', async () => {
    const first = runtime.runSiteDataSyncCycle();
    const second = runtime.runSiteDataSyncCycle();
    expect(second).toBe(first); // 在飞即复用同一 Promise，不排队第二轮
    await Promise.all([first, second]);
    const pullRounds = requests.filter(r => r.url.includes('/v1/site-data/changes')).length;
    expect(pullRounds, '并发触发只该有一轮 changes 拉取').toBe(1);
  });

  it('changes 增量：adapted save 落库 + 游标推进；未适配站点走 opaque', async () => {
    const slot = ['field', 1, ['site', 1, 'javdb', 'movie', 'ABC'], 'title', 'und'];
    const unknownSlot = ['field', 1, ['site', 1, 'someapi', 'movie', 'X'], 'title', 'und'];
    boxes.fetch.handler = async (method, url, body) => {
      const d = defaultHandler(method, url, body);
      if (url.includes('/changes')) {
        const req = new URL(url).searchParams.get('cursor') ?? '0';
        if (req !== '0') return { status: 200, json: { schemaVersion: 1, datasetEpoch: 'e1', epoch: 'e1', cursor: req, nextCursor: req, changes: [] } };
        return { status: 200, json: { schemaVersion: 1, datasetEpoch: 'e1', epoch: 'e1', cursor: '0', nextCursor: '2', changes: [
          { changeSeq: 1, records: [{ kind: 'source-head', key: ['source-head', 1, '0123456789abcdef0123456789abcdef', slot], revision: 1, deleted: false, payload: { latestObservation: 'a'.repeat(64), lastCompleteObservation: null, sampleSeq: 1 } }] },
          { changeSeq: 2, records: [{ kind: 'source-head', key: ['source-head', 1, 'ffffffffffffffffffffffffffffffff', unknownSlot], revision: 1, deleted: false, payload: { latestObservation: 'b'.repeat(64), lastCompleteObservation: null, sampleSeq: 1 } }] },
        ] } };
      }
      return d;
    };
    const summary = await cycle();
    expect(summary.pull!.saved).toBe(1);
    expect(summary.pull!.opaque).toBe(1);
    expect(await dbApi.getSiteDataCursor(ENDPOINT, 'transport')).toBe('2');
    const opaqueRows = await dbApi.listSiteDataOpaque(ENDPOINT);
    expect(opaqueRows).toHaveLength(1);
    expect(opaqueRows[0].record.siteId).toBe('someapi');
  });

  it('outbox flush：acked 记录落库、receipt 持久、outbox 清空', async () => {
    await cycle();
    const sender = runtime.getSiteDataSenderForWrite()!;
    const { actionId } = await sender.enqueueAction([{ op: 'ensure-anchor', subject: ['site', 1, 'javdb', 'movie', 'ABC'] }], []);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(1);
    const summary = await cycle();
    expect(summary.sent).toEqual({ acked: 1, terminal: 0, retryable: 0, authBlocked: false });
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
    expect(await dbApi.getSiteDataReceipt(ENDPOINT, actionId)).toBeTruthy();
  });

  it('409 registry-changed：retryable 保留待发（生产注册表缺位时的母本语义）', async () => {
    await cycle();
    const ctx = runtime.peekSiteDataRuntimeContext()!;
    const sender = runtime.getSiteDataSenderForWrite()!;
    const value = { text: 'x' } as JcsValue;
    await sender.enqueueObserve({
      streamId: ctx.streamId!, sourceSlot: ['field', 1, ['site', 1, 'javdb', 'movie', 'ABC'], 'title', 'und'],
      coverage: 'complete', value, valueFingerprint: valueFingerprint(value), validationVersion: 1,
      evidence: { kind: 'detail-field', profile: 'javdb' }, observedAt: 1700000000000, capabilities: ctx.capabilities,
    });
    boxes.fetch.handler = async (method, url, body) => {
      if (url.endsWith('/transactions')) return { status: 409, json: { message: 'site-data-registry-changed', details: { reason: 'unregistered-profile' } } };
      return defaultHandler(method, url, body);
    };
    const summary = await cycle();
    expect(summary.sent!.retryable).toBe(1);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(1); // 待发保留，注册落地后自动重放
  });

  it('terminal 409 action-id-reused：回执落库并移除待发', async () => {
    await cycle();
    const sender = runtime.getSiteDataSenderForWrite()!;
    await sender.enqueueAction([{ op: 'ensure-anchor', subject: ['site', 1, 'javdb', 'movie', 'ABC'] }], []);
    boxes.fetch.handler = async (method, url, body) => {
      if (url.endsWith('/transactions')) return { status: 409, json: { message: 'site-data-action-id-reused' } };
      return defaultHandler(method, url, body);
    };
    const summary = await cycle();
    expect(summary.sent!.terminal).toBe(1);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });

  it('streams 409（异设备占用）：streamId=null observe 挂起，state op 不受影响', async () => {
    boxes.fetch.handler = async (method, url, body) => {
      if (url.endsWith('/streams')) return { status: 409, json: { message: 'site-data-revision-conflict', details: { reason: 'stream-owned-by-other-device' } } };
      return defaultHandler(method, url, body);
    };
    const summary = await cycle();
    expect(summary.streamId).toBeNull();
    expect(runtime.peekSiteDataRuntimeContext()!.streamId).toBeNull();
    const sender = runtime.getSiteDataSenderForWrite()!;
    await sender.enqueueAction([{ op: 'ensure-anchor', subject: ['site', 1, 'javdb', 'movie', 'ABC'] }], []);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(1);
  });

  it('changes 401：pullError=auth 并触发 recoverCloudAuthSession', async () => {
    await dbApi.setSiteDataCursor(ENDPOINT, 'transport', '5');
    boxes.fetch.handler = async (method, url, body) => {
      if (url.includes('/changes')) return { status: 401, json: { message: 'site-data-auth-failed' } };
      return defaultHandler(method, url, body);
    };
    const summary = await cycle();
    expect(summary.pullError).toBe('auth');
    expect((boxes.recover as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('site-data-sync');
  });
});

describe('siteData 周期末尾的丢弃聚合留痕', () => {
  it('有丢弃时打一条 WARN 并清零；下一周期不再重复播报', async () => {
    dropCounters.resetSiteDataDrops();
    dropCounters.recordSiteDataDrop('no-context', 2);
    dropCounters.recordSiteDataDrop('no-stream');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const summary = await cycle();

    expect(summary.skipped).toBeNull();
    const hits = warn.mock.calls.filter(call => String(call[0]).includes('待上云变更'));
    expect(hits).toHaveLength(1);
    expect(String(hits[0][0])).toContain('丢弃 3 条待上云变更: no-context=2 no-stream=1');
    expect(dropCounters.peekSiteDataDrops().total).toBe(0); // 取走即清零（本上下文视角）
    expect((await dropCounters.peekSiteDataDropsShared()).total).toBe(0); // 共享存储也清了（否则下一轮会重播）

    warn.mockClear();
    await cycle();
    expect(warn.mock.calls.filter(call => String(call[0]).includes('待上云变更'))).toHaveLength(0);
    warn.mockRestore();
    dropCounters.resetSiteDataDrops();
  });
});
