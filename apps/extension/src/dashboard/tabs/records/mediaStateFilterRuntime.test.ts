/**
 * @file mediaStateFilterRuntime.test.ts
 * @description records 媒体库状态筛选运行时（10-27 pin）：缓存键第三失效维度
 * （人工钉住指纹）——仅编辑保存改 override 不动索引/服务器时也能触发重算。
 * 12-04 追加两块：翻页取数那批行的命中现算（getHitsForRecords / ready），
 * 以及「只改服务器配置、没有别的写入」也必须重算命中集。
 * @module apps/extension/src/dashboard/tabs/records
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type StorageChangeListener = (
  changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
  areaName: string,
) => void;

const { stateMock, chromeMock, loadDrive115Mock, fireStorageChange } = vi.hoisted(() => {
  const listeners = new Set<StorageChangeListener>();
  const chromeMock = {
    storage: {
      local: { get: vi.fn(async () => ({})) },
      // onChanged 挂在 storage 下（与真实 chrome.storage.onChanged 一致）
      onChanged: {
        addListener: (fn: StorageChangeListener) => { listeners.add(fn); },
        removeListener: (fn: StorageChangeListener) => { listeners.delete(fn); },
      },
    },
  };
  return {
    stateMock: { settings: {} as Record<string, unknown> },
    loadDrive115Mock: vi.fn(),
    chromeMock,
    // 只投这一个键的变更事件：用来验「没有别的写入来捎带触发」时失效维度自己是否成立
    fireStorageChange: (changes: Record<string, { newValue?: unknown }>) => {
      Array.from(listeners).forEach((listener) => listener(changes, 'local'));
    },
  };
});

vi.mock('../../state', () => ({ STATE: stateMock }));
// 只覆盖 loadDrive115LibraryState（chromeStorage 链路在 node 单测环境挂起）；其余导出走真实模块
vi.mock('../../../features/drive115/mediaLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../features/drive115/mediaLibrary')>();
  return { ...actual, loadDrive115LibraryState: (...args: unknown[]) => loadDrive115Mock(...args) };
});

/** 整表扫描计数：派生集合的两个「扫全表」入口各计一次，用来证明翻页确实没重扫。 */
const { projScan } = vi.hoisted(() => ({ projScan: { watched: 0, presence: 0 } }));
// 只是包一层计数、结果原样透传，本文件其余用例的行为不受影响
vi.mock('../../../features/media/watchProjection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../features/media/watchProjection')>();
  return {
    ...actual,
    projectWatchedKeys: (...args: Parameters<typeof actual.projectWatchedKeys>) => {
      projScan.watched += 1;
      return actual.projectWatchedKeys(...args);
    },
    buildCatalogPresenceKeys: (...args: Parameters<typeof actual.buildCatalogPresenceKeys>) => {
      projScan.presence += 1;
      return actual.buildCatalogPresenceKeys(...args);
    },
  };
});

import { createMediaStateFilterRuntime } from './mediaStateFilterRuntime';
import { getMediaStateRecordKey } from './mediaStateFilterModel';
import { STORAGE_KEYS } from '../../../utils/config';
import type { VideoRecord } from '../../../types';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../../../features/embyLibrary/types';

function record(id: string, overrides?: VideoRecord['mediaStateOverrides']): VideoRecord {
  return {
    id,
    title: id,
    status: 'browsed',
    tags: [],
    videoCode: id.toLowerCase(),
    createdAt: 1,
    updatedAt: 2,
    mediaStateOverrides: overrides,
  };
}

function createRuntime(records: VideoRecord[]) {
  const onIndicesChanged = vi.fn();
  const rt = createMediaStateFilterRuntime({
    getRecords: () => records,
    getInLibraryActive: () => false,
    getRealWatchedActive: () => false,
    onIndicesChanged,
  });
  return { rt, onIndicesChanged };
}

