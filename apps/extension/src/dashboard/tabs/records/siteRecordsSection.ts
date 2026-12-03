/**
 * @file siteRecordsSection.ts
 * @description 番号库的站点记录读取与写接线。
 *              站点记录不再单独占一段版面——它和本机记录走同一套行模板，所以这里只留三件事：
 *              读（load）、给行补来源牌子（getBadgeHtml）、把行内动作接到这一站的写通道（bindMergedRowActions）。
 *              写只走 SITE_MOVIE:SET_STATUS / SET_FAVORITE / DELETE，不跨域改本机记录。
 * @module dashboard/tabs/records
 */
import {
  buildLegacyRowSiteBadgeHtml,
  buildSiteMergeIndex,
  collectStandaloneSiteRecords,
  isUnifiedSiteRowId,
  UNIFIED_SITE_ROW_ID_PREFIX,
  SITE_ROW_BOUND_DELETE_REASON,
  type LegacyBadgeRecord,
  type SiteMergeIndex,
} from './siteRecordsModel';
import { deleteSiteMovieRecord, fetchLegacyCodeEntries, fetchSiteMovieRecords, setSiteMovieFavorite, setSiteMovieStatus } from './siteRecordsClient';
import { showConfirmationModal } from '../../ui/modal';
import type { ToastType } from '../../ui/toast';
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
import type { VideoRecord } from '../../../types';

export interface SiteRecordsSectionOptions {
  showMessage: (message: string, mode?: ToastType, duration?: number) => void;
  /** 站点数据到位后重渲列表（补/撤行上的来源牌子）。 */
  refreshLegacy: () => void;
  /** 站点行发生行内写（收藏/删除）后通知宿主：合并行要据此失效快照并重渲。 */
  onSiteMutated?: () => void;
}

export interface SiteRecordsSectionController {
  load: () => Promise<void>;
  /** 行上的来源牌子；数据没到位或没有关联时返回空串（那一行的 DOM 一个字都不变）。 */
  getBadgeHtml: (record: LegacyBadgeRecord) => string;
  /** 主表站点行的行内动作接线：收藏、删除走这一站的写通道。 */
  bindMergedRowActions: (li: HTMLElement, record: SiteMovieRecord) => void;
  /** 批量改状态：写失败抛出，由批量流程按条计数。不触发单行重渲（整批结束由宿主刷）。 */
  applyStatusById: (rowId: string, status: VideoRecord['status']) => Promise<void>;
  /** 批量删除：先验一遍再动手，有一行删不了就整批不删（不删一半留一半）。 */
  deleteByIds: (rowIds: string[]) => Promise<void>;
  dispose: () => void;
}

