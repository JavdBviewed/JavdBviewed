/**
 * @file unifiedReadGateway.ts
 * @description 逻辑合并第 1 批：新旧双库「统一读视图」网关（只读路径）。
 *   - 首页统计：dbViewedStats（旧库，已过滤墓碑）+ SITE_MOVIE:SCAN 站点行按规范化番号择优去重后合并
 *     （mergeViewedStats；同号命中活旧库行的站点行已被 collectStandaloneSiteRecords 排除——双库算一条，旧库行为准）。
 *   - 番号库主表：仅在旧库 PAGE 游标路径（无搜索/标签/清单/高级/收藏筛选，排序 updatedAt/createdAt）上
 *     合并站点独立行；QUERY 路径原样透传旧链（与「站点记录」独立段 supported 语义一致）。
 *   - kill-switch（逻辑合并核心卖点：随时可关断回旧链）：
 *       a) 编译期：本文件常量 UNIFIED_READ_ENABLED 置 false，首页统计与主表分页全部走旧链原路径；
 *       b) 运行时：localStorage['jdb.unifiedReadDisabled']='1'（隐藏逃生阀，不动 settings 存储写面）。
 *   - 本文件禁止出现任何写调用；主表站点行的行内操作由视图层委托走 siteRecordsClient 既有
 *     SITE_MOVIE:SET_STATUS/SET_FAVORITE 通道（与独立段同一条写链，写实现零改动）。
 * @module dashboard/tabs/records
 */
import type { VideoRecord } from '../../../types';
import type { ViewedStats } from '../../dbClient';
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
import { fetchLegacyCodeEntries, fetchSiteMovieRecords } from './siteRecordsClient';
import type { LoadRecordsServerPageInput, LoadRecordsServerPageResult } from './serverPageProvider';

/** queryRuntime.loadServerPage 注入面同款函数型 */
export type UnifiedServerPageLoader = (input: LoadRecordsServerPageInput) => Promise<LoadRecordsServerPageResult>;
import { buildRecordsViewedPageParams, shouldUseRecordsQueryMode } from './queryModel';
import type { ShouldUseRecordsQueryModeInput } from './queryModel';
import { parseRecordsSearchTokens } from './searchQueryModel';
import {
  buildSiteMergeIndex,
  collectStandaloneSiteRecords,
  dedupeStandaloneSiteRecordsByCode,
  filterSiteRecords,
  mergeSortedWindow,
  mergeViewedStats,
  sortUnifiedRows,
  toUnifiedSiteRow,
  type LegacyCodeEntry,
  type SiteMergeIndex,
  type UnifiedSortField,
} from './siteRecordsModel';

/**
 * 统一读视图总开关（编译期）：false = 首页统计与列表分页完全只走本机记录那条路。
 *
 * 关掉之后界面上只该有一件事：这一站的记录不进番号库列表。**不许**因此再长出任何一块版面、
 * 一句说明（原来挂在分页下面那段「站点记录」已撤，撤完也不留空白块，见 siteRecordsSection.ts 顶部注释）。
 * 这两个取值由 `tests/dom/recordsSiteSection.test.ts` 的「两种取值下的页面结果」钉住。
 */
export const UNIFIED_READ_ENABLED = true;
/** 运行时逃生阀：本机隐藏项置 '1' 就能关断这条路（不用改代码回退，设置存储面一个字都不动），口径同上。 */
export const UNIFIED_READ_DISABLE_STORAGE_KEY = 'jdb.unifiedReadDisabled';

export function isUnifiedReadEnabled(): boolean {
  if (!UNIFIED_READ_ENABLED) return false;
  try {
    return globalThis.localStorage?.getItem?.(UNIFIED_READ_DISABLE_STORAGE_KEY) !== '1';
  } catch {
    return true; // 无 localStorage 环境（测试/受限页）按开
  }
}

// ---------------------------------------------------------------------------
// 站点快照：SCAN 全量 + 旧库番号投影 → 合并索引 + 独立行（统计口径再按番号择优折单）
// SCAN 20000 封顶截断处置：沿用上限（与独立段一致），truncated 透传给快照消费方展示提示；
// 截断时合并视图只覆盖「已读取部分」，不静默谎称全量（理由与风险见批次报告）。
// ---------------------------------------------------------------------------

export interface UnifiedSiteSnapshot {
  siteIndex: SiteMergeIndex;
  /** 未与活旧库行同号/绑定的站点行（主表合并显示集合） */
  standalone: SiteMovieRecord[];
  /** standalone 再按规范化番号择优折单（首页统计口径：多站点同独立番号算一条） */
  standaloneDeduped: SiteMovieRecord[];
  truncated: boolean;
}

