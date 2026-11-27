/**
 * @file siteMovieEntityApply.test.ts
 * @description 3b：下行 applyOne case 'site_movie'＝整行覆盖、本地 LWW 自卫、墓碑删行、legacy/脏形状 WARN 丢弃、防回声回环
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';

const spies = vi.hoisted(() => ({
  readSiteMovie: vi.fn(async (_ref: unknown) => undefined as unknown),
  updateSiteMovie: vi.fn(async (_ref: unknown, mutate: (p: SiteMovieRecord | undefined) => SiteMovieRecord) => mutate(undefined)),
  deleteSiteMovieRow: vi.fn(async (_ref: unknown, _options?: unknown) => true),
  enqueuePersistentLog: vi.fn(),
}));

vi.mock('../../apps/extension/src/platform/storage/siteMovieStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/siteMovieStore')>();
  return { ...actual, ...spies };
});
vi.mock('../../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: spies.enqueuePersistentLog,
}));

const ref: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABCDEF-123' };
const id = siteMovieKey(ref);
const CODE = 'ABCDEF-123';

function payloadRow(overrides: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  return {
    key: id,
    schemaVersion: 2,
    ref,
    status: 'viewed',
    updatedAt: 200,
    bindingRevision: 4,
    title: '远端标题',
    ...overrides,
  } as SiteMovieRecord;
}

function entity(overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: 'site_movie',
    revision: 1,
    updatedAt: 200,
    payload: payloadRow(),
    ...overrides,
  } as never;
}

async function apply(e: ReturnType<typeof entity>) {
  const store = await importStore();
  await store.applyRemote([e]);
}

/** 日志中心同款脱敏尺形态（11-24 实测）：data 里任何番号形都不得出现。 */
const LOG_CODE_RE = /\b[A-Za-z]{2,7}-?\d{2,7}\b/;
function expectWarnEntryNoCode(entry: { message: string; data: Record<string, unknown> }) {
  const raw = JSON.stringify(entry);
  expect(raw).not.toMatch(LOG_CODE_RE);
  expect(entry.data.id).toBeUndefined();
  expect(entry.data.payload).toBeUndefined();
}

async function importStore() {
  const mod = await import('../../apps/extension/src/features/cloudSync/extensionEntityStore');
  return mod.createExtensionEntityStore();
}

