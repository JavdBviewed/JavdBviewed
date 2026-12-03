import { evidenceFromDeletionHistory, mergeWatchEvidenceStates } from '../../../features/media/watchHistory';
/**
 * @file mediaStateFilterRuntime.ts
 * @description records 媒体库状态筛选运行时（10-24）：dashboard 侧只读消费
 * emby_library_state / drive115_library_state / local_media_library_state + STATE.settings.emby.mediaServers，
 * 维护版本键缓存的命中映射；索引变更（chrome.storage.onChanged）或服务器配置
 * 变更（ensureLoaded 时指纹比对）→ 失效重算 → 任一 chip 激活时触发重滤。
 *
 * 12-04 两项扩口（都属本运行时既有职责，不新增存储键/定时器/开关）：
 * - getHitsForRecords：给「翻页取数」那一页的行按同一把主键现算命中（默认打开番号库走的就是这条路，
 *   以前这条路一枚牌子都不画）；ready 用来判断索引快照是否已就位。
 * - settings 键变更也会失效：服务器配置（地址/启用状态）改完，命中集立刻重算，
 *   不再等别的索引写入来捎带触发。
 *
 * 本地文件索引只读；站点侧 EMBY_LIBRARY_STATE_UPDATED（tabs.sendMessage）dashboard 收不到，
 * 故变更感知完全走 storage.onChanged。
 */
import { parseLocalMediaLibraryIndex, type LocalMediaLibraryIndex } from '../../../features/localMediaLibrary';
import { STORAGE_KEYS } from '../../../utils/config';
import { STATE } from '../../state';
import { loadDrive115LibraryState, type Drive115LibraryIndexState } from '../../../features/drive115/mediaLibrary';
import type { EmbyLibraryIndex } from '../../../features/embyLibrary/types';
import type { VideoRecord } from '../../../types';
import { buildMediaStateHitMap, getMediaStateRecordKey, normalizeMediaStateOverrides, type MediaStateHit } from './mediaStateFilterModel';

export interface CreateMediaStateFilterRuntimeOptions {
  getRecords: () => VideoRecord[];
  getInLibraryActive: () => boolean;
  getRealWatchedActive: () => boolean;
  /** 索引版本变更且重算完成（chip 激活时）→ 重滤。 */
  onIndicesChanged: () => void;
  onLibrarySnapshotChanged?: () => void;
  logWarning?: (message: string, error?: unknown) => void;
}

export interface MediaStateFilterRuntime {
  /** 幂等单飞：缓存有效（索引版本+服务器指纹未变）= 零成本返回。 */
  ensureLoaded: () => Promise<void>;
  /** 未载/未命中维度 = null/无键（filterAndSortRecords 侧按不命中处理）。 */
  getHits: () => ReadonlyMap<string, MediaStateHit> | null;
  /**
   * 按任意一批行现算命中（12-04 修「默认视图不画牌」）：翻页取数这一页的行不在整表数据源里，
   * 命中却要用同一把主键——本方法复用同一份已就位的索引快照调 buildMediaStateHitMap，
   * 键仍由该函数内部的 getMediaStateRecordKey 产出，不为翻页另造一套键。
   * 索引还没读到 → null（调用方按「算不出来」处理，不当成「没命中」）。
   */
  getHitsForRecords: (records: readonly VideoRecord[]) => ReadonlyMap<string, MediaStateHit> | null;
  /** 索引快照是否已就位（渲染层用它决定要不要先等一等，避免先画一排没牌再补一帧）。 */
  ready: () => boolean;
  invalidate: () => void;
  dispose: () => void;
}

async function readEmbyIndex(): Promise<EmbyLibraryIndex | null> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.EMBY_LIBRARY_STATE);
  const raw: unknown = result[STORAGE_KEYS.EMBY_LIBRARY_STATE];
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const candidate = raw as Partial<EmbyLibraryIndex>;
  if (!candidate.entries || typeof candidate.entries !== 'object') {
    return null;
  }
  return candidate as EmbyLibraryIndex;
}