export function createSiteRecordsSectionController(options: SiteRecordsSectionOptions): SiteRecordsSectionController {
  let index: SiteMergeIndex | null = null;
  let standalone: SiteMovieRecord[] = [];
  let loading = false;

  /** 按行 id 回查站点记录：先看独立行集合，再看合并索引（同号折单被折掉的那一条走索引）。 */
  function findSiteRecordById(rowId: string): SiteMovieRecord | undefined {
    if (!isUnifiedSiteRowId(rowId)) return undefined;
    const key = rowId.slice(UNIFIED_SITE_ROW_ID_PREFIX.length);
    const fromStandalone = standalone.find((record) => record.key === key);
    if (fromStandalone) return fromStandalone;
    if (!index) return undefined;
    const maps = [index.siteByNormCode, index.siteByLegacyId];
    for (const map of maps) {
      for (const list of map.values()) {
        const hit = list.find((record) => record.key === key);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  function applyRowUpdate(record: SiteMovieRecord, movie: { status?: unknown; bindingRevision?: unknown; isFavorite?: unknown; updatedAt?: unknown } | undefined): void {
    if (typeof movie?.status === 'string') record.status = movie.status as SiteMovieRecord['status'];
    if (typeof movie?.bindingRevision === 'number') record.bindingRevision = movie.bindingRevision;
    if (typeof movie?.isFavorite === 'boolean') record.isFavorite = movie.isFavorite;
    if (typeof movie?.updatedAt === 'number') record.updatedAt = movie.updatedAt;
  }

  async function writeStatus(record: SiteMovieRecord, status: string): Promise<void> {
    const movie = await setSiteMovieStatus(record.ref, status, Number(record.bindingRevision ?? 0));
    applyRowUpdate(record, movie);
  }

  async function writeFavorite(record: SiteMovieRecord): Promise<void> {
    const movie = await setSiteMovieFavorite(record.ref, !record.isFavorite, Number(record.bindingRevision ?? 0));
    applyRowUpdate(record, movie);
  }

  async function writeDelete(record: SiteMovieRecord): Promise<void> {
    await deleteSiteMovieRecord(record.ref);
    standalone = standalone.filter((entry) => entry.key !== record.key);
  }

  /** 行内写完：通知宿主失效快照并重渲（同一份数据只在一处显示，不各刷各的）。 */
  function afterInlineWrite(): void {
    options.onSiteMutated?.();
  }

  async function applyStatusById(rowId: string, status: VideoRecord['status']): Promise<void> {
    const record = findSiteRecordById(rowId);
    if (!record) throw new Error('这一条已经不在这台机器上了');
    await writeStatus(record, String(status));
  }

  async function deleteByIds(rowIds: string[]): Promise<void> {
    const records: SiteMovieRecord[] = [];
    for (const rowId of rowIds) {
      const record = findSiteRecordById(rowId);
      if (!record) throw new Error('这一条已经不在这台机器上了');
      if (record.legacyRecordId) throw new Error(SITE_ROW_BOUND_DELETE_REASON);
      records.push(record);
    }
    for (const record of records) await writeDelete(record);
  }

  async function applyDelete(record: SiteMovieRecord): Promise<void> {
    try {
      await writeDelete(record);
      options.showMessage?.('已删掉这条记录，其他设备同步后会一并没有', 'success');
    } catch (error: any) {
      options.showMessage?.(error?.message || '这条记录没删掉', 'error');
    }
    afterInlineWrite();
  }

  // 删除确认沿用本页既有先例（tabs/records.ts 用 showConfirmationModal，不用原生 confirm）。
  function confirmDelete(record: SiteMovieRecord): void {
    showConfirmationModal({
      title: '删除这条记录',
      message: '删掉后这台机器和其他设备上的这条记录都会没有，恢复不了。',
      onConfirm: () => { void applyDelete(record); },
    });
  }

  async function applyFavorite(record: SiteMovieRecord): Promise<void> {
    try {
      await writeFavorite(record);
    } catch (error: any) {
      options.showMessage?.(error?.message || '这条记录的收藏没改上', 'error');
    }
    afterInlineWrite();
  }

  async function load(): Promise<void> {
    if (loading) return;
    loading = true;
    try {
      const [scan, legacyEntries] = await Promise.all([fetchSiteMovieRecords(), fetchLegacyCodeEntries()]);
      index = buildSiteMergeIndex(scan.records, legacyEntries);
      standalone = collectStandaloneSiteRecords(index);
    } catch (error: any) {
      // 读不到就安静退场：牌子不补、站点行不进列表，界面上一个字都不写；只在控制台留一条给排查用。
      console.warn('[records] 站点记录没读到，这次列表里就只有本机记录:', error?.message || error);
      index = null;
      standalone = [];
    } finally {
      loading = false;
    }
    options.refreshLegacy();
  }

  function getBadgeHtml(record: LegacyBadgeRecord): string {
    if (!index) return '';
    return buildLegacyRowSiteBadgeHtml(record, index);
  }

  /**
   * 主表站点行的行内动作接线。行模板里这两个按钮没绑本机动作（见 actionButtonsController 的
   * `hostWired`），写在这里接；已跟着本机记录的行没有删除按钮，也就接不到删除。
   */
  function bindMergedRowActions(li: HTMLElement, record: SiteMovieRecord): void {
    const favorite = li.querySelector('.action-button.favorite-button') as HTMLButtonElement | null;
    favorite?.addEventListener('click', (event) => {
      event.stopPropagation();
      void applyFavorite(record);
    });
    const remove = li.querySelector('.action-button.delete-button') as HTMLButtonElement | null;
    remove?.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!record.legacyRecordId) confirmDelete(record);
    });
  }

  function dispose(): void {
    index = null;
    standalone = [];
  }

  return { load, getBadgeHtml, bindMergedRowActions, applyStatusById, deleteByIds, dispose };
}
