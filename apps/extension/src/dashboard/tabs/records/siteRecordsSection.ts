/**
 * @file siteRecordsSection.ts
 * @description W5b-WP1 番号库「站点记录」独立段：挂载于旧库分页之后，展示未被旧库同号记录吸收的
 *              JavBus/MissAV 记录；行内操作只走 SITE_MOVIE:SET_STATUS / SET_FAVORITE，不跨域写旧库。
 *              partials 不在允许路径内，本段 DOM 全部由此模块动态创建、样式走行内。
 * @module dashboard/tabs/records
 */
import {
  buildSiteMergeIndex,
  buildLegacyRowSiteBadgeHtml,
  collectStandaloneSiteRecords,
  escapeSiteHtml,
  filterSiteRecords,
  paginateSiteRecords,
  siteDisplayName,
  sortSiteRecordsByUpdatedDesc,
  type LegacyBadgeRecord,
  type SiteMergeIndex,
} from './siteRecordsModel';
import { fetchLegacyCodeEntries, fetchSiteMovieRecords, setSiteMovieFavorite, setSiteMovieStatus } from './siteRecordsClient';
import { RECORDS_STATUS_ENTRIES } from './recordsStatusDictionary';
import type { ToastType } from '../../ui/toast';
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';

export interface SiteMergeFilterState {
  /** tag/series/maker/director/list/advanced/媒体库派生态等旧库专属筛选激活时 false */
  supported: boolean;
  /** supported=false 时给用户的降级提示 */
  reason: string;
  searchText: string;
  status: string;
  favoritesActive: boolean;
}

export interface SiteRecordsSectionOptions {
  /** 段落挂载点（.pagination-controls 的父容器，通常是 records 卡片主体） */
  mountParent: HTMLElement | null;
  /** 插入位置参照：优先挂到该元素之后，否则 append 到 mountParent 末尾 */
  mountAfter: HTMLElement | null;
  showMessage: (message: string, mode?: ToastType, duration?: number) => void;
  getMergeFilterState: () => SiteMergeFilterState;
  getRecordsPerPage: () => number;
  /** 站点数据变化后重渲旧库列表（补/撤旧库行来源徽标） */
  refreshLegacy: () => void;
}

const STORED_STATUS_OPTIONS = RECORDS_STATUS_ENTRIES.filter((entry) => entry.kind === 'stored');

function formatSiteDate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface SiteRecordsSectionController {
  load: () => Promise<void>;
  /** render() 漏斗接线：跟随当前筛选重渲段落（不重新拉数据） */
  refreshFilterState: () => void;
  /** 旧库行来源徽标；数据未就绪或无关联时返回空串（旧库 DOM 零变化） */
  getBadgeHtml: (record: LegacyBadgeRecord) => string;
  dispose: () => void;
}

