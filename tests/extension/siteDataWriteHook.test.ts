/**
 * @file siteDataWriteHook.test.ts
 * @description P7b 第 2 步写钩子测试：三个本地写点入队映射（假 IDB + mock runtime context +
 * 真 SiteDataMutationSender/真 siteDataDatabase），断言 set-discovery-state 与 observe 的
 * op 字面、键形态（Go keys.go 逐字）、locale 归一、code 能力位矩阵、fire-and-forget 语义。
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
vi.mock('idb', () => ({
  openDB: (dbName: string, version: number, config: unknown) => h.openDB(dbName, version, config as never),
}));

// runtime context 受控注入（sender 用真实现 + 内存 transport）。
const runtimeBox = vi.hoisted(() => ({ current: null as unknown, sender: null as unknown, warm: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../../apps/extension/src/features/siteData/siteDataRuntime', () => ({
  peekSiteDataRuntimeContext: () => runtimeBox.current,
  getSiteDataSenderForWrite: () => runtimeBox.sender,
  warmSiteDataRuntime: (reason: string) => runtimeBox.warm(reason),
  registerSiteDataReplayFlush: () => { /* 本文件不测装配口 */ },
}));

const { valueFingerprint, proofFingerprint } = await import('@javdb/sync-protocol');
const { SiteDataMutationSender } = await import('../../apps/extension/src/features/siteData/siteDataMutation');
const hook = await import('../../apps/extension/src/features/siteData/siteDataWriteHook');
const counters = await import('../../apps/extension/src/features/siteData/siteDataDropCounters');
const dbApi = await import('../../apps/extension/src/platform/storage/siteDataDatabase');
import type { SiteDataCloudEndpoint } from '../../apps/extension/src/shared/protocols/siteDataPartition';

const ENDPOINT: SiteDataCloudEndpoint = {
  canonicalCloudUrl: 'https://cloud.test', instanceId: '1', accountId: '42',
  schemaVersion: 1, datasetEpoch: 'e1', deviceId: 'dev-1',
};
const STREAM_ID = '0123456789abcdef0123456789abcdef';

function memoryTransport() {
  return { postTransactions: async () => ({ status: 599, bodyBytes: new Uint8Array() }) }; // 测试不 pump，仅占位。
}

function setContext(capabilities: string[], streamId: string | null = STREAM_ID) {
  runtimeBox.current = { endpoint: ENDPOINT, capabilities, streamId, updatedAt: Date.now() };
  runtimeBox.sender = new SiteDataMutationSender(ENDPOINT, memoryTransport(), {});
}

async function queuedOps(): Promise<Record<string, unknown>[]> {
  const actions = await dbApi.listSiteDataActions(ENDPOINT, {});
  return actions.flatMap(a => (JSON.parse(a.requestJson) as { operations: Record<string, unknown>[] }).operations);
}

const REF = { siteId: 'javdb', kind: 'movie' as const, externalId: 'ABC123' };
function movieRecord(status: string): Record<string, unknown> {
  return { key: JSON.stringify([REF.siteId, REF.kind, REF.externalId]), schemaVersion: 1, ref: REF, status, updatedAt: 1, bindingRevision: 0 };
}

beforeEach(async () => {
  await dbApi.closeSiteDataDatabase(); // 释放模块级连接，配合 clearAll 实现用例隔离。
  h.clearAll();
  await dbApi.ensureSiteDataPartition(ENDPOINT);
});

describe('siteDataLocaleFromHint（协议 locale 闭集归一，Go keys.go localeSet 逐字）', () => {
  it.each([
    ['und', 'und'], ['', 'und'], ['zh-Hant', 'zh-Hant'], ['zh-TW', 'zh-Hant'], ['zh-HK', 'zh-Hant'],
    ['zh-CN', 'zh-Hans'], ['ja-JP', 'ja'], ['en', 'en'], ['ko-KR', 'ko'], ['fr-FR', 'und'],
  ])('%s → %s', (hint, want) => { expect(hook.siteDataLocaleFromHint(hint)).toBe(want); });
});

describe('noteSiteMovieStateChange → set-discovery-state(read)', () => {
  it('无 runtime context 静默跳过', async () => {
    runtimeBox.current = null; runtimeBox.sender = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });
  it('进入 viewed 入队 value=true baseRevision=0（本地无记录）', async () => {
    setContext(['identity-proof-facts/1']);
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    const ops = await queuedOps();
    expect(ops).toEqual([{
      op: 'set-discovery-state',
      workKey: ['work', 1, ['site', 1, 'javdb', 'movie', 'ABC123']],
      dimension: 'read', value: true, baseRevision: 0,
    }]);
  });
  it('离开 viewed 入队 value=false；viewed→viewed 不新增', async () => {
    setContext([]);
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('viewed') as never, next: movieRecord('want') as never });
    let ops = await queuedOps();
    expect(ops[0]).toMatchObject({ dimension: 'read', value: false });
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('viewed') as never, next: movieRecord('viewed') as never });
    ops = await queuedOps();
    expect(ops).toHaveLength(1);
  });
});

