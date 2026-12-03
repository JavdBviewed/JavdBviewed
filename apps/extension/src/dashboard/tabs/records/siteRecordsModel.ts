/**
 * @file siteRecordsModel.ts
 * @description 番号库把站点记录（SITE_MOVIE:* / movieStates）与本机记录（DB:VIEWED_*）并到一处的纯合并层：
 *              同号判定、行上的来源牌子、站点行进主表时的假行与排序窗口、这一行能做哪些动作。
 *              全部只读纯函数，不写任何一侧的库；取数与开关在 unifiedReadGateway.ts。
 * @module dashboard/tabs/records
 */
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
import type { VideoRecord } from '../../../types';
import { VIDEO_STATUS } from '../../../utils/config';
// 站点显示名统一走 shared 出口，番号库不再手抄一份站点名单（抄漏一次，界面就露出原始英文键）。
import { siteDisplayName } from '../../../shared/records/siteDisplayName';
import type { RecordsActionButtonCapability, RecordsActionButtonKind } from './actionButtonsController';
import { labelOf } from './recordsStatusDictionary';

/** DB:VIEWED_CODE_INDEX 投影行 */
export interface LegacyCodeEntry {
  id: string;
  videoCode: string;
  status?: string;
}

/** 徽标注入所需的旧库记录最小形态 */
export interface LegacyBadgeRecord {
  id: string;
  videoCode?: string;
  status?: string;
}

export interface SiteMergeIndex {
  /** 规范化番号 -> 站点记录（同号可来自多个站点） */
  siteByNormCode: Map<string, SiteMovieRecord[]>;
  /** 旧库记录 id -> 通过 legacyRecordId 绑定的站点记录 */
  siteByLegacyId: Map<string, SiteMovieRecord[]>;
  legacyNormCodes: Set<string>;
  legacyIds: Set<string>;
}

export function normSiteCode(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function escapeSiteHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildSiteMergeIndex(records: SiteMovieRecord[], legacyEntries: LegacyCodeEntry[]): SiteMergeIndex {
  const siteByNormCode = new Map<string, SiteMovieRecord[]>();
  const siteByLegacyId = new Map<string, SiteMovieRecord[]>();
  const legacyNormCodes = new Set<string>();
  const legacyIds = new Set<string>();
  for (const entry of legacyEntries) {
    if (!entry || typeof entry.id !== 'string') continue;
    legacyIds.add(entry.id);
    const code = normSiteCode(entry.videoCode);
    if (code) legacyNormCodes.add(code);
  }
  for (const record of records) {
    if (!record || !record.ref) continue;
    const code = normSiteCode(record.ref.externalId);
    if (code) pushMap(siteByNormCode, code, record);
    if (typeof record.legacyRecordId === 'string' && record.legacyRecordId) {
      pushMap(siteByLegacyId, record.legacyRecordId, record);
    }
  }
  return { siteByNormCode, siteByLegacyId, legacyNormCodes, legacyIds };
}

function pushMap(map: Map<string, SiteMovieRecord[]>, key: string, value: SiteMovieRecord): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** 同号合并判定：站点番号命中旧库番号，或站点行显式绑定旧库 id。 */
export function isSiteRowMergedIntoLegacy(record: SiteMovieRecord, index: SiteMergeIndex): boolean {
  const code = normSiteCode(record.ref?.externalId);
  if (code && index.legacyNormCodes.has(code)) return true;
  if (typeof record.legacyRecordId === 'string' && record.legacyRecordId && index.legacyIds.has(record.legacyRecordId)) return true;
  return false;
}

/** 站点独立段数据 = 未被旧库同号记录吸收的行。 */
export function collectStandaloneSiteRecords(index: SiteMergeIndex): SiteMovieRecord[] {
  const all: SiteMovieRecord[] = [];
  const seen = new Set<string>();
  for (const list of index.siteByNormCode.values()) {
    for (const record of list) {
      if (seen.has(record.key)) continue;
      seen.add(record.key);
      all.push(record);
    }
  }
  for (const list of index.siteByLegacyId.values()) {
    for (const record of list) {
      if (seen.has(record.key)) continue;
      seen.add(record.key);
      all.push(record);
    }
  }
  return all.filter((record) => !isSiteRowMergedIntoLegacy(record, index));
}

export interface SiteRowFilterOptions {
  searchText?: string;
  status?: string;
  favoritesActive?: boolean;
}

/** 与旧库列表同语义的轻量筛选：搜索=番号/标题子串，状态精确匹配，收藏布尔。 */
export function filterSiteRecords(records: SiteMovieRecord[], options: SiteRowFilterOptions): SiteMovieRecord[] {
  const search = (options.searchText || '').trim().toLowerCase();
  const status = options.status && options.status !== 'all' ? options.status : '';
  return records.filter((record) => {
    if (status && record.status !== status) return false;
    if (options.favoritesActive && !record.isFavorite) return false;
    if (!search) return true;
    const code = String(record.ref?.externalId || '').toLowerCase();
    const title = String(record.title || '').toLowerCase();
    return code.includes(search) || title.includes(search);
  });
}

export function sortSiteRecordsByUpdatedDesc(records: SiteMovieRecord[]): SiteMovieRecord[] {
  return [...records].sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
}

export function paginateSiteRecords(records: SiteMovieRecord[], page: number, perPage: number): { rows: SiteMovieRecord[]; total: number } {
  const total = records.length;
  const size = Math.max(1, perPage || 1);
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, page || 1), pageCount);
  const start = (current - 1) * size;
  return { rows: records.slice(start, start + size), total };
}

