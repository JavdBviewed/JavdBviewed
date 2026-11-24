/**
 * @file siteRecordsSection.ts
 * @description W5b-WP1 番号库「站点记录」独立段：挂载于旧库分页之后，展示未被旧库同号记录吸收的
 *              JavBus/MissAV 记录；行内操作只走 SITE_MOVIE:SET_STATUS / SET_FAVORITE / DELETE，不跨域写旧库。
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
  siteRecordRowHtml,
  sortSiteRecordsByUpdatedDesc,
  type LegacyBadgeRecord,
  type SiteMergeIndex,
} from './siteRecordsModel';
import { deleteSiteMovieRecord, fetchLegacyCodeEntries, fetchSiteMovieRecords, setSiteMovieFavorite, setSiteMovieStatus } from './siteRecordsClient';
import { showConfirmationModal } from '../../ui/modal';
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
  /** 统一读视图（逻辑合并第 1 批）：独立站点行已并入主表时置 true，段落仅保留提示不重复渲染行。 */
  isStandaloneMergedIntoTable?: () => boolean;
  /** 站点行发生任意写（状态/收藏/删除）后通知宿主：主表合并行需据此失效快照并重渲。 */
  onSiteMutated?: () => void;
}

export interface SiteRecordsSectionController {
  load: () => Promise<void>;
  /** render() 漏斗接线：跟随当前筛选重渲段落（不重新拉数据） */
  refreshFilterState: () => void;
  /** 旧库行来源徽标；数据未就绪或无关联时返回空串（旧库 DOM 零变化） */
  getBadgeHtml: (record: LegacyBadgeRecord) => string;
  /** 主表合并行的行内动作接线（统一读视图下删除/收藏/状态入口的唯一可用路径） */
  bindMergedRowActions: (li: HTMLElement, record: SiteMovieRecord) => void;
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
    // 单一模板源在 siteRecordsModel.siteRecordRowHtml；主表合并行不传 withDeleteAction，输出逐字节不变
    return siteRecordRowHtml(record, { withDeleteAction: true });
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
    // 逻辑合并第 1 批：独立站点行已并入上方主表时，段落折叠为提示，避免重复展示。
    if (options.isStandaloneMergedIntoTable?.()) {
      const mergedNote = `<p class="site-records-note site-records-merged-note" style="margin:6px 0;font-size:13px;opacity:.85;">共 ${filtered.length} 条站点独立记录已并入上方番号库列表（统一读视图，kill-switch 关闭后回到本段展示）。</p>`
        + (truncated ? '<p class="site-records-note" style="margin:6px 0 0;font-size:12px;opacity:.8;">站点记录超过 20000 条扫描上限，仅并入已读取部分。</p>' : '');
      el.innerHTML = `<header style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${headerHtml(filtered.length)}</header>${mergedNote}`;
      pageRows = [];
      return;
    }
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
      return;
    }
    const remove = target.closest('.site-record-delete') as HTMLElement | null;
    if (remove) {
      const record = rowsByKey().get(remove.dataset.siteKey || '');
      // 绑定行本就不渲染删除按钮（口径统一在 siteRecordsModel），这里只是兜住手改 DOM 的极端情况。
      if (record && !record.legacyRecordId) confirmDelete(record);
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

  /** 写后收口：段落自刷 + 通知宿主刷新主表（统一读视图下同一份数据两处渲染）。 */
  function afterSiteWrite(): void {
    refreshFilterState();
    options.onSiteMutated?.();
  }

  async function applyStatus(record: SiteMovieRecord, status: string): Promise<void> {
    try {
      const movie = await setSiteMovieStatus(record.ref, status, Number(record.bindingRevision ?? 0));
      applyRowUpdate(record, movie);
      afterSiteWrite();
    } catch (error: any) {
      options.showMessage?.(error?.message || '站点状态写入失败', 'error');
      afterSiteWrite();
    }
  }

  async function applyFavorite(record: SiteMovieRecord): Promise<void> {
    try {
      const movie = await setSiteMovieFavorite(record.ref, !record.isFavorite, Number(record.bindingRevision ?? 0));
      applyRowUpdate(record, movie);
      afterSiteWrite();
    } catch (error: any) {
      options.showMessage?.(error?.message || '站点收藏写入失败', 'error');
      afterSiteWrite();
    }
  }

  // 删除确认走本页旧库删除先例（tabs/records.ts 的 showConfirmationModal），不用原生 confirm。
  function confirmDelete(record: SiteMovieRecord): void {
    showConfirmationModal({
      title: '删除站点记录',
      message: '删除这条站点记录？本机与其他设备的这条记录都会删除，无法恢复。',
      onConfirm: () => { void applyDelete(record); },
    });
  }

  async function applyDelete(record: SiteMovieRecord): Promise<void> {
    try {
      await deleteSiteMovieRecord(record.ref);
      standalone = standalone.filter((entry) => entry.key !== record.key);
      options.showMessage?.('已删除本机这条站点记录，其他设备将在同步后移除', 'success');
      afterSiteWrite();
    } catch (error: any) {
      options.showMessage?.(error?.message || '站点记录删除失败', 'error');
      afterSiteWrite();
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

  /**
   * 统一读视图合并行接线：段落委托只挂在自己的容器（el）上，主表里的合并行不在其子树内，
   * 导致「收藏/状态/删除」三个控件渲染出来却没有任何处理器。这里按行绑定同一套动作，
   * 记录对象由调用方（主表渲染器）直接给出，不走段落自己的 rowsByKey 索引。
   */
  function bindMergedRowActions(li: HTMLElement, record: SiteMovieRecord): void {
    li.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest('.site-record-favorite')) { void applyFavorite(record); return; }
      if (target.closest('.site-record-delete') && !record.legacyRecordId) confirmDelete(record);
    });
    li.addEventListener('change', (event) => {
      const target = event.target as HTMLElement | null;
      if (!target || !target.classList || !target.classList.contains('site-record-status')) return;
      void applyStatus(record, (target as HTMLSelectElement).value);
    });
  }

  return { load, refreshFilterState, getBadgeHtml, bindMergedRowActions, dispose };
}