describe('mediaStateFilterRuntime 缓存失效维度（10-27 pin）', () => {
  beforeEach(() => {
    stateMock.settings = { emby: { mediaServers: [] } };
    loadDrive115Mock.mockReset();
    loadDrive115Mock.mockResolvedValue(null);
    chromeMock.storage.local.get.mockReset();
    chromeMock.storage.local.get.mockResolvedValue({});
    (globalThis as Record<string, unknown>).chrome = chromeMock;
  });

  it('缓存有效（索引/服务器/钉住均未变）→ 零成本短路，不重复触发回调', async () => {
    const rec = record('ABC-001', { realWatched: true });
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    await rt.ensureLoaded();
    expect(onIndicesChanged).toHaveBeenCalledTimes(1);
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ realWatched: true, pinned: { realWatched: true } });
  });

  it('仅 override 变化（索引/服务器未变）→ 缓存键变化触发重算（钉住→清除）', async () => {
    const rec = record('ABC-001', { realWatched: true });
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ realWatched: true });
    expect(onIndicesChanged).toHaveBeenCalledTimes(1);

    delete rec.mediaStateOverrides; // 仅改人工钉住，不动索引/服务器
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toBeUndefined();
    expect(onIndicesChanged).toHaveBeenCalledTimes(1); // 未激活且无命中 → 不触发重滤
  });

  it('钉住从无到有 → 缓存失效并产生新命中', async () => {
    const rec = record('ABC-001');
    const { rt } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.size ?? 0).toBe(0);

    rec.mediaStateOverrides = { inLibrary: true };
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true, pinned: { inLibrary: true } });
  });

  it('强制关（override=false）变化同样失效重算，且命中不落 map', async () => {
    const rec = record('ABC-001');
    const { rt } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.size ?? 0).toBe(0);

    rec.mediaStateOverrides = { inLibrary: false };
    await rt.ensureLoaded();
    expect(rt.getHits()?.size ?? 0).toBe(0);

    rec.mediaStateOverrides = { inLibrary: true };
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true, pinned: { inLibrary: true } });
  });

  it('服务器配置变更仍触发失效（既有维度回归）', async () => {
    const rec = record('ABC-001', { realWatched: true });
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(onIndicesChanged).toHaveBeenCalledTimes(1);

    stateMock.settings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e2.local', enabled: true }] } };
    await rt.ensureLoaded();
    expect(onIndicesChanged).toHaveBeenCalledTimes(2); // 版本变更 + 存在命中 → 再触发
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ realWatched: true });
  });
});

/** 索引里有这一部，且那台服务器记成看完（12-04：翻页那批行走的就是这份快照）。 */
function watchedEmbyIndex(): EmbyLibraryIndex {
  const entry: EmbyLibraryIndexEntry = {
    serverType: 'emby',
    serverName: 'S1',
    serverUrl: 'http://e1.local',
    itemId: 'item-1',
    itemName: 'ABC-001',
    updatedAt: 1,
    userData: { played: true, positionTicks: 0, runtimeTicks: 0, percent: 100, lastPlayedAt: 1 },
  };
  return { entries: { 'ABC-001': [entry] }, updatedAt: 1 };
}

function stubStorage(reads: Record<string, unknown>): void {
  chromeMock.storage.local.get.mockImplementation(async (keys: unknown) => {
    if (typeof keys === 'string') return keys in reads ? { [keys]: reads[keys] } : {};
    if (Array.isArray(keys)) {
      return keys.reduce<Record<string, unknown>>((acc, key) => {
        if (key in reads) acc[String(key)] = reads[key];
        return acc;
      }, {});
    }
    return {};
  });
}

/** 等 onChanged 里那条 fire-and-forget 重算跑完（不引定时器，微任务冲干净即可）。 */
async function flushRounds(rounds: number = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

describe('mediaStateFilterRuntime 按行现算命中（12-04 默认视图出牌）', () => {
  beforeEach(() => {
    stateMock.settings = { emby: { mediaServers: [] } };
    loadDrive115Mock.mockReset();
    loadDrive115Mock.mockResolvedValue(null);
    chromeMock.storage.local.get.mockReset();
    chromeMock.storage.local.get.mockResolvedValue({});
    (globalThis as Record<string, unknown>).chrome = chromeMock;
  });

  it('索引未就位 → ready=false，按行现算返回 null（是「还不知道」不是「没命中」）', () => {
    const { rt } = createRuntime([]);
    expect(rt.ready()).toBe(false);
    expect(rt.getHitsForRecords([record('ABC-001', { inLibrary: true })])).toBeNull();
    rt.dispose();
  });

  it('整表数据源为空（IDB 主用户态）仍可按这一页的行算出命中，且键与 getMediaStateRecordKey 同源', async () => {
    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: watchedEmbyIndex() });
    stateMock.settings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: true }] } };
    const pageRow = record('ABC-001');
    const { rt } = createRuntime([]);
    await rt.ensureLoaded();

    expect(rt.ready()).toBe(true);
    expect(rt.getHits()?.size ?? -1).toBe(0); // 整表那张是空的 → 牌子不是从它来的
    const hits = rt.getHitsForRecords([pageRow]);
    expect(hits?.get(getMediaStateRecordKey(pageRow))).toMatchObject({ inLibrary: true, realWatched: true });
    rt.dispose();
  });

  it('同一批行复用同一份命中；索引写入后重算，不沿用旧判定', async () => {
    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: watchedEmbyIndex() });
    stateMock.settings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: true }] } };
    const rows = [record('ABC-001')];
    const { rt } = createRuntime([]);
    await rt.ensureLoaded();

    const first = rt.getHitsForRecords(rows);
    expect(rt.getHitsForRecords(rows)).toBe(first); // 逐行取命中只算一次

    stubStorage({}); // 资料库清空的写入事件
    fireStorageChange({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { newValue: null } });
    await flushRounds();

    const second = rt.getHitsForRecords(rows);
    expect(second).not.toBe(first);
    expect(second?.get(getMediaStateRecordKey(rows[0]))).toBeUndefined();
    rt.dispose();
  });
});

