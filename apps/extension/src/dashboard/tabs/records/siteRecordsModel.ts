/**
 * @file siteRecordsModel.ts
 * @description W5b-WP1 番号库多站点合并展示的纯合并层：旧库(DB:VIEWED_*)与站点新域(SITE_MOVIE:* / movieStates)
 *              的同号匹配、来源徽标、独立段筛选排序分页。只读，不触碰任何旧库写路径。
 * @module dashboard/tabs/records
 */
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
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

const SITE_DISPLAY_NAMES: Record<string, string> = {
  javdb: 'JavDB',
  javbus: 'JavBus',
  missav: 'MissAV',
};

export function siteDisplayName(siteId: unknown): string {
  const key = String(siteId || '');
  return SITE_DISPLAY_NAMES[key] || key || '站点';
}

const BADGE_STYLE = 'display:inline-flex;align-items:center;gap:4px;margin-left:6px;padding:1px 7px;border:1px solid rgba(128,128,128,.45);border-radius:10px;font-size:11px;line-height:16px;vertical-align:middle;white-space:nowrap;';

function buildBadgeChip(record: SiteMovieRecord, legacyStatus?: string): string {
  const site = siteDisplayName(record.ref?.siteId);
  const siteStatus = labelOf(record.status);
  const differs = Boolean(legacyStatus) && record.status !== legacyStatus;
  const title = differs
    ? `站点(${site})状态: ${siteStatus}；旧库状态: ${labelOf(legacyStatus)}`
    : `来自 ${site}，状态: ${siteStatus}`;
  return `<span class="video-status site-source-badge site-source-badge-${escapeSiteHtml(String(record.ref?.siteId || ''))}" style="${BADGE_STYLE}" title="${escapeSiteHtml(title)}">${escapeSiteHtml(site)}·${escapeSiteHtml(siteStatus)}</span>`;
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

/** 独立段行徽标（站点名 chip 由段落行模板使用 siteDisplayName 单列呈现）。 */
export function siteRecordStatusLabel(record: SiteMovieRecord): string {
  return labelOf(record.status);
}