const BADGE_STYLE = 'display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding:1px 7px;border:1px solid rgba(128,128,128,.45);border-radius:10px;font-size:11px;line-height:16px;vertical-align:middle;white-space:nowrap;';

/**
 * 来源牌子：一行里只说一次状态，所以牌子上**只有站点名**，这一站记的状态放进悬停。
 * 与本机记的不一致时，悬停里把两边都说清楚（大白话，不用内部词），免得用户以为看错行了。
 */
function buildBadgeChip(record: SiteMovieRecord, legacyStatus?: string): string {
  const site = siteDisplayName(record.ref?.siteId);
  const siteStatus = labelOf(record.status);
  const differs = Boolean(legacyStatus) && record.status !== legacyStatus;
  const title = differs
    ? `这一站（${site}）记的是「${siteStatus}」，本机记的是「${labelOf(legacyStatus)}」`
    : `来自 ${site}，这一站记的是「${siteStatus}」`;
  return `<span class="video-status site-source-badge site-source-badge-${escapeSiteHtml(String(record.ref?.siteId || ''))}" style="${BADGE_STYLE}" title="${escapeSiteHtml(title)}">${escapeSiteHtml(site)}</span>`;
}

/**
 * 旧库行来源徽标：站点记录与旧库行同号（或由 legacyRecordId 绑定）时叠加，
 * 状态不一致时通过 title 提示差异。无关联返回空串——旧库 DOM 逐字节不变。
 */
export function buildLegacyRowSiteBadgeHtml(record: LegacyBadgeRecord, index: SiteMergeIndex): string {
  const seen = new Set<string>();
  const chips: string[] = [];
  const candidates: SiteMovieRecord[] = [];
  const code = normSiteCode(record.videoCode);
  if (code) candidates.push(...(index.siteByNormCode.get(code) || []));
  candidates.push(...(index.siteByLegacyId.get(record.id) || []));
  for (const siteRecord of candidates) {
    if (seen.has(siteRecord.key)) continue;
    seen.add(siteRecord.key);
    chips.push(buildBadgeChip(siteRecord, record.status));
  }
  return chips.join('');
}

// ============================================================================
// 统一读视图纯模型（首页统计合并 + 主表合并分页 + 站点行动作能力）。
// 全部纯函数零 IO；取数/缓存/kill-switch 见 unifiedReadGateway.ts。
// ============================================================================

