import { buildCatalogPresenceKeys, matchesCatalogPresence, matchesWatchedCode, projectWatchedKeys } from './watchProjection';
/**
 * @file mediaStateModel.ts
 * @description 共享媒体库状态判定（10-24-records-filter-media-states）：
 * 「已入库」「真实已看」两维度的 per-record 命中映射（纯函数）。
 *
 * 口径与站点列表 hideInMediaLibrary / hideRealWatched 同源（只消费不改）：
 * - inLibrary   = Emby/JF 同步索引命中（∩ 已配置启用服务器）∨ 115 网盘索引命中 ∨ Cloud 本地文件索引命中；
 * - realWatched = 持久播放证据与当前摘要的合并，保留来源撤销围栏。
 * 两个维度共用同一套番号候选键（`embyLibrary/domain/libraryIndex.videoCodeLookupKeys`）：
 * 归一键在前、原样大写与原样值兜底，历史未归一键也仍能命中；服务器地址比较大小写不敏感。
 * 候选顺序为 videoCode 优先、id 兜底；截断/无效 videoCode 不遮蔽完整 id。
 * 每条记录采用首个命中候选，避免把不同候选的状态合并。两者均无法归一为番号时不命中。
 *
 * 人工钉住（10-27-records-derived-state-pin）：record.mediaStateOverrides 逐维三态
 * （true=钉住强制命中 / false=强制关 / 缺=未钉住）；override 优先于派生判定，
 * 两维独立，未钉住维度回落派生；旧记录无字段=行为零变化。
 *
 * 判定函数不读取 chrome：索引与服务器配置由后台或页面调用方读取后注入。
 *
 * 12-04（纯性能）：整份名单扫出来的键集（真实已看 / 目录存在性 / 本地码 / 115 码 / 已配置服务器）
 * 与「这一页是哪几行」无关，因此单独收成 `prepareMediaStateProjections`：调用方按快照算一次，
 * 翻页时作为可选入参传给 `buildMediaStateHitMap` 复用。不传仍自算，判定结果两种走法一字不差。
 */
import { buildLocalMediaCodeSet, hasLocalMediaHit, type LocalMediaLibraryIndex } from '../localMediaLibrary';
import type { VideoRecord } from '../../types';
import { getConfiguredServerKeys, isEntryOnConfiguredServer } from '../embyLibrary/domain/configuredMatches';
import { findLibraryMatches } from '../embyLibrary/domain/libraryIndex';
import { computeWatchState } from '../embyLibrary/domain/watchState';
import { lookupByCode } from '../drive115/mediaLibrary';
import type { EmbyLibraryIndex } from '../embyLibrary/types';
import type { Drive115LibraryIndexState } from '../drive115/mediaLibrary';

/**
 * Emby/JF 同步命中判定（纯函数）：索引条目 ∩ 已配置启用服务器（口径与徽章共用）。
 *
 * 两个维度都走 `findLibraryMatches` 的归一化候选键（`ABC123` / `abc-123` / `ABC_123`
 * 归一到同一键），所以这里给出的结论与下方 records 牌子同源，不再一个归一一个大写。
 */
export function computeEmbyHidingHit(
  index: EmbyLibraryIndex | null | undefined,
  videoCode: string,
  servers: unknown,
): { inLibrary: boolean; realWatched: boolean } {
  return embyHitFromConfiguredKeys(index, videoCode, getConfiguredServerKeys(servers));
}

/**
 * 已配置服务器键集合就位后的 Emby 命中判定（与 `computeEmbyHidingHit` 同一个实现）。
 * 牌子侧批量判定时服务器集合按快照算一次即可，不再每个候选番号重算一遍。
 */
function embyHitFromConfiguredKeys(
  index: EmbyLibraryIndex | null | undefined,
  videoCode: string,
  configuredServerKeys: ReadonlySet<string>,
): { inLibrary: boolean; realWatched: boolean } {
  if (configuredServerKeys.size === 0) return { inLibrary: false, realWatched: false };
  const matches = findLibraryMatches(index, videoCode).filter((entry) => isEntryOnConfiguredServer(entry, configuredServerKeys));
  if (matches.length === 0) return { inLibrary: false, realWatched: false };
  const realWatched = matches.some((entry) => computeWatchState(entry.userData) === 'watched');
  return { inLibrary: true, realWatched };
}