export function createSiteRecordsSectionController(options: SiteRecordsSectionOptions): SiteRecordsSectionController {
  let root: HTMLElement | null = null;
  let index: SiteMergeIndex | null = null;
  let standalone: SiteMovieRecord[] = [];
  let pageRows: SiteMovieRecord[] = [];
  let page = 1;
  let totalPages = 1;
  let loading = false;
  let loadError = '';
  let truncated = false;
  let lastFilterSignature = '';

  function ensureRoot(): HTMLElement | null {
    if (root && root.isConnected) return root;
    const parent = options.mountParent;
    if (!parent) return null;
    const el = document.createElement('section');
    el.className = 'site-records-section';
    el.setAttribute('data-site-records', 'true');
    el.style.cssText = 'margin:12px 16px 16px;padding:12px 14px;border:1px solid rgba(128,128,128,.35);border-radius:10px;';
    if (options.mountAfter && options.mountAfter.parentNode === parent) {
      parent.insertBefore(el, options.mountAfter.nextSibling);
    } else {
      parent.appendChild(el);
    }
    el.addEventListener('change', onSectionChange);
    el.addEventListener('click', onSectionClick);
    root = el;
    return el;
  }

  function rowsByKey(): Map<string, SiteMovieRecord> {
    const map = new Map<string, SiteMovieRecord>();
    for (const record of pageRows) map.set(record.key, record);
    return map;
  }

  function renderRow(record: SiteMovieRecord): string {
    const site = siteDisplayName(record.ref?.siteId);
    const externalId = String(record.ref?.externalId || '');
    const statusOptions = STORED_STATUS_OPTIONS.map((entry) =>
      `<option value="${escapeSiteHtml(entry.value)}"${entry.value === record.status ? ' selected' : ''}>${escapeSiteHtml(entry.label)}</option>`).join('');
    const currentStatus = STORED_STATUS_OPTIONS.some((entry) => entry.value === record.status)
      ? ''
      : `<option value="${escapeSiteHtml(record.status)}" selected>${escapeSiteHtml(record.status)}</option>`;
    const title = record.title || '';
    const favoriteLabel = record.isFavorite ? '★' : '☆';
    return `<li class="site-record-row" data-site-key="${escapeSiteHtml(record.key)}" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 2px;border-bottom:1px solid rgba(128,128,128,.18);list-style:none;">`
      + `<span class="video-status site-source-badge site-source-badge-${escapeSiteHtml(String(record.ref?.siteId || ''))}" style="padding:1px 8px;border:1px solid rgba(128,128,128,.45);border-radius:10px;font-size:12px;" title="来自站点记录（不写入旧库）">${escapeSiteHtml(site)}</span>`
      + `<strong style="font-size:14px;">${escapeSiteHtml(externalId)}</strong>`
      + `<span class="site-record-title" style="flex:1;min-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeSiteHtml(title)}">${escapeSiteHtml(title)}</span>`
      + `<span class="site-record-updated" style="font-size:12px;opacity:.75;">${escapeSiteHtml(formatSiteDate(Number(record.updatedAt)))}</span>`
      + `<button type="button" class="site-record-favorite" data-site-key="${escapeSiteHtml(record.key)}" title="${record.isFavorite ? '取消收藏' : '收藏'}" style="border:none;background:none;cursor:pointer;font-size:15px;">${favoriteLabel}</button>`
      + `<select class="site-record-status" data-site-key="${escapeSiteHtml(record.key)}" title="站点状态（走 SITE_MOVIE 写路径）">${currentStatus}${statusOptions}</select>`
      + `</li>`;
  }

  function buildNote(state: SiteMergeFilterState): string {
    if (loading) return '<p class="site-records-note" style="margin:6px 0;font-size:13px;opacity:.8;">正在读取站点记录…</p>';
    if (loadError) return `<p class="site-records-note" style="margin:6px 0;font-size:13px;">站点记录读取失败：${escapeSiteHtml(loadError)} <button type="button" class="site-records-reload">重试</button></p>`;
    if (!state.supported) return `<p class="site-records-note" style="margin:6px 0;font-size:13px;opacity:.85;">${escapeSiteHtml(state.reason)}</p>`;
    return '';
  }

  function refreshFilterState(): void {
    const el = ensureRoot();
    if (!el) return;
    const state = options.getMergeFilterState();
    const signature = state.supported ? `${state.searchText}|${state.status}|${state.favoritesActive ? 1 : 0}` : '';
    if (signature !== lastFilterSignature) {
      lastFilterSignature = signature;
      page = 1;
    }
    const note = buildNote(state);
    if (note) {
      el.innerHTML = `<header style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${headerHtml(0)}</header>${note}`;
      return;
    }
    const filtered = sortSiteRecordsByUpdatedDesc(filterSiteRecords(standalone, {
      searchText: state.searchText,
      status: state.status,
      favoritesActive: state.favoritesActive,
    }));
    const perPage = Math.max(1, options.getRecordsPerPage());
    totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    page = Math.min(Math.max(1, page), totalPages);
    const paginated = paginateSiteRecords(filtered, page, perPage);
    pageRows = paginated.rows;
    const listHtml = pageRows.length
      ? `<ul class="site-records-list" style="margin:8px 0 0;padding:0;">${pageRows.map(renderRow).join('')}</ul>`
      : '<p class="site-records-empty" style="margin:8px 0;font-size:13px;opacity:.75;">没有匹配的站点记录。</p>';
    const pagerHtml = totalPages > 1
      ? `<footer class="site-records-pagination" style="display:flex;align-items:center;gap:10px;margin-top:8px;font-size:13px;">`
        + `<button type="button" class="site-records-page-prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>`
        + `<span>${page} / ${totalPages}</span>`
        + `<button type="button" class="site-records-page-next" ${page >= totalPages ? 'disabled' : ''}>下一页</button></footer>`
      : '';
    const truncatedNote = truncated
      ? '<p class="site-records-note" style="margin:6px 0 0;font-size:12px;opacity:.8;">站点记录超过 20000 条扫描上限，仅显示已读取部分。</p>'
      : '';
    el.innerHTML = `<header style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${headerHtml(paginated.total)}</header>${truncatedNote}${listHtml}${pagerHtml}`;
  }

  function headerHtml(total: number): string {
    return '<h3 style="margin:0;font-size:15px;flex:1;">站点记录（JavBus / MissAV）</h3>'
      + `<span class="site-records-total" style="font-size:13px;opacity:.8;">共 ${total} 条</span>`
      + '<button type="button" class="site-records-reload" title="重新读取站点记录" style="border:1px solid rgba(128,128,128,.4);background:none;border-radius:6px;padding:2px 8px;cursor:pointer;font-size:12px;">更新</button>';
  }

  function onSectionClick(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const reload = target.closest('.site-records-reload');
    if (reload) { void load(); return; }
    const prev = target.closest('.site-records-page-prev');
    if (prev) { if (page > 1) { page -= 1; refreshFilterState(); } return; }
    const next = target.closest('.site-records-page-next');
    if (next) { if (page < totalPages) { page += 1; refreshFilterState(); } return; }
    const favorite = target.closest('.site-record-favorite') as HTMLElement | null;
    if (favorite) {
      const record = rowsByKey().get(favorite.dataset.siteKey || '');
      if (record) void applyFavorite(record);
    }
  }

  function onSectionChange(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target || !target.classList || !target.classList.contains('site-record-status')) return;
    const record = rowsByKey().get(target.dataset.siteKey || '');
    const value = (target as HTMLSelectElement).value;
    if (record) void applyStatus(record, value);
  }

  function applyRowUpdate(record: SiteMovieRecord, movie: { status?: unknown; bindingRevision?: unknown; isFavorite?: unknown; updatedAt?: unknown } | undefined): void {
    if (typeof movie?.status === 'string') record.status = movie.status as SiteMovieRecord['status'];
    if (typeof movie?.bindingRevision === 'number') record.bindingRevision = movie.bindingRevision;
    if (typeof movie?.isFavorite === 'boolean') record.isFavorite = movie.isFavorite;
    if (typeof movie?.updatedAt === 'number') record.updatedAt = movie.updatedAt;
  }

  async function applyStatus(record: SiteMovieRecord, status: string): Promise<void> {
    try {
      const movie = await setSiteMovieStatus(record.ref, status, Number(record.bindingRevision ?? 0));
      applyRowUpdate(record, movie);
      refreshFilterState();
    } catch (error: any) {
      options.showMessage?.(error?.message || '站点状态写入失败', 'error');
      refreshFilterState();
    }
  }

  async function applyFavorite(record: SiteMovieRecord): Promise<void> {
    try {
      const movie = await setSiteMovieFavorite(record.ref, !record.isFavorite, Number(record.bindingRevision ?? 0));
      applyRowUpdate(record, movie);
      refreshFilterState();
    } catch (error: any) {
      options.showMessage?.(error?.message || '站点收藏写入失败', 'error');
      refreshFilterState();
    }
  }

  async function load(): Promise<void> {
    if (loading) return;
    loading = true;
    loadError = '';
    refreshFilterState();
    try {
      const [scan, legacyEntries] = await Promise.all([fetchSiteMovieRecords(), fetchLegacyCodeEntries()]);
      truncated = scan.truncated;
      index = buildSiteMergeIndex(scan.records, legacyEntries);
      standalone = collectStandaloneSiteRecords(index);
    } catch (error: any) {
      index = null;
      standalone = [];
      pageRows = [];
      loadError = error?.message || '未知错误';
    } finally {
      loading = false;
    }
    refreshFilterState();
    options.refreshLegacy();
  }

  function getBadgeHtml(record: LegacyBadgeRecord): string {
    if (!index) return '';
    return buildLegacyRowSiteBadgeHtml(record, index);
  }

  function dispose(): void {
    if (root) {
      root.removeEventListener('change', onSectionChange);
      root.removeEventListener('click', onSectionClick);
      root.remove();
    }
    root = null;
    index = null;
    standalone = [];
    pageRows = [];
  }

  return { load, refreshFilterState, getBadgeHtml, dispose };
}