describe('applyOne site_movie（下行落笔）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spies.readSiteMovie.mockResolvedValue(undefined);
    spies.deleteSiteMovieRow.mockResolvedValue(true);
  });

  it('尺子自检：测试番号必须被日志中心尺命中（防断言空跑）', () => {
    expect(JSON.stringify(entity())).toMatch(LOG_CODE_RE);
  });

  it('整行覆盖写入且 skipCloudEnqueue=true（防回声回环），不发 WARN', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ status: 'browsed', updatedAt: 100, title: '本地旧标题' }));
    await apply(entity());
    expect(spies.readSiteMovie).toHaveBeenCalledWith(ref);
    expect(spies.updateSiteMovie).toHaveBeenCalledTimes(1);
    const [gotRef, mutate, options] = spies.updateSiteMovie.mock.calls[0];
    expect(gotRef).toEqual(ref);
    // 下行回声必须同时抑制两条上行出口（站点数据钩子漏抑制会在真机造成重复计数）
    expect(options).toEqual({ skipCloudEnqueue: true, skipSiteDataHook: true });
    // mutate 对旧本地行做整条替换（非合并）：title/status 全部取 payload 值
    const next = mutate(payloadRow({ status: 'browsed', updatedAt: 100, title: '本地旧标题' }));
    expect(next.status).toBe('viewed');
    expect(next.title).toBe('远端标题');
    expect(spies.enqueuePersistentLog).not.toHaveBeenCalled();
  });

  it('ref/key 以实体 id 为准（防 payload 漂移）', async () => {
    await apply(entity({ payload: payloadRow({ ref: { siteId: 'other', kind: 'movie', externalId: 'x' }, key: 'garbage' }) }));
    // key 校验不过＝丢弃：这里 payload.key 已篡改 → 不一致 WARN，不写库
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog).toHaveBeenCalledTimes(1);
    expect(spies.enqueuePersistentLog.mock.calls[0][0].data.reason).toBe('key-mismatch');
    expectWarnEntryNoCode(spies.enqueuePersistentLog.mock.calls[0][0]);
  });

  it('LWW 自卫：incoming 更旧不覆盖本地新值', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ updatedAt: 500 }));
    await apply(entity({ updatedAt: 200 }));
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog).not.toHaveBeenCalled();
  });

  it('平手 incoming 胜（与服务端裁决一致）', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ updatedAt: 200 }));
    await apply(entity({ updatedAt: 200 }));
    expect(spies.updateSiteMovie).toHaveBeenCalledTimes(1);
  });

  it('incoming 更新则覆盖', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ updatedAt: 100 }));
    await apply(entity({ updatedAt: 900, payload: payloadRow({ updatedAt: 900 }) }));
    expect(spies.updateSiteMovie).toHaveBeenCalledTimes(1);
  });

  it('legacyRecordId payload＝忽略不写＋一条 WARN（契约5）', async () => {
    await apply(entity({ payload: payloadRow({ legacyRecordId: 'ABC-1', inheritedAt: 1 }) }));
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.deleteSiteMovieRow).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog).toHaveBeenCalledTimes(1);
    const entry = spies.enqueuePersistentLog.mock.calls[0][0];
    expect(entry.level).toBe('WARN');
    expect(entry.message).toContain('site_movie 下行丢弃');
    expect(entry.data.reason).toBe('legacy-row');
    expectWarnEntryNoCode(entry);
  });

  it('payload 缺 status＝形状无效 WARN 丢弃', async () => {
    await apply(entity({ payload: { key: id } }));
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog.mock.calls[0][0].data.reason).toBe('payload-shape');
    expectWarnEntryNoCode(spies.enqueuePersistentLog.mock.calls[0][0]);
  });

  it('id 非法＝WARN 丢弃且不读库', async () => {
    await apply(entity({ id: 'ABC-123' }));
    expect(spies.readSiteMovie).not.toHaveBeenCalled();
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog.mock.calls[0][0].data.reason).toBe('id-invalid');
    expectWarnEntryNoCode(spies.enqueuePersistentLog.mock.calls[0][0]);
  });

  it('墓碑＝物理删行＋skipCloudEnqueue，不发丢弃 WARN（无本地行也删=幂等）', async () => {
    await apply(entity({ deletedAt: 300, updatedAt: 300, payload: null }));
    expect(spies.deleteSiteMovieRow).toHaveBeenCalledWith(ref, { skipCloudEnqueue: true });
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog).not.toHaveBeenCalled();
  });

  it('云墓碑压戳（11-24 裁决）：更旧墓碑也删本地更新行并留痕 WARN（只带时间戳）', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ updatedAt: 500 }));
    await apply(entity({ deletedAt: 300, updatedAt: 300, payload: null }));
    expect(spies.deleteSiteMovieRow).toHaveBeenCalledWith(ref, { skipCloudEnqueue: true });
    expect(spies.updateSiteMovie).not.toHaveBeenCalled();
    expect(spies.enqueuePersistentLog).toHaveBeenCalledTimes(1);
    const entry = spies.enqueuePersistentLog.mock.calls[0][0];
    expect(entry.level).toBe('WARN');
    expect(entry.message).toContain('墓碑掩埋');
    expect(entry.data).toEqual({ type: 'site_movie', localTs: 500, incomingTs: 300, deletedAt: 300 });
    // 隐私面：与丢弃 WARN 走同一个断言 helper（日志中心尺形态）
    expectWarnEntryNoCode(entry);
  });

  it('无本地行＝墓碑删为幂等 no-op，不出 WARN', async () => {
    spies.readSiteMovie.mockResolvedValue(undefined);
    await apply(entity({ deletedAt: 300, updatedAt: 300, payload: null }));
    expect(spies.deleteSiteMovieRow).toHaveBeenCalledTimes(1);
    expect(spies.enqueuePersistentLog).not.toHaveBeenCalled();
  });

  it('墓碑平手＝incoming 胜（删）', async () => {
    spies.readSiteMovie.mockResolvedValue(payloadRow({ updatedAt: 300 }));
    await apply(entity({ deletedAt: 300, updatedAt: 300, payload: null }));
    expect(spies.deleteSiteMovieRow).toHaveBeenCalledTimes(1);
  });

  it('同一实体二次下行不产生额外入队面副作用（幂等重放）', async () => {
    await apply(entity());
    await apply(entity());
    expect(spies.updateSiteMovie).toHaveBeenCalledTimes(2); // 各次都只落一次库写，无 enqueue 二次调用（store 已 mock，回环在真实层由 skipCloudEnqueue 阻断）
    expect(spies.enqueuePersistentLog).not.toHaveBeenCalled();
  });
});