/** 115 网盘索引命中（纯函数）：code 为空（未识别番号）的条目不参与命中（lookupByCode 内置）。 */
export function hasDrive115Hit(
  state: Drive115LibraryIndexState | null | undefined,
  videoCode: string,
): boolean {
  return lookupByCode(state, videoCode).length > 0;
}

/**
 * 115 网盘索引的番号键集合（派生集合）：与 `lookupByCode` 同一比较口径——
 * 条目 code 原样大写、候选值 trim 后大写，两侧都不做归一，改成集合查表不改变任何结论。
 */
function buildDrive115CodeSet(state: Drive115LibraryIndexState | null | undefined): ReadonlySet<string> {
  const codes = new Set<string>();
  for (const entry of state?.entries ?? []) {
    if (entry && entry.code) codes.add(entry.code.toUpperCase());
  }
  return codes;
}

/** 候选番号是否落在 115 番号集合里（与 `hasDrive115Hit` 逐字符同判据）。 */
function matchesDrive115Code(codes: ReadonlySet<string>, videoCode: string): boolean {
  const target = String(videoCode ?? '').trim().toUpperCase();
  return target !== '' && codes.has(target);
}

/** 单条记录的媒体库状态命中（与 computeEmbyHidingHit 返回同形，115 并入 inLibrary）。 */
export interface MediaStateHit {
  inLibrary: boolean;
  realWatched: boolean;
  /** 人工钉住维度（10-27 pin）：true=钉住 / false=强制关 / 缺=派生判定（仅供显示层区分 chip 来源文案）。 */
  pinned?: { inLibrary?: boolean; realWatched?: boolean };
}

/**
 * 人工钉住字段归一（10-27 pin）：只保留 boolean 维度；非对象/脏值维度=未钉住（回落派生）。
 * 全维度无效 → null（等价旧数据无字段）。
 */
export function normalizeMediaStateOverrides(raw: unknown): { inLibrary?: boolean; realWatched?: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  const out: { inLibrary?: boolean; realWatched?: boolean } = {};
  if (typeof candidate.inLibrary === 'boolean') out.inLibrary = candidate.inLibrary;
  if (typeof candidate.realWatched === 'boolean') out.realWatched = candidate.realWatched;
  return out.inLibrary !== undefined || out.realWatched !== undefined ? out : null;
}

export interface BuildMediaStateHitMapInput {
  records: ReadonlyArray<VideoRecord | null | undefined>;
  embyIndex: EmbyLibraryIndex | null | undefined;
  drive115State: Drive115LibraryIndexState | null | undefined;
  /** STATE.settings.emby.mediaServers 原样透传（谓词内部按 enabled!==false + url 归一）。 */
  servers: unknown;
  localState?: LocalMediaLibraryIndex | null;
  watchEvidence?: unknown;
}

/** 建派生集合只吃快照，不吃行——`BuildMediaStateHitMapInput` 去掉 records 的那几项。 */
export type MediaStateSnapshot = Omit<BuildMediaStateHitMapInput, 'records'>;

/**
 * 快照派生集合（12-04 翻页复用）：四个「从整份名单扫出来的键集」加一份服务器键。
 * 牌子判定每翻一页都要用它们，但只与索引/网盘/本地/证据/服务器配置有关，与这一页是哪 50 行无关，
 * 所以按快照算一次、翻页复用；名单/服务器/钉住任一变化时由调用方换一代快照重算。
 */
export interface MediaStateProjections {
  /** 「真实已看」键集（含原样大写与归一形态，来自持久证据 ∪ 当前索引摘要）。 */
  watchedKeys: ReadonlySet<string>;
  /** 扫描目录的「已入库」键集（番号维 + 精确来源身份维）。 */
  catalogPresenceKeys: ReadonlySet<string>;
  /** 本地文件索引的归一番号集。 */
  localMediaCodes: ReadonlySet<string>;
  /** 115 网盘索引的番号集（原样大写，见 `buildDrive115CodeSet` 口径说明）。 */
  drive115Codes: ReadonlySet<string>;
  /** 已配置且启用的服务器键集合（空集 = 一条都不入库，与徽章同口径）。 */
  configuredServerKeys: ReadonlySet<string>;
}