describe('mediaStateFilterRuntime 服务器配置变更立刻重算（12-04）', () => {
  const enabledServers = [{ type: 'emby', url: 'http://e1.local', enabled: true }];

  beforeEach(() => {
    stateMock.settings = { emby: { mediaServers: enabledServers } };
    loadDrive115Mock.mockReset();
    loadDrive115Mock.mockResolvedValue(null);
    chromeMock.storage.local.get.mockReset();
    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: watchedEmbyIndex() });
    (globalThis as Record<string, unknown>).chrome = chromeMock;
  });

  it('只改启用状态、没有任何索引/证据写入 → 命中集重算（这一条不再算入库）', async () => {
    const rec = record('ABC-001');
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true, realWatched: true });

    const disabled = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: false }] } };
    stateMock.settings = disabled;
    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: disabled } });
    await flushRounds();

    expect(rt.getHits()?.get('ABC-001')).toBeUndefined();
    expect(onIndicesChanged).toHaveBeenCalled(); // 列表要跟上这次改动
    rt.dispose();
  });

  it('设置页还没回灌 STATE（负载才是新配置）时也按刚落盘那份重算', async () => {
    const rec = record('ABC-001');
    const { rt } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true });

    const disabledSettings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: false }] } };
    // 故意不动 stateMock：模拟「先写存储、后更新 STATE」那段窗口
    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: disabledSettings } });
    await flushRounds();

    expect(rt.getHits()?.get('ABC-001')).toBeUndefined();
    rt.dispose();
  });

  it('无关设置保存（服务器那一节没变）→ 不重算、不刷列表', async () => {
    const rec = record('ABC-001');
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    const before = rt.getHits();
    const callsBefore = onIndicesChanged.mock.calls.length;

    fireStorageChange({
      [STORAGE_KEYS.SETTINGS]: { newValue: { theme: 'dark', emby: { mediaServers: enabledServers } } },
    });
    await flushRounds();

    expect(rt.getHits()).toBe(before);
    expect(onIndicesChanged).toHaveBeenCalledTimes(callsBefore);
    rt.dispose();
  });
});

describe('mediaStateFilterRuntime 设置局部写入不许抹掉牌子（12-04 负锁）', () => {
  beforeEach(() => {
    stateMock.settings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: true }] } };
    loadDrive115Mock.mockReset();
    loadDrive115Mock.mockResolvedValue(null);
    chromeMock.storage.local.get.mockReset();
    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: watchedEmbyIndex() });
    (globalThis as Record<string, unknown>).chrome = chromeMock;
  });

  it('负载只带别的顶层键（没有 emby 这一节）→ 命中集原样保留', async () => {
    const rec = record('ABC-001');
    const { rt, onIndicesChanged } = createRuntime([rec]);
    await rt.ensureLoaded();
    const before = rt.getHits();
    const callsBefore = onIndicesChanged.mock.calls.length;

    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: { theme: 'dark' } } });
    await flushRounds();

    expect(rt.getHits()).toBe(before);
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true, realWatched: true });
    expect(onIndicesChanged).toHaveBeenCalledTimes(callsBefore);
    rt.dispose();
  });

  it('负载里 emby.mediaServers 真的删空 → 牌子按新配置收掉（不把删光误判成没带这一节）', async () => {
    const rec = record('ABC-001');
    const { rt } = createRuntime([rec]);
    await rt.ensureLoaded();
    expect(rt.getHits()?.get('ABC-001')).toMatchObject({ inLibrary: true });

    const emptied = { emby: { mediaServers: [] } };
    stateMock.settings = emptied;
    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: emptied } });
    await flushRounds();

    expect(rt.getHits()?.get('ABC-001')).toBeUndefined();
    rt.dispose();
  });
});