export function createMediaStateFilterRuntime(
  options: CreateMediaStateFilterRuntimeOptions,
): MediaStateFilterRuntime {
  const logWarning = options.logWarning || ((message: string, error?: unknown) => {
    console.warn(message, error ?? '');
  });

  let embyIndex: EmbyLibraryIndex | null = null;
  let drive115State: Drive115LibraryIndexState | null = null;
  let localState: LocalMediaLibraryIndex | null = null;
  let watchEvidence: unknown;
  let loaded = false;
  let loading: Promise<void> | null = null;
  let cacheKey: string | null = null;
  let hits: Map<string, MediaStateHit> | null = null;
  let disposed = false;
  let indexRevision = 0;
  /**
   * 刚落盘的媒体服务器配置（12-04）：设置页是「先写 storage，后更新 STATE.settings」，
   * 有的面板还会把未保存的草稿直接改在 STATE 上。收到 settings 变更时以写入负载为准，
   * 保证「改完地址/启用状态，牌立刻跟上」，也不让未保存的草稿提前影响判定。
   */
  let savedServers: unknown = null;
  let savedServersActive = false;
  /** 当前这份命中集是按哪一版服务器配置算出来的（判断「这次设置保存要不要重算」的基准）。 */
  let bakedServersFingerprint = '';

  const fingerprintOf = (servers: unknown): string => {
    try {
      return JSON.stringify(servers ?? null);
    } catch {
      return '[]';
    }
  };

  const readServers = (): unknown => {
    const emby = (STATE.settings as Record<string, unknown> | undefined)?.emby;
    const fromState = emby ? (emby as { mediaServers?: unknown }).mediaServers ?? null : null;
    if (savedServersActive) {
      // STATE 已经追上这次落盘的值 → 交回 STATE 作唯一来源，不在运行时里多留一份配置。
      if (fingerprintOf(fromState) === fingerprintOf(savedServers)) {
        savedServersActive = false;
      } else {
        return savedServers;
      }
    }
    return fromState;
  };

  const serversFingerprint = (): string => fingerprintOf(readServers());

  /**
   * 从 settings 写入负载里取媒体服务器配置。
   * 分两种「取不到」：负载根本没带 emby 这一节（部分写入，设置页有按顶层键 delta 写的路径），
   * 与带了但 mediaServers 是空的（用户真把服务器删光了）——前者不能拿来覆盖判定，
   * 否则一次局部保存就会把已有的牌子全抹掉。
   */
  const serversFromSettingsPayload = (rawSettings: unknown): { found: boolean; servers: unknown } => {
    if (!rawSettings || typeof rawSettings !== 'object') return { found: false, servers: null };
    const emby = (rawSettings as Record<string, unknown>).emby;
    if (!emby || typeof emby !== 'object') return { found: false, servers: null };
    if (!Object.prototype.hasOwnProperty.call(emby, 'mediaServers')) return { found: false, servers: null };
    return { found: true, servers: (emby as Record<string, unknown>).mediaServers ?? null };
  };

  /**
   * 人工钉住指纹（10-27 pin）：索引/服务器版本之外的第三失效维度——
   * 仅编辑保存改 override 不动索引时，靠本指纹让缓存键变化触发重算。
   * 无钉住 = 空串（与旧行为零差异）；records 读取异常按无钉住处理。
   */
  const overridesFingerprint = (): string => {
    const parts: string[] = [];
    try {
      for (const record of options.getRecords()) {
        if (!record || typeof record !== 'object') continue;
        const pinned = normalizeMediaStateOverrides(record.mediaStateOverrides);
        if (!pinned) continue;
        const key = getMediaStateRecordKey(record);
        if (!key) continue;
        const dim = (value?: boolean): string => (value === true ? '1' : value === false ? '0' : '-');
        parts.push(`${key}:${dim(pinned.inLibrary)}:${dim(pinned.realWatched)}`);
      }
    } catch (error) {
      logWarning('[Records] 人工钉住指纹计算失败（按无钉住处理）', error);
      return '';
    }
    parts.sort();
    return parts.join('|');
  };

  const keyFor = (): string => (
    `${options.getRecords().map(r => r.id).join(",")}:${indexRevision}:${embyIndex?.updatedAt ?? 0}:${drive115State?.updatedAt ?? 0}:${localState?.updatedAt ?? 0}:${serversFingerprint()}:${overridesFingerprint()}`
  );

  /**
   * 按行现算的命中缓存：同一次渲染会逐行取命中，若每行都重跑一遍整表计算，
   * 一页就是「页数 × 索引条数」的白工。这里按「行数组本身 + 当时的快照键」缓存一份，
   * 快照一变（recompute）就作废。
   */
  let pageSource: readonly VideoRecord[] | null = null;
  let pageSourceKey = '';
  let pageHits: Map<string, MediaStateHit> | null = null;

  const recompute = (key: string): void => {
    hits = buildMediaStateHitMap({
      records: options.getRecords(),
      embyIndex,
      drive115State,
      localState,
      watchEvidence,
      servers: readServers(),
    });
    cacheKey = key;
    bakedServersFingerprint = serversFingerprint();
    // 快照又动了一次 → 上一批按行现算的命中作废（翻页那一页的行是按页换的，不能沿用旧判定）。
    pageSource = null;
    pageSourceKey = '';
    pageHits = null;
  };

  const getHitsForRecords = (records: readonly VideoRecord[]): ReadonlyMap<string, MediaStateHit> | null => {
    if (!loaded || cacheKey === null) return null;
    if (pageHits !== null && pageSource === records && pageSourceKey === cacheKey) return pageHits;
    const built = buildMediaStateHitMap({
      records,
      embyIndex,
      drive115State,
      localState,
      watchEvidence,
      servers: readServers(),
    });
    pageSource = records;
    pageSourceKey = cacheKey;
    pageHits = built;
    return built;
  };

  const anyActive = (): boolean => (
    options.getInLibraryActive() || options.getRealWatchedActive()
  );

  const loadOnce = async (): Promise<void> => {
    const readRevision = indexRevision;
    const firstLoad = !loaded;
    const hadLocalHits = firstLoad && localState !== null && Boolean(hits?.size);
    try {
      const [nextEmby, nextDrive, storedLocal, storedWatch] = await Promise.all([
        readEmbyIndex(), loadDrive115LibraryState(),
        chrome.storage.local.get(STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE),
        chrome.storage.local.get([STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, STORAGE_KEYS.MEDIA_DELETION_HISTORY]),
      ]);
      if (disposed || readRevision !== indexRevision) return;
      embyIndex = nextEmby;
      drive115State = nextDrive;
      localState = parseLocalMediaLibraryIndex(storedLocal[STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE]);
      watchEvidence = mergeWatchEvidenceStates(storedWatch[STORAGE_KEYS.MEDIA_WATCH_EVIDENCE], evidenceFromDeletionHistory(storedWatch[STORAGE_KEYS.MEDIA_DELETION_HISTORY]));
    } catch (error) {
      logWarning('[Records] 媒体库索引读取失败，媒体库状态筛选按零命中处理', error);
      return;
    }
    if (disposed || readRevision !== indexRevision) return;

    const key = keyFor();
    const versionChanged = cacheKey !== null && cacheKey !== key;
    recompute(key);
    loaded = true;

    // 本地来源退役后即使筛选未激活也要移除已有入库标记；人工pin重算沿用原回调语义。
    // 双次渲染语义（M1 报备 3）：首次加载或版本变更且（chip 激活 或 存在派生命中）→ 触发回调对齐列表
    // （10-24 state-dict：未激活且有命中时由接线侧补一次渲染，供派生 chip 上卡）。
    if ((firstLoad || versionChanged) && (indexRevision > 0 || anyActive() || hadLocalHits || (hits !== null && hits.size > 0))) {
      options.onIndicesChanged();
    }
  };

  const ensureLoaded = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    if (loaded && cacheKey !== null && keyFor() === cacheKey) return Promise.resolve();
    if (!loading) {
      loading = (async () => {
        // 读取期间收到新快照/退役通知时，再读一次，避免旧结果覆盖最新通知。
        let readRevision: number;
        do {
          readRevision = indexRevision;
          await loadOnce();
        } while (!disposed && readRevision !== indexRevision);
      })().finally(() => {
        loading = null;
      });
    }
    return loading;
  };

  const onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local') return;
    let touched =
      Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.EMBY_LIBRARY_STATE) ||
      Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.DRIVE115_LIBRARY_STATE) ||
      Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE) ||
      Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.MEDIA_WATCH_EVIDENCE) ||
      Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.MEDIA_DELETION_HISTORY);
    if (Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.EMBY_LIBRARY_STATE)) options.onLibrarySnapshotChanged?.();

    // 12-04（1）：服务器配置改完要立刻见效。设置页保存是整包写 settings 键，改别的设置项也会进来，
    // 所以只认「媒体服务器列表这一节的指纹变了」——没变就当没发生，不做无谓重算、也不刷列表。
    const settingsChange = changes[STORAGE_KEYS.SETTINGS];
    if (settingsChange) {
      const payload = serversFromSettingsPayload(settingsChange.newValue);
      // 基准是「这份命中集当时用的那版配置」，不是此刻的 STATE：
      // 设置页有的先改 STATE 后写存储、有的反过来，两种顺序都得认。
      if (payload.found) {
        if (fingerprintOf(payload.servers) !== bakedServersFingerprint) {
          savedServers = payload.servers;
          savedServersActive = true;
          touched = true;
        }
      } else if (serversFingerprint() !== bakedServersFingerprint) {
        // 负载里没带这一节 → 不拿它当配置，只按此刻 STATE 决定要不要重算
        savedServersActive = false;
        touched = true;
      }
    }

    if (!touched) return;
    indexRevision += 1;
    // 先失效再读新值，保证 onChanged 不被「缓存仍有效」短路。
    loaded = false;
    cacheKey = null;
    void ensureLoaded();
  };

  try {
    chrome.storage.onChanged.addListener(onStorageChanged);
  } catch (error) {
    logWarning('[Records] 媒体库索引变更监听注册失败', error);
  }

  return {
    ensureLoaded,
    getHits: () => (hits ?? null),
    getHitsForRecords,
    ready: () => loaded && cacheKey !== null,
    invalidate: () => {
      loaded = false;
      cacheKey = null;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try {
        chrome.storage.onChanged.removeListener(onStorageChanged);
      } catch {}
    },
  };
}
