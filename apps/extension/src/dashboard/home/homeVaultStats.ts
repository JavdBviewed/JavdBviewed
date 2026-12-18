/**
 * @file homeVaultStats.ts
 * @description 首页「入库率」统计：按记录逐条判断 inLibrary（Emby/Jellyfin ∨ 115 网盘 ∨ 本机文件），
 * 输出 已入库 / 未入库 / 全库 与按来源拆分。
 * 口径与番号库里的「已入库」牌子同源（`features/media/mediaStateModel.ts`），不另造一套判定。
 */
import { STORAGE_KEYS } from '../../utils/config';
import { dbViewedPage } from '../dbClient';
import { STATE } from '../state';
import { loadDrive115LibraryState, type Drive115LibraryIndexState } from '../../features/drive115/mediaLibrary';
import { parseLocalMediaLibraryIndex, hasLocalMediaHit, type LocalMediaLibraryIndex } from '../../features/localMediaLibrary';
import type { EmbyLibraryIndex } from '../../features/embyLibrary/types';
import type { VideoRecord } from '../../types';
import {
  buildMediaStateHitMap,
  hasDrive115Hit,
  normalizeMediaStateOverrides,
  getMediaStateRecordKey,
  prepareMediaStateProjections,
} from '../../features/media/mediaStateModel';
import { matchesCatalogPresence } from '../../features/media/watchProjection';

export interface HomeVaultSourceCount {
  label: string;
  count: number;
}

export interface HomeVaultStats {
  /** 全库（记录总数，作为分母） */
  total: number;
  inLibrary: number;
  notInLibrary: number;
  /** 已入库占比（0–100 的整数） */
  rate: number;
  /** 按来源命中该记录的条数（同一部片多点命中会在多个来源各算一次） */
  sources: HomeVaultSourceCount[];
}

/** 记录用于匹配的候选番号（与 mediaStateModel 的候选口径一致：videoCode 优先、id 兜底） */
function recordCandidates(record: VideoRecord | null | undefined): string[] {
  if (!record || typeof record !== 'object') return [];
  return [...new Set([record.videoCode, record.id].map(value => String(value ?? '').trim()).filter(Boolean))];
}

/**
 * 纯函数：按记录 + 三份索引快照算入库率统计。
 * total 不传时取记录条数；传入时用作分母（首页「总记录」，可能大于本机记录数）。
 */
export function summarizeHomeVault(
  records: ReadonlyArray<VideoRecord | null | undefined>,
  embyIndex: EmbyLibraryIndex | null | undefined,
  drive115State: Drive115LibraryIndexState | null | undefined,
  localState: LocalMediaLibraryIndex | null | undefined,
  servers: unknown,
  totalOverride?: number,
): HomeVaultStats {
  const list = Array.isArray(records) ? records : [];
  const snapshot = { embyIndex, drive115State, localState, servers };
  const projections = prepareMediaStateProjections(snapshot);
  const hits = buildMediaStateHitMap({ ...snapshot, records: list }, projections);

  let inLibrary = 0;
  let embyCount = 0;
  let drive115Count = 0;
  let localCount = 0;

  for (const record of list) {
    const key = getMediaStateRecordKey(record);
    const hit = key ? hits.get(key) : undefined;
    const pinned = normalizeMediaStateOverrides(record?.mediaStateOverrides);
    // 人工钉住优先：钉住 false 不算入库，钉住 true 算入库；未钉住看派生。
    const effectiveInLibrary = pinned?.inLibrary === true
      ? true
      : pinned?.inLibrary === false
        ? false
        : Boolean(hit?.inLibrary);
    if (effectiveInLibrary) inLibrary += 1;

    const candidates = recordCandidates(record);
    if (candidates.some(code => matchesCatalogPresence(projections.catalogPresenceKeys, code))) embyCount += 1;
    if (candidates.some(code => hasDrive115Hit(drive115State, code))) drive115Count += 1;
    if (candidates.some(code => hasLocalMediaHit(projections.localMediaCodes, code))) localCount += 1;
  }

  const total = typeof totalOverride === 'number' && Number.isFinite(totalOverride) && totalOverride >= inLibrary
    ? totalOverride
    : list.length;
  const notInLibrary = Math.max(0, total - inLibrary);
  const rate = total > 0 ? Math.round((inLibrary / total) * 100) : 0;

  return {
    total,
    inLibrary,
    notInLibrary,
    rate,
    sources: [
      { label: 'Emby/Jellyfin', count: embyCount },
      { label: '115 网盘', count: drive115Count },
      { label: '本机文件', count: localCount },
    ],
  };
}

async function readEmbyIndex(): Promise<EmbyLibraryIndex | null> {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEYS.EMBY_LIBRARY_STATE);
    const raw: unknown = result?.[STORAGE_KEYS.EMBY_LIBRARY_STATE];
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as Partial<EmbyLibraryIndex>;
    if (!candidate.entries || typeof candidate.entries !== 'object') return null;
    return candidate as EmbyLibraryIndex;
  } catch {
    return null;
  }
}

async function readLocalIndex(): Promise<LocalMediaLibraryIndex | null> {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE);
    return parseLocalMediaLibraryIndex(result?.[STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE]);
  } catch {
    return null;
  }
}

/**
 * 加载首页入库率所需的全部数据：记录（按总记录数一次取回）+ 三份索引 + 媒体服务器配置。
 * 任何一步失败都按空/0 处理，首页展示 0%，不抛错。
 */
export async function loadHomeVaultStats(totalHint?: number): Promise<HomeVaultStats> {
  const hint = typeof totalHint === 'number' && totalHint > 0 ? Math.floor(totalHint) : 0;
  let records: VideoRecord[] = [];
  try {
    const page = await dbViewedPage({ offset: 0, limit: hint > 0 ? hint : 1 });
    records = Array.isArray(page?.items) ? page.items : [];
    if (hint === 0 && (page?.total ?? 0) > records.length) {
      const all = await dbViewedPage({ offset: 0, limit: Number(page.total) });
      records = Array.isArray(all?.items) ? all.items : records;
    }
  } catch {
    records = [];
  }

  const [embyIndex, localState, drive115State] = await Promise.all([
    readEmbyIndex(),
    readLocalIndex(),
    loadDrive115LibraryState().catch(() => null),
  ]);
  const servers = (STATE.settings as { emby?: { mediaServers?: unknown } } | undefined)?.emby?.mediaServers ?? null;

  return summarizeHomeVault(records, embyIndex, drive115State, localState, servers, hint > 0 ? hint : undefined);
}