function emptySnapshot(): UnifiedSiteSnapshot {
  return {
    siteIndex: buildSiteMergeIndex([], []),
    standalone: [],
    standaloneDeduped: [],
    truncated: false,
  };
}

let snapshot: UnifiedSiteSnapshot = emptySnapshot();
let snapshotLoaded = false;
let snapshotPromise: Promise<UnifiedSiteSnapshot> | null = null;
/** 主表最近一次分页是否处于「站点行已并入」状态（独立段据此折叠防重复）。 */
let pageMergeActive = false;

export function isUnifiedPageMergeActive(): boolean {
  return pageMergeActive;
}

export function invalidateUnifiedReadCache(): void {
  snapshotLoaded = false;
  snapshotPromise = null;
}

/** 测试种子：直接注入快照数据（dom 测试以 vi.mock siteRecordsClient 为主，此钩子备用）。 */
export function __setUnifiedSnapshotForTests(records: SiteMovieRecord[], legacyEntries: LegacyCodeEntry[], truncated = false): void {
  const siteIndex = buildSiteMergeIndex(records, legacyEntries);
  const standalone = collectStandaloneSiteRecords(siteIndex);
  snapshot = { siteIndex, standalone, standaloneDeduped: dedupeStandaloneSiteRecordsByCode(standalone), truncated };
  snapshotLoaded = true;
  snapshotPromise = null;
}

async function loadSnapshot(refresh: boolean): Promise<UnifiedSiteSnapshot> {
  if (!isUnifiedReadEnabled()) {
    snapshot = emptySnapshot();
    snapshotLoaded = false;
    return snapshot;
  }
  if (!refresh && snapshotLoaded) return snapshot;
  if (!refresh && snapshotPromise) return snapshotPromise;
  const run = async (): Promise<UnifiedSiteSnapshot> => {
    try {
      const [scanRes, legacyEntries] = await Promise.all([
        fetchSiteMovieRecords(),
        fetchLegacyCodeEntries().catch(() => [] as LegacyCodeEntry[]),
      ]);
      const records = scanRes.success && Array.isArray(scanRes.records) ? scanRes.records : [];
      const siteIndex = buildSiteMergeIndex(records, legacyEntries);
      const standalone = collectStandaloneSiteRecords(siteIndex);
      snapshot = {
        siteIndex,
        standalone,
        standaloneDeduped: dedupeStandaloneSiteRecordsByCode(standalone),
        truncated: !!scanRes.truncated,
      };
      snapshotLoaded = true;
    } finally {
      if (snapshotPromise === pending) snapshotPromise = null;
    }
    return snapshot;
  };
  const pending = run();
  snapshotPromise = pending;
  return pending;
}

export function getUnifiedSiteIndex(): SiteMergeIndex {
  return snapshot.siteIndex;
}

/** 主表合并行当前快照的站点独立行集合（行内操作按 key 回查用）。 */
export function getUnifiedStandaloneRecords(): SiteMovieRecord[] {
  return snapshot.standalone;
}

// ---------------------------------------------------------------------------
// 首页统计合并
// ---------------------------------------------------------------------------

export interface UnifiedStatsDeps {
  loadLegacyStats?: () => Promise<ViewedStats>;
}

/**
 * 首页统计 = 旧库计数（墓碑已过滤）+ 站点去重行合并。
 * 降级：站点侧读失败 → 回退旧库口径（首页不能因新库读挂而挂）；旧库侧失败原样抛出
 * （由 homeStatsSnapshot 默认 loader 既有 catch 兜底为 0，与旧链一致）。
 */
export async function loadUnifiedStats(deps: UnifiedStatsDeps = {}): Promise<ViewedStats> {
  const loadLegacy = deps.loadLegacyStats || (async () => {
    const { dbViewedStats } = await import('../../dbClient');
    return dbViewedStats();
  });
  if (!isUnifiedReadEnabled()) return loadLegacy();
  const base = await loadLegacy();
  try {
    const snap = await loadSnapshot(false);
    return mergeViewedStats(base, snap.standaloneDeduped);
  } catch (err) {
    console.warn('[unifiedReadGateway] 站点快照读取失败，首页统计回退旧库口径:', err);
    return base;
  }
}

// ---------------------------------------------------------------------------
// 主表合并分页 provider（注入 createRecordsQueryRuntime.loadServerPage）
// ---------------------------------------------------------------------------

export interface CreateUnifiedServerPageProviderOptions {
  /** 旧链 provider（未注入时动态 import loadRecordsServerPage；测试可注入） */
  base?: UnifiedServerPageLoader;
  /** 额外禁用合并的谓词（番号库传来的是"当前筛选是不是两边都认"，标签/清单/高级这类只认本机记录的筛选下不并） */
  mergeAllowed?: () => boolean;
}