/** 站点独立行在主表中的假旧库行 id 前缀（渲染/批选防御判定用） */
export const UNIFIED_SITE_ROW_ID_PREFIX = 'site:';

/** 这一行的 id 是不是站点行（批量动作分流只看这一个前缀，别处不再各自比字符串）。 */
export function isUnifiedSiteRowId(rowId: unknown): rowId is string {
  return typeof rowId === 'string' && rowId.startsWith(UNIFIED_SITE_ROW_ID_PREFIX);
}

/**
 * 选中项按"站点行 / 本机行"分流：两批各走自己的写通道（SITE_MOVIE:* 与 DB:VIEWED_*），
 * 混在一起交给任何一边都会出事——交给本机写会凭空多出一条 `site:…` 的记录，
 * 交给站点写则根本找不到那条本机记录。
 */
export function splitSiteRowIds(ids: readonly string[]): { siteIds: string[]; legacyIds: string[] } {
  const siteIds: string[] = [];
  const legacyIds: string[] = [];
  for (const id of ids) {
    if (isUnifiedSiteRowId(id)) siteIds.push(id);
    else legacyIds.push(id);
  }
  return { siteIds, legacyIds };
}

export interface UnifiedSiteVideoRow extends VideoRecord {
  unifiedSource: 'site';
  unifiedSiteRecord: SiteMovieRecord;
}

/**
 * 站点记录 → 主表 VideoRecord 形假行。
 * createdAt 代理：新域 SiteMovieRecord 无 createdAt 字段（shared/protocols/siteMovie.ts），
 * 一切写入统一 bump updatedAt（localMovieService.ts:124-126 附近 next.updatedAt=Date.now()），
 * 故以 updatedAt 代理 createdAt；渲染侧遇到 unifiedSource='site' 走站点行模板，不触碰旧库写 action。
 */
export function toUnifiedSiteRow(record: SiteMovieRecord): UnifiedSiteVideoRow {
  const time = Number(record.updatedAt) || 0;
  return {
    id: UNIFIED_SITE_ROW_ID_PREFIX + record.key,
    title: String(record.title || ''),
    status: record.status,
    videoCode: String(record.ref?.externalId || ''),
    createdAt: time,
    updatedAt: time,
    isFavorite: record.isFavorite === true,
    // 人工钉住是记在「这一条」身上的（与旧库行同字段同形状）：这里不透传，
    // 站点行上钉过的「已入库/真实已看」在合并视图里就凭空失效，命中只能回落到资料库判定。
    ...(record.mediaStateOverrides ? { mediaStateOverrides: record.mediaStateOverrides } : {}),
    unifiedSource: 'site',
    unifiedSiteRecord: record,
  };
}

export function isUnifiedSiteRow(row: VideoRecord | null | undefined): row is UnifiedSiteVideoRow {
  return (row as UnifiedSiteVideoRow | null | undefined)?.unifiedSource === 'site';
}

/** 站点行「信息更全」打分（冲突择优用，见 pickInformativeSiteRow）。 */
function siteRowCompleteness(record: SiteMovieRecord): number {
  let score = 0;
  if (record.title) score += 2;
  if (record.statusChoice) score += 1;
  if (typeof record.isFavorite === 'boolean') score += 1;
  if (record.favoritedAt) score += 1;
  if (record.listIds?.length) score += 1;
  if (record.categories?.length) score += 1;
  return score;
}

/**
 * 同号多站点行冲突择优。先例：indexedDbViewedStatus.viewedStatusGetManyFolded（issue#51）
 * 对大小写折叠双键取 getAllKeys 顺序首条——那依赖索引遍历序，跨双库合并不稳定。
 * 本函数把同类冲突精化为确定性择优：信息更全者胜；平手取 updatedAt 新者；再平手按 key 字典序。
 */
export function pickInformativeSiteRow(a: SiteMovieRecord, b: SiteMovieRecord): SiteMovieRecord {
  const diff = siteRowCompleteness(a) - siteRowCompleteness(b);
  if (diff !== 0) return diff > 0 ? a : b;
  const du = Number(a.updatedAt || 0) - Number(b.updatedAt || 0);
  if (du !== 0) return du > 0 ? a : b;
  return String(a.key) <= String(b.key) ? a : b;
}