describe('noteAutomaticGroupTransitions（快照逐成员跃迁，16 op 分块）', () => {
  it('两成员一进一平→仅变化的入队', async () => {
    setContext([]);
    const refB = { siteId: 'javbus', kind: 'movie' as const, externalId: 'X-1' };
    const current = {
      members: [
        { ref: REF, state: movieRecord('browsed') as never },
        { ref: refB, state: movieRecord('viewed') as never },
      ],
      heads: [],
    };
    const next = [movieRecord('viewed') as never, movieRecord('viewed') as never];
    await hook.noteAutomaticGroupTransitions(REF, next, current as never);
    const ops = await queuedOps();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      op: 'set-discovery-state', value: true,
      workKey: ['work', 1, ['site', 1, 'javdb', 'movie', 'ABC123']],
    });
  });
});

describe('noteSourceHeadCaptured → observe 映射矩阵', () => {
  const head = (fields: Record<string, unknown>, opts?: { localeHint?: string; identity?: unknown; siteId?: string }) => ({
    key: 'k', schemaVersion: 1, revision: 3, observedAt: 1700000000000, signature: 's',
    ref: { ...REF, ...(opts?.siteId ? { siteId: opts.siteId } : {}) },
    sourceUrl: 'https://www.javdb.com/videos/abc123/', localeHint: opts?.localeHint ?? 'zh-TW',
    fields, ...(opts?.identity ? { identity: opts.identity } : {}),
  });

  it('无 streamId：observe 挂起不入队', async () => {
    setContext(['identity-proof-facts/1'], null);
    await hook.noteSourceHeadCaptured(head({ title: { value: '标题', coverage: 'complete' } }) as never);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });

  it('title(zh-TW)→slot locale zh-Hant；无 proof/facts；指纹逐字=valueFingerprint(value)', async () => {
    setContext([]);
    await hook.noteSourceHeadCaptured(head({ title: { value: '标题', coverage: 'complete' } }) as never);
    const ops = await queuedOps();
    expect(ops).toHaveLength(1);
    const op = ops[0] as Record<string, never>;
    expect(op['op']).toBe('observe');
    expect(op['streamId']).toBe(STREAM_ID);
    expect(op['sourceSlot']).toEqual(['field', 1, ['site', 1, 'javdb', 'movie', 'ABC123'], 'title', 'zh-Hant']);
    const candidate = op['candidate'] as Record<string, unknown>;
    expect(candidate['value']).toEqual({ text: '标题' });
    expect(candidate['valueFingerprint']).toBe(valueFingerprint({ text: '标题' } as never));
    expect(candidate['evidence']).toEqual({ kind: 'detail-field', profile: 'javdb' });
    expect(candidate['validationVersion']).toBe(1);
    expect('proofFingerprint' in candidate).toBe(false);
    expect(op['sampleSeq']).toBe(1);
    expect(op['previousObservationId']).toBeNull();
    expect(op['participationRevision']).toBe(0);
    expect(op['observedAt']).toBe(1700000000000);
  });

  it('coverUrl→coverImage；value={url} 包装 coverage=complete', async () => {
    setContext([]);
    await hook.noteSourceHeadCaptured(head({ coverUrl: { value: 'https://www.javdb.com/covers/a.jpg', coverage: 'complete' } }) as never);
    const op = (await queuedOps())[0] as Record<string, never>;
    expect(op['sourceSlot']).toEqual(['field', 1, ['site', 1, 'javdb', 'movie', 'ABC123'], 'coverImage', 'zh-Hant']);
    expect((op['candidate'] as { coverage: string }).coverage).toBe('complete');
    expect((op['candidate'] as { value: unknown }).value).toEqual({ url: 'https://www.javdb.com/covers/a.jpg' });
  });

  it('非 code 字段 partial：引擎壳 v1 必拒（缺陷⑨），跳过不入队', async () => {
    setContext([]);
    await hook.noteSourceHeadCaptured(head({ title: { value: 'p', coverage: 'partial' } }) as never);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });

  it('code complete+能力位在场：slot und、facts 发显式 none（不再发空数组）、proof 逐字；缺能力位跳过 code', async () => {
    setContext(['identity-proof-facts/1']);
    const codeHead = head({ code: { value: 'ABC-123', coverage: 'complete' }, identity: undefined }, { identity: { scheme: 'javdb', code: 'ABC-123', facts: [] } });
    await hook.noteSourceHeadCaptured(codeHead as never);
    const op = (await queuedOps())[0] as Record<string, never>;
    expect(op['sourceSlot']).toEqual(['field', 1, ['site', 1, 'javdb', 'movie', 'ABC123'], 'code', 'und']);
    const candidate = op['candidate'] as Record<string, unknown>;
    expect(candidate['value']).toEqual({ raw: 'ABC-123', normalized: 'ABC-123', scheme: 'javdb' });
    // 口径 2：读不到版别证据要显式发 none，空数组在云端永远 unknown。
    expect(candidate['evidence']).toEqual({
      kind: 'detail-field', profile: 'javdb', identityFacts: [['javdb.edition', 'none']],
    });
    expect(candidate['proofFingerprint']).toBe(proofFingerprint(op['sourceSlot'] as JcsValue[], [['javdb.edition', 'none']]));
    await dbApi.closeSiteDataDatabase(); h.clearAll(); await dbApi.ensureSiteDataPartition(ENDPOINT);
    setContext([]); // 能力位缺失：code 必 422，跳过；同 head 的 title 仍入队。
    const mixed = head({ code: { value: 'ABC-123', coverage: 'complete' }, title: { value: 'T', coverage: 'complete' } }, { identity: { scheme: 'javdb', code: 'ABC-123', facts: [] } });
    await hook.noteSourceHeadCaptured(mixed as never);
    const ops = await queuedOps();
    expect(ops).toHaveLength(1);
    expect(((ops[0] as Record<string, never>)['sourceSlot'] as string[])[3]).toBe('title');
  });

  // 采集层真读到版别事实时原样发出（口径 2 的正面一半）：profile 名 = siteId，
  // factId 与取值与向量登记逐字一致，proof 覆盖的是发出去的那份事实。
  it.each([
    ['javbus', 'javbus.uc', '1'],
    ['missav', 'missav.edition', 'uncensored'],
  ] as const)('%s 采到版别事实：evidence/proof 都按这份事实算', async (siteId, factId, value) => {
    setContext(['identity-proof-facts/1']);
    await hook.noteSourceHeadCaptured(head(
      { code: { value: 'ABC-123', coverage: 'complete' } },
      { siteId, identity: { scheme: 'av-catalog', code: 'ABC-123', facts: [{ name: factId, value }] } },
    ) as never);
    const op = (await queuedOps())[0] as Record<string, never>;
    const candidate = op['candidate'] as Record<string, unknown>;
    expect(candidate['evidence']).toEqual({ kind: 'detail-field', profile: siteId, identityFacts: [[factId, value]] });
    expect(candidate['proofFingerprint']).toBe(proofFingerprint(op['sourceSlot'] as JcsValue[], [[factId, value]]));
  });

  it('采不到事实的站点也发 1 项 none，绝不发空数组（同 seq 换正文会撞 fork，见云端用例）', async () => {
    setContext(['identity-proof-facts/1']);
    await hook.noteSourceHeadCaptured(head(
      { code: { value: 'ABC-123', coverage: 'complete' } },
      { siteId: 'javbus', identity: { scheme: 'av-catalog', code: 'ABC-123', facts: [] } },
    ) as never);
    const op = (await queuedOps())[0] as Record<string, never>;
    const candidate = op['candidate'] as Record<string, unknown>;
    const facts = (candidate['evidence'] as { identityFacts: [string, string][] }).identityFacts;
    expect(facts).toHaveLength(1);
    expect(facts[0]).toEqual(['javbus.uc', 'none']);
  });

  it('code coverage=partial：服务端首版必拒，跳过', async () => {
    setContext(['identity-proof-facts/1']);
    await hook.noteSourceHeadCaptured(head({ code: { value: 'C', coverage: 'partial' } }) as never);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });

  it('actors 实体→[{siteRef,displayName}] typedValue 形状', async () => {
    setContext([]);
    const actors = [{ ref: { siteId: 'javdb', kind: 'actor', externalId: 'a1' }, name: '演员', url: 'https://www.javdb.com/actors/a1/' }];
    await hook.noteSourceHeadCaptured(head({ actors: { value: actors, coverage: 'complete' } }) as never);
    const op = (await queuedOps())[0] as Record<string, never>;
    const value = (op['candidate'] as { value: { items: unknown[] } }).value;
    expect(value).toEqual({ items: [{ siteRef: ['site', 1, 'javdb', 'actor', 'a1'], displayName: '演员' }] });
  });

  it('同值重捕获去重（队尾 signature noop）', async () => {
    setContext([]);
    const fields = { title: { value: 'same', coverage: 'complete' } };
    await hook.noteSourceHeadCaptured(head(fields) as never);
    await hook.noteSourceHeadCaptured({ ...head(fields), revision: 4 } as never);
    expect(await queuedOps()).toHaveLength(1);
  });
});