/**
 * PAGE 路径合并：旧库取 [0, offset+limit) 有序前缀（viewedPage 单遍扫描同得过滤后 total，BUG2 修复），
 * 站点独立行（筛选+择优折单后）转假行按同 (field, order) 排序，双有序序列归并出窗口。
 * 为什么前缀不用 keyRange seek：主表排序键 updatedAt/createdAt 上无法按「合并后 rank」定位——
 * 归并窗口必然消费两侧各自前 offset+limit 条，前缀方案两侧合计 O(offset+limit)+站点全量一次排序，
 * 已满足深页 8s 预算（见 viewedStatsTombstone 深页计时用例）。
 * QUERY 路径（搜索/标签/清单/高级/收藏/id-title 排序）与 kill-switch 关闭：原样透传旧链。
 */
/**
 * 本次筛选下，站点独立行是否会被并入主表分页。分页 provider 与站点段落折叠判定必须共用的唯一真源。
 * 段落若改读「上一次分页的副作用变量」，结论会滞后一轮：切走筛选再切回时站点行在段落与主表各显示一遍。
 * 入参字段与 queryRuntime.ts:86-95 交给 provider 的逐项对应，调用方须传同源取值。
 */
export function wouldMergeSiteRecordsIntoPage(
  input: ShouldUseRecordsQueryModeInput & { mergeAllowed?: boolean },
): boolean {
  if (!isUnifiedReadEnabled()) return false;
  if (input.mergeAllowed === false) return false;
  return !shouldUseRecordsQueryMode(input);
}

export function createUnifiedServerPageProvider(options: CreateUnifiedServerPageProviderOptions = {}): UnifiedServerPageLoader {
  return async (input: LoadRecordsServerPageInput): Promise<LoadRecordsServerPageResult> => {
    const parsed = parseRecordsSearchTokens(input.searchText);
    const mergeOn = wouldMergeSiteRecordsIntoPage({
      searchTerm: parsed.text,
      selectedTags: input.selectedTags,
      selectedListIds: input.selectedListIds,
      parsedTokens: parsed,
      advancedConditions: input.advancedConditions,
      sort: input.sort,
      favoritesFilterActive: input.favoritesFilterActive,
      mergeAllowed: options.mergeAllowed?.() !== false,
    });
    if (!mergeOn) {
      pageMergeActive = false;
      const base = options.base;
      return base ? base(input) : fallbackToBaseProvider(input);
    }

    const offset = Math.max(0, (input.currentPage - 1) * input.recordsPerPage);
    const limit = Math.max(1, input.recordsPerPage);
    const field: UnifiedSortField = input.sort?.orderBy === 'createdAt' ? 'createdAt' : 'updatedAt';
    const order = input.sort?.order || 'desc';

    // 旧库前缀：走同一 pageRecords 通道（消息/超时与旧链一致），一次窗口扫描拿 total+前缀。
    const legacyResp = await input.pageRecords(buildRecordsViewedPageParams({
      status: input.status,
      sort: { orderBy: field, order },
      offset: 0,
      limit: offset + limit,
    }));
    const legacyRows: VideoRecord[] = Array.isArray(legacyResp?.items) ? legacyResp.items : [];
    const legacyTotal = Number.isFinite(legacyResp?.total) ? Number(legacyResp.total) : 0;

    let snap: UnifiedSiteSnapshot;
    try {
      snap = await loadSnapshot(false);
    } catch (err) {
      console.warn('[unifiedReadGateway] 站点快照读取失败，本页回退旧库列表:', err);
      pageMergeActive = false;
      return {
        items: legacyRows.slice(offset, offset + limit),
        total: legacyTotal,
        durationMs: 0,
      };
    }

    // 主表合并集合：站点独立行也按番号择优折单（多站点同独立号显示一条，与统计口径一致；
    // 独立段旧链仍逐行展示全部站点行——差异是有意的，合并视图语义即「一号一条」）。
    const siteRows = sortUnifiedRows(
      dedupeStandaloneSiteRecordsByCode(filterSiteRecords(snap.standalone, {
        status: input.status === 'all' ? 'all' : String(input.status),
      })).map(toUnifiedSiteRow),
      field,
      order,
    );

    pageMergeActive = true;
    return {
      items: mergeSortedWindow({ legacyRows, siteRows, offset, limit, field, order }),
      total: legacyTotal + siteRows.length,
      durationMs: 0,
    };
  };
}

/** base 未显式注入时的旧链兜底（动态 import 防测试环境静态依赖成环）。 */
async function fallbackToBaseProvider(input: LoadRecordsServerPageInput): Promise<LoadRecordsServerPageResult> {
  const { loadRecordsServerPage } = await import('./serverPageProvider');
  return loadRecordsServerPage(input);
}