/**
 * 12-04 翻页复用：派生集合（整份索引扫出来的键集）必须绑 `keyFor()` 那把代次串。
 * 这里用「扫全表入口的调用次数」直接钉住两件事：翻页不重扫；代次串一变（含只改服务器
 * 地址/启用状态、只改钉住、只改索引）就必须重扫——绑错代次会表现为「改了配置牌还留着」。
 */
describe('mediaStateFilterRuntime 派生集合绑代次串复用（12-04 翻页不再重扫整表）', () => {
  const PAGES = 5;
  const ROWS_PER_PAGE = 50;

  /** 300 条假索引：够让「扫全表」这件事可观测，又不至于拖慢单测。 */
  function pagedEmbyIndex(): EmbyLibraryIndex {
    const entries: Record<string, EmbyLibraryIndexEntry[]> = {};
    const catalog: Record<string, EmbyLibraryIndexEntry & { code: string }> = {};
    for (let i = 1; i <= 300; i += 1) {
      const code = `PG-${String(i).padStart(5, '0')}`;
      const entry: EmbyLibraryIndexEntry = {
        serverType: 'emby',
        serverName: 'S1',
        serverUrl: 'http://e1.local',
        itemId: `item-${i}`,
        itemName: code,
        updatedAt: 1,
        userData: { played: i % 2 === 0, positionTicks: 0, runtimeTicks: 0, percent: i % 2 === 0 ? 100 : 5, lastPlayedAt: i % 2 === 0 ? 1 : 0 },
      };
      entries[code] = [entry];
      catalog[`media:${String(i).padStart(64, '0')}`] = { ...entry, code };
    }
    return { entries, catalog, updatedAt: 1 };
  }

  /** 5 页 × 50 行：每页一个新数组，等价用户连点 5 次下一页（不是同一批行的复用）。 */
  function makePages(): VideoRecord[][] {
    return Array.from({ length: PAGES }, (_, page) => Array.from({ length: ROWS_PER_PAGE },
      (_, row) => record(`PG-${String(page * ROWS_PER_PAGE + row + 1).padStart(5, '0')}`)));
  }

  function resetScanCounter(): void {
    projScan.watched = 0;
    projScan.presence = 0;
  }

  beforeEach(() => {
    resetScanCounter();
    stateMock.settings = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: true }] } };
    loadDrive115Mock.mockReset();
    loadDrive115Mock.mockResolvedValue(null);
    chromeMock.storage.local.get.mockReset();
    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: pagedEmbyIndex() });
    (globalThis as Record<string, unknown>).chrome = chromeMock;
  });

  it('首屏算一次派生集合；连翻 5 页不再重扫整表，且每页命中照旧', async () => {
    const pages = makePages();
    const all = pages.flat();
    const { rt } = createRuntime(all);
    await rt.ensureLoaded();
    const base = projScan.watched;
    expect(base - 0).toBe(1); // 首屏那一次全量扫描省不掉

    for (const [pageIndex, rows] of pages.entries()) {
      const hits = rt.getHitsForRecords(rows);
      expect(hits, `第 ${pageIndex + 1} 页应能现算命中`).toBeDefined();
      const first = hits?.get(getMediaStateRecordKey(rows[0]));
      const second = hits?.get(getMediaStateRecordKey(rows[1]));
      // 索引里奇数号未播完、偶数号播完：每页首行都是奇数号，牌子不能因复用派生集合而串页
      expect(first, `第 ${pageIndex + 1} 页首行应命中入库`).toBeDefined();
      expect(first?.inLibrary).toBe(true);
      expect(first?.realWatched).toBe(false);
      expect(second?.realWatched).toBe(true);
      expect(hits?.size).toBe(ROWS_PER_PAGE);
    }
    // 连翻 5 页：整表扫描一次都没多
    expect(projScan.watched - base).toBe(0);
    rt.dispose();
  });

  it('只改服务器启用状态（没有任何索引/证据写入）→ 派生集合重扫，翻页命中跟着收掉', async () => {
    const pages = makePages();
    const { rt } = createRuntime(pages.flat());
    await rt.ensureLoaded();
    expect(rt.getHitsForRecords(pages[0])?.size).toBeGreaterThan(0);
    const base = projScan.watched;

    const disabled = { emby: { mediaServers: [{ type: 'emby', url: 'http://e1.local', enabled: false }] } };
    stateMock.settings = disabled;
    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: disabled } });
    await flushRounds();

    // 派生集合必须跟着换代：绑错代次（只绑 embyIndex.updatedAt）时，
    // 这里会拿到上一代的键集，那枚牌就还留在页上——正是要钉住的错法。
    expect(projScan.watched - base).toBeGreaterThan(0);
    expect(rt.getHitsForRecords(pages[0])?.size ?? -1).toBe(0);
    expect(rt.getHits()?.size ?? -1).toBe(0);
    rt.dispose();
  });

  it('只改服务器地址大小写/尾斜杠 → 也重扫一代，结论按大小写不敏感口径不变', async () => {
    const pages = makePages();
    const { rt } = createRuntime(pages.flat());
    await rt.ensureLoaded();
    const before = rt.getHitsForRecords(pages[0]);
    expect(before?.size).toBeGreaterThan(0);
    const base = projScan.watched;

    const reshaped = { emby: { mediaServers: [{ type: 'emby', url: 'HTTP://E1.LOCAL//' }] } };
    stateMock.settings = reshaped;
    fireStorageChange({ [STORAGE_KEYS.SETTINGS]: { newValue: reshaped } });
    await flushRounds();

    // 代次串里有服务器指纹：地址写法一变就必须重扫（只绑 embyIndex.updatedAt 会漏掉这条）
    expect(projScan.watched - base).toBeGreaterThan(0);
    const after = rt.getHitsForRecords(pages[0]);
    expect([...(after?.keys() ?? [])]).toEqual([...(before?.keys() ?? [])]);
    rt.dispose();
  });

  it('索引写入换代 → 重扫一代，翻页不沿用上一代键集', async () => {
    const pages = makePages();
    const { rt } = createRuntime(pages.flat());
    await rt.ensureLoaded();
    rt.getHitsForRecords(pages[0]);
    const base = projScan.watched;
    expect(projScan.watched - base).toBe(0);

    stubStorage({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { entries: {}, catalog: {}, updatedAt: 99 } });
    fireStorageChange({ [STORAGE_KEYS.EMBY_LIBRARY_STATE]: { newValue: { entries: {}, catalog: {}, updatedAt: 99 } } });
    await flushRounds();

    expect(projScan.watched - base).toBeGreaterThan(0);
    expect(rt.getHitsForRecords(pages[0])?.size ?? -1).toBe(0);
    rt.dispose();
  });

  it('只改人工钉住 → 派生集合换代重扫，翻页命中跟上钉住结果', async () => {
    const pages = makePages();
    const all = pages.flat();
    const { rt } = createRuntime(all);
    await rt.ensureLoaded();
    expect(rt.getHitsForRecords(pages[0])?.get('PG-00001')?.inLibrary).toBe(true);
    const base = projScan.watched;

    // 把前两行钉成「强制未入库」：索引与服务器一个字没动。
    // 第 1 行本来就没播完 → 钉完两维全关，整枚牌从表里消失；第 2 行播完过 → 只剩「真实已看」。
    (all[0] as VideoRecord & { mediaStateOverrides?: unknown }).mediaStateOverrides = { inLibrary: false };
    (all[1] as VideoRecord & { mediaStateOverrides?: unknown }).mediaStateOverrides = { inLibrary: false };
    await rt.ensureLoaded();

    const hits = rt.getHitsForRecords(pages[0]);
    expect(projScan.watched - base).toBeGreaterThan(0);
    expect(hits?.get('PG-00001')).toBeUndefined();
    expect(hits?.get('PG-00002')).toMatchObject({ inLibrary: false, realWatched: true });
    rt.dispose();
  });

  it('invalidate / dispose 之后不留缓存：重新加载要重扫，卸载后一律回落空', async () => {
    const pages = makePages();
    const { rt } = createRuntime(pages.flat());
    await rt.ensureLoaded();
    rt.getHitsForRecords(pages[0]);
    const base = projScan.watched;
    expect(base).toBeGreaterThan(0);

    rt.invalidate();
    expect(rt.ready()).toBe(false);
    expect(rt.getHitsForRecords(pages[1])).toBeNull();
    await rt.ensureLoaded();
    expect(projScan.watched - base).toBeGreaterThan(0);

    rt.dispose();
    expect(rt.ready()).toBe(false);
    expect(rt.getHits()).toBeNull();
    expect(rt.getHitsForRecords(pages[0])).toBeNull();
  });
});