describe('siteData 写钩子丢弃计数（工单 2026-11-25-ticket-site-data-write-hook-silent-drop）', () => {
  beforeEach(() => { counters.resetSiteDataDrops(); });

  it('无 runtime context：记 no-context，聚合文本不含番号与站点标识', async () => {
    runtimeBox.current = null; runtimeBox.sender = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    const snap = counters.peekSiteDataDrops();
    expect(snap.byReason['no-context']).toBe(1);
    // 计数只解决「看得见」，还得顺手把上下文焐起来，否则用户接着点还是丢。
    expect(runtimeBox.warm).toHaveBeenCalledTimes(1);
    expect(runtimeBox.warm).toHaveBeenCalledWith('write-miss');
    expect(snap.total).toBe(1);
    const text = counters.formatSiteDataDrops(snap);
    expect(text).toContain('丢弃 1 条待上云变更: no-context=1');
    expect(text).not.toContain('ABC123');
    expect(text).not.toContain('javdb');
  });

  it('非 movie 引用：记 kind-not-movie 并且不入队', async () => {
    setContext([]);
    const actorRef = { siteId: 'javdb', kind: 'actor' as const, externalId: 'ABC123' };
    await hook.noteSiteMovieStateChange({ ref: actorRef as never, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    expect(counters.peekSiteDataDrops().byReason['kind-not-movie']).toBe(1);
    expect(await dbApi.listSiteDataActions(ENDPOINT, {})).toHaveLength(0);
  });

  it('sender 缺失（ctx 已在）：记 no-sender', async () => {
    runtimeBox.current = { endpoint: ENDPOINT, capabilities: [], streamId: STREAM_ID, updatedAt: Date.now() };
    runtimeBox.sender = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    expect(counters.peekSiteDataDrops().byReason['no-sender']).toBe(1);
  });

  it('入队抛错：记 enqueue-threw 并原样上抛（吞异常仍是调用方的 fire-and-forget 责任）', async () => {
    runtimeBox.current = { endpoint: ENDPOINT, capabilities: [], streamId: STREAM_ID, updatedAt: Date.now() };
    runtimeBox.sender = { enqueueAction: async () => { throw new Error('outbox-boom'); } };
    await expect(hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never }))
      .rejects.toThrow('outbox-boom');
    expect(counters.peekSiteDataDrops().byReason['enqueue-threw']).toBe(1);
  });

  it('同值重写不计丢弃（按设计不入队 ≠ 丢了）', async () => {
    setContext([]);
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('viewed') as never, next: movieRecord('viewed') as never });
    expect(counters.peekSiteDataDrops().total).toBe(0);
    expect(counters.formatSiteDataDrops(counters.peekSiteDataDrops())).toBe('');
  });

  it('自动组快照：非 movie 成员逐个计数，sender 缺失时按 op 数计数', async () => {
    setContext([]);
    const actorRef = { siteId: 'javdb', kind: 'actor' as const, externalId: 'A-2' };
    const current = {
      members: [
        { ref: REF, state: movieRecord('browsed') as never },
        { ref: actorRef, state: movieRecord('browsed') as never },
      ],
      heads: [],
    };
    const next = [movieRecord('viewed') as never, movieRecord('viewed') as never];
    await hook.noteAutomaticGroupTransitions(REF, next, current as never);
    expect(counters.peekSiteDataDrops().byReason['kind-not-movie']).toBe(1);

    counters.resetSiteDataDrops();
    runtimeBox.current = { endpoint: ENDPOINT, capabilities: [], streamId: STREAM_ID, updatedAt: Date.now() };
    runtimeBox.sender = null;
    await hook.noteAutomaticGroupTransitions(REF, next, current as never);
    expect(counters.peekSiteDataDrops().byReason['no-sender']).toBe(1); // 只有 movie 那条 op 需要上云
  });

  it('source capture 无 streamId：记 no-stream；返回口径不变', async () => {
    setContext(['identity-proof-facts/1'], null);
    const result = await hook.noteSourceHeadCaptured({
      key: 'k', schemaVersion: 1, revision: 3, observedAt: 1700000000000, signature: 's',
      ref: REF, sourceUrl: 'https://www.javdb.com/videos/abc123/', localeHint: 'zh-TW',
      fields: { title: { value: '标题', coverage: 'complete' } },
    } as never);
    expect(result).toBe('skipped-no-stream');
    expect(counters.peekSiteDataDrops().byReason['no-stream']).toBe(1);
  });

  it('takeSiteDataDrops 取走即清零（周期末尾只打一条，不重复播报）', async () => {
    runtimeBox.current = null; runtimeBox.sender = null;
    await hook.noteSiteMovieStateChange({ ref: REF, previous: movieRecord('browsed') as never, next: movieRecord('viewed') as never });
    const first = await counters.takeSiteDataDrops();
    expect(first.total).toBe(1);
    expect((await counters.takeSiteDataDrops()).total).toBe(0);
  });
});