/** 统计去重：同规范化番号（normSiteCode 大小写折叠）的多个站点行折成一条（择优胜出）；无番号行各自保留。 */
export function dedupeStandaloneSiteRecordsByCode(records: SiteMovieRecord[]): SiteMovieRecord[] {
  const byCode = new Map<string, SiteMovieRecord>();
  const codeless: SiteMovieRecord[] = [];
  for (const record of records) {
    if (!record) continue;
    const code = normSiteCode(record.ref?.externalId);
    if (!code) {
      codeless.push(record);
      continue;
    }
    const existing = byCode.get(code);
    byCode.set(code, existing ? pickInformativeSiteRow(existing, record) : record);
  }
  return [...Array.from(byCode.values()), ...codeless];
}

export interface UnifiedViewedStats {
  total: number;
  byStatus: Record<string, number>;
  last7Days: number;
  last30Days: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 首页统计合并：旧库计数（已过滤墓碑，见 indexedDb.viewedStats BUG1 修复）+ 站点独立行（去重后）。
 * 口径说明：
 *  - 「同番号双库记录算一条」：活旧库行优先——collectStandaloneSiteRecords 已把命中旧库番号
 *    （或 legacyRecordId 绑定活行）的站点行排除；本函数入口再按番号择优折单，处理多站点同号。
 *    墓碑旧行不在 DB:VIEWED_CODE_INDEX 投影内（router 过滤 deletedAt），故「已删旧行 + 同号站点行」
 *    的站点行保持独立、计入统计，等价于「回收站记录不计，新库同号记录接棒」。
 *  - last7/30：新域无 createdAt，用 updatedAt 入窗做「窗内新增/更新」近似（创建行首轮 updatedAt=
 *    创建时刻；后续更新也会入窗，口径偏「活跃」而非「新增」——批次 1 明示的取舍）。
 *  - 空番号站点行无法按号去重，按独立条计入总数与状态桶。
 */
export function mergeViewedStats(
  legacy: UnifiedViewedStats,
  standaloneDeduped: SiteMovieRecord[],
  now: number = Date.now(),
): UnifiedViewedStats {
  const byStatus: Record<string, number> = { ...(legacy.byStatus || {}) };
  let total = Number(legacy.total) || 0;
  let last7Days = Number(legacy.last7Days) || 0;
  let last30Days = Number(legacy.last30Days) || 0;
  const last7 = now - 7 * DAY_MS;
  const last30 = now - 30 * DAY_MS;
  for (const record of standaloneDeduped) {
    total += 1;
    const status = String(record.status || '');
    if (status === VIDEO_STATUS.VIEWED || status === VIDEO_STATUS.BROWSED || status === VIDEO_STATUS.WANT) {
      byStatus[status] = (Number(byStatus[status]) || 0) + 1;
    }
    const updatedAt = Number(record.updatedAt || 0);
    if (updatedAt > 0 && updatedAt >= last7) last7Days += 1;
    if (updatedAt > 0 && updatedAt >= last30) last30Days += 1;
  }
  return { total, byStatus, last7Days, last30Days };
}

export type UnifiedSortField = 'updatedAt' | 'createdAt';

function unifiedSortValue(row: VideoRecord, field: UnifiedSortField): number {
  // 站点假行 createdAt→updatedAt 代理（toUnifiedSiteRow 注释同源口径）
  if (isUnifiedSiteRow(row)) return Number(row.updatedAt || 0);
  return Number((row as any)[field] || 0);
}

export interface MergeWindowInput {
  /** 旧库前缀行：与 siteRows 同 (field, order) 有序（gateway 用 viewedPage offset=0 limit=offset+limit 取得） */
  legacyRows: VideoRecord[];
  /** 站点独立行（筛选后、假行形态）、同序 */
  siteRows: VideoRecord[];
  offset: number;
  limit: number;
  field: UnifiedSortField;
  order: 'asc' | 'desc';
}

/**
 * 双有序序列归并取 [offset, offset+limit) 窗口。O(offset+limit)。
 * 同值并列（rank tie）旧库行优先——跨列表等时间戳时的确定性次序（分页翻页窗口稳定不重叠不丢行）。
 * 两列表各自内部保持自身顺序（各自即按同一 comparator 有序）。
 */
export function mergeSortedWindow(input: MergeWindowInput): VideoRecord[] {
  const { legacyRows, siteRows, offset, limit, field, order } = input;
  const take = Math.max(0, limit | 0);
  const skip = Math.max(0, offset | 0);
  const end = skip + take;
  const out: VideoRecord[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  const before = (a: VideoRecord, b: VideoRecord): boolean => {
    const va = unifiedSortValue(a, field);
    const vb = unifiedSortValue(b, field);
    if (va === vb) return false; // 平手：走 legacy-first 规则
    return order === 'asc' ? va < vb : va > vb;
  };
  while (k < end && (i < legacyRows.length || j < siteRows.length)) {
    let pickLegacy: boolean;
    if (i >= legacyRows.length) pickLegacy = false;
    else if (j >= siteRows.length) pickLegacy = true;
    else pickLegacy = !before(siteRows[j], legacyRows[i]); // 站点行严格更靠前才取站点，平手取旧库
    const row = pickLegacy ? legacyRows[i++] : siteRows[j++];
    if (k >= skip) out.push(row);
    k += 1;
  }
  return out;
}

/** 按统一 comparator 排序假行（gateway 站点前缀用；与 mergeSortedWindow 同一 tie 规则）。 */
export function sortUnifiedRows(rows: VideoRecord[], field: UnifiedSortField, order: 'asc' | 'desc'): VideoRecord[] {
  return [...rows].sort((a, b) => {
    const va = unifiedSortValue(a, field);
    const vb = unifiedSortValue(b, field);
    if (va !== vb) return order === 'asc' ? va - vb : vb - va;
    const aSite = isUnifiedSiteRow(a) ? 1 : 0;
    const bSite = isUnifiedSiteRow(b) ? 1 : 0;
    if (aSite !== bSite) return aSite - bSite; // tie：旧库在前（mergeSortedWindow 同规则）
    return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  });
}

// ----- 站点行在统一行模板里的动作能力（按能力给，做不到的照实说明，不摆假按钮） -----

/**
 * 站点行和本机记录走同一套行模板，但可用的写通道不一样：
 * 这一行只有「收藏」和「删除」两条能落地，编辑资料/刷新源数据/加清单都落不到它身上。
 * 落不到的按钮置灰，并在悬停里点名是哪一站、说清为什么——口径与演员卡片那个同步按钮一致（actors/cardViewModel.ts）。
 */
function siteRowDisabledActionReasons(site: string): Readonly<Partial<Record<RecordsActionButtonKind, string>>> {
  return {
    edit: `这一条是 ${site} 记的，资料要回 ${site} 改，本机这边改不了`,
    refresh: `刷新是回原站重新取资料，${site} 记的这一条取不了`,
    addToList: `清单是本机自己的归类，${site} 记的这一条暂时进不了清单`,
  };
}

/** 已经跟着本机某条记录的站点行不给单独的删除入口：要删请删本机那一条，不然两处会各说一套。 */
export const SITE_ROW_BOUND_DELETE_REASON = '这一条跟着本机那条记录走，要删请删本机那一条';

export function siteRowActionCapability(record: SiteMovieRecord): RecordsActionButtonCapability {
  const disabledReasons: Partial<Record<RecordsActionButtonKind, string>> = { ...siteRowDisabledActionReasons(siteDisplayName(record.ref?.siteId)) };
  const hostWired: RecordsActionButtonKind[] = ['favorite'];
  if (record.legacyRecordId) {
    disabledReasons.delete = SITE_ROW_BOUND_DELETE_REASON;
  } else {
    hostWired.push('delete');
  }
  return { disabledReasons, hostWired };
}
