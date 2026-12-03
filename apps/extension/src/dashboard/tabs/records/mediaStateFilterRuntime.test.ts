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