/**
 * 按快照算一次派生集合（纯函数，无缓存、无定时器）：
 * 缓存归调用方管（records 侧绑 `keyFor()` 那把代次串），这里只负责「算且只算这份快照该有的结果」。
 */
export function prepareMediaStateProjections(snapshot: MediaStateSnapshot): MediaStateProjections {
  return {
    watchedKeys: projectWatchedKeys(snapshot.embyIndex, snapshot.servers, snapshot.watchEvidence),
    catalogPresenceKeys: buildCatalogPresenceKeys(snapshot.embyIndex, snapshot.servers),
    localMediaCodes: buildLocalMediaCodeSet(snapshot.localState),
    drive115Codes: buildDrive115CodeSet(snapshot.drive115State),
    configuredServerKeys: getConfiguredServerKeys(snapshot.servers),
  };
}

/**
 * 记录主键（与存储键同源）：有 id 用 id，否则用 videoCode 原值；皆无 → 空串（不命中）。
 * filterAndSortRecords 侧以同一键查表，保证两侧一致。
 */
export function getMediaStateRecordKey(record: VideoRecord | null | undefined): string {
  if (!record || typeof record !== 'object') return '';
  const id = String(record.id ?? '').trim();
  if (id) return id;
  return String(record.videoCode ?? '').trim();
}

/**
 * 全量 records → Map<记录主键, MediaStateHit>（纯函数）。
 * 仅收录至少命中一维的记录；零命中零成本。
 *
 * 第二个入参可选：传了就复用这份按快照算好的派生集合（翻页走这条路），
 * 不传仍自算一次（现有调用方一字不改，判定结果完全相同）。
 */
export function buildMediaStateHitMap(
  input: BuildMediaStateHitMapInput,
  projections?: MediaStateProjections | null,
): Map<string, MediaStateHit> {
  const map = new Map<string, MediaStateHit>();
  const records = Array.isArray(input.records) ? input.records : [];

  const derived = projections ?? prepareMediaStateProjections(input);
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const candidates = [...new Set([record.videoCode, record.id]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean))];

    let hit: MediaStateHit | null = null;
    for (const code of candidates) {
      const embyHit = embyHitFromConfiguredKeys(input.embyIndex, code, derived.configuredServerKeys);
      const candidateHit: MediaStateHit = {
        inLibrary: matchesCatalogPresence(derived.catalogPresenceKeys, code) || embyHit.inLibrary
          || matchesDrive115Code(derived.drive115Codes, code)
          || hasLocalMediaHit(derived.localMediaCodes, code),
        // 与 inLibrary 用同一套归一候选键（缺陷①）：此前只按 `code.toUpperCase()` 查，
        // 记录写 `ABC123` 而证据键是 `ABC-123` 时，牌子就只剩「已入库」，正是用户报的形状。
        realWatched: matchesWatchedCode(derived.watchedKeys, code),
      };
      if (!candidateHit.inLibrary && !candidateHit.realWatched) continue;
      hit = candidateHit;
      break;
    }

    // 人工钉住（10-27 pin）：override 优先于派生；两维独立；未钉住维度回落派生（无字段=零回补）
    const pinned = normalizeMediaStateOverrides(record.mediaStateOverrides);
    const finalHit: MediaStateHit = {
      inLibrary: pinned?.inLibrary ?? Boolean(hit?.inLibrary),
      realWatched: pinned?.realWatched ?? Boolean(hit?.realWatched),
    };
    if (!finalHit.inLibrary && !finalHit.realWatched) continue;
    if (pinned) finalHit.pinned = pinned;

    const key = getMediaStateRecordKey(record);
    if (key) map.set(key, finalHit);
  }

  return map;
}
