/**
 * @file recordsSiteSection.test.ts
 * @description W5b-WP1 番号库站点记录独立段：合并分段、行内 SITE_MOVIE 写路由、徽标透传与降级提示 @module tests/dom
 */
import { describe, expect, it, vi } from 'vitest';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';

const clientMock = vi.hoisted(() => ({
  fetchSiteMovieRecords: vi.fn(),
  fetchLegacyCodeEntries: vi.fn(),
  setSiteMovieStatus: vi.fn(),
  setSiteMovieFavorite: vi.fn(),
  deleteSiteMovieRecord: vi.fn(),
}));

vi.mock('../../apps/extension/src/dashboard/tabs/records/siteRecordsClient', () => clientMock);

// 删除确认与本页旧库删除先例一致走 ui/modal 的 showConfirmationModal；替身记录参数供用例驱动 onConfirm。
const modalMock = vi.hoisted(() => ({ showConfirmationModal: vi.fn() }));
vi.mock('../../apps/extension/src/dashboard/ui/modal', () => modalMock);

import { siteRecordRowHtml } from '../../apps/extension/src/dashboard/tabs/records/siteRecordsModel';
import {
  createSiteRecordsSectionController,
  type SiteMergeFilterState,
} from '../../apps/extension/src/dashboard/tabs/records/siteRecordsSection';

function siteRecord(siteId: string, externalId: string, extra: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  return {
    key: JSON.stringify(['site', 1, siteId, 'movie', externalId]),
    schemaVersion: 1,
    ref: { siteId, kind: 'movie', externalId },
    status: 'browsed',
    updatedAt: Date.UTC(2026, 0, 2),
    bindingRevision: 3,
    ...extra,
  } as SiteMovieRecord;
}

function defaultState(overrides: Partial<SiteMergeFilterState> = {}): SiteMergeFilterState {
  return { supported: true, reason: '', searchText: '', status: 'all', favoritesActive: false, ...overrides };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness(standaloneRows: SiteMovieRecord[], legacyEntries: any[] = []) {
  document.body.innerHTML = '<div class="records-page"><div class="pagination-controls"><div class="pagination"></div></div></div>';
  const mountParent = document.querySelector('.records-page') as HTMLElement;
  const mountAfter = document.querySelector('.pagination') as HTMLElement;
  const showMessage = vi.fn();
  let state = defaultState();
  const controller = createSiteRecordsSectionController({
    mountParent,
    mountAfter,
    showMessage,
    getMergeFilterState: () => state,
    getRecordsPerPage: () => 20,
    refreshLegacy: vi.fn(),
  });
  clientMock.fetchSiteMovieRecords.mockResolvedValue({ success: true, records: standaloneRows, truncated: false });
  clientMock.fetchLegacyCodeEntries.mockResolvedValue(legacyEntries);
  return { controller, mountParent, showMessage, setState: (next: Partial<SiteMergeFilterState>) => { state = defaultState(next); } };
}

describe('site records section', () => {
  it('mounts after the legacy pagination and renders only standalone rows', async () => {
    const rows = [
      siteRecord('javbus', 'BBTU-999', { title: 'Gamma' }),
      siteRecord('missav', 'ssis-001', { title: 'Beta', updatedAt: Date.UTC(2026, 0, 3) }),
    ];
    const { controller, mountParent } = createHarness(rows);
    await controller.load();
    const section = mountParent.querySelector('.site-records-section') as HTMLElement;
    expect(section).toBeTruthy();
    expect(section.previousElementSibling?.className).toBe('pagination-controls');
    const listItems = section.querySelectorAll('.site-record-row');
    expect(listItems).toHaveLength(2);
    // updatedAt desc：missav 在前，站点显示名 MissAV
    expect(listItems[0].querySelector('strong')?.textContent).toBe('ssis-001');
    expect(listItems[0].querySelector('.site-source-badge')?.textContent).toBe('MissAV');
    expect(section.querySelector('.site-records-total')?.textContent).toContain('2');
    controller.dispose();
    expect(mountParent.querySelector('.site-records-section')).toBeNull();
  });

  it('badge for legacy rows reflects merged site records; unrelated legacy rows stay clean', async () => {
    const merged = siteRecord('javbus', 'BBTU-123', { status: 'browsed' });
    const { controller } = createHarness([merged], [{ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }]);
    await controller.load();
    const badge = controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' });
    expect(badge).toContain('JavBus');
    expect(badge).toContain('已浏览');
    expect(controller.getBadgeHtml({ id: 'v2', videoCode: 'ZZZ-1', status: 'viewed' })).toBe('');
  });

  it('routes status change through SITE_MOVIE:SET_STATUS and updates the row in place', async () => {
    const row = siteRecord('javbus', 'BBTU-999');
    const { controller, mountParent } = createHarness([row]);
    clientMock.setSiteMovieStatus.mockResolvedValue({ status: 'viewed', bindingRevision: 4, updatedAt: Date.UTC(2026, 0, 5) });
    await controller.load();
    const select = mountParent.querySelector('.site-record-status') as HTMLSelectElement;
    select.value = 'viewed';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(clientMock.setSiteMovieStatus).toHaveBeenCalledWith({ siteId: 'javbus', kind: 'movie', externalId: 'BBTU-999' }, 'viewed', 3);
    const reread = mountParent.querySelector('.site-record-status') as HTMLSelectElement;
    expect(reread.value).toBe('viewed');
    // bindingRevision 已推进：后续收藏用新 revision
    clientMock.setSiteMovieFavorite.mockResolvedValue({ isFavorite: true, bindingRevision: 5 });
    (mountParent.querySelector('.site-record-favorite') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(clientMock.setSiteMovieFavorite).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'BBTU-999' }), true, 4);
    expect(mountParent.querySelector('.site-record-favorite')?.textContent).toBe('★');
  });

  it('write failure surfaces a toast and keeps the section usable', async () => {
    const { controller, mountParent, setState } = createHarness([siteRecord('javbus', 'BBTU-999')]);
    clientMock.setSiteMovieStatus.mockRejectedValue(new Error('版本冲突'));
    await controller.load();
    const select = mountParent.querySelector('.site-record-status') as HTMLSelectElement;
    select.value = 'want';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(mountParent.querySelectorAll('.site-record-row')).toHaveLength(1);
    setState({ searchText: 'nope' });
    controller.refreshFilterState();
    expect(mountParent.querySelector('.site-records-empty')?.textContent).toContain('没有匹配');
  });

  it('row delete: click opens the page-precedent confirmation modal, onConfirm deletes and drops the row', async () => {
    const row = siteRecord('javbus', 'BBTU-999');
    const { controller, mountParent, showMessage } = createHarness([row]);
    await controller.load();
    const button = mountParent.querySelector('.site-record-delete') as HTMLElement;
    expect(button).toBeTruthy();
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();
    expect(modalMock.showConfirmationModal).toHaveBeenCalledTimes(1);
    const opts = modalMock.showConfirmationModal.mock.calls[0][0];
    expect(opts.title).toBe('删除站点记录');
    expect(opts.message).toBe('删除这条站点记录？本机与其他设备的这条记录都会删除，无法恢复。');
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
    clientMock.deleteSiteMovieRecord.mockResolvedValue(undefined);
    opts.onConfirm();
    await flush();
    expect(clientMock.deleteSiteMovieRecord).toHaveBeenCalledWith({ siteId: 'javbus', kind: 'movie', externalId: 'BBTU-999' });
    expect(mountParent.querySelector('.site-record-row')).toBeNull();
    expect(showMessage).toHaveBeenCalledWith('已删除本机这条站点记录，其他设备将在同步后移除', 'success');
  });

  it('bound rows render no delete action — the legacy library stays the only authority', async () => {
    // 带 legacyRecordId 的行是旧库在本域的镜像：给它删除入口等于绕开单一权威，
    // 要删得走旧库自己的删除（那里已有墓碑与跨端传播）。
    const row = siteRecord('javbus', 'BBTU-998', { legacyRecordId: 'legacy-1' });
    const { controller, mountParent } = createHarness([row]);
    await controller.load();
    expect(mountParent.querySelector('.site-record-row')).toBeTruthy();
    expect(mountParent.querySelector('.site-record-delete')).toBeNull();
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
  });

  it('hides the list with a hint when an unsupported legacy-only filter is active', async () => {
    const { controller, mountParent, setState } = createHarness([siteRecord('javbus', 'BBTU-999')]);
    await controller.load();
    setState({ supported: false, reason: '已启用标签筛选，站点记录暂不合并显示。' });
    controller.refreshFilterState();
    expect(mountParent.querySelector('.site-records-note')?.textContent).toContain('暂不合并显示');
    expect(mountParent.querySelector('.site-records-list')).toBeNull();
  });

  it('paginates standalone rows independently from the legacy table', async () => {
    const rows = [siteRecord('javbus', 'AA-1'), siteRecord('javbus', 'AA-2')];
    document.body.innerHTML = '<div class="records-page"><div class="pagination-controls"><div class="pagination"></div></div></div>';
    const mountParent = document.querySelector('.records-page') as HTMLElement;
    const mountAfter = document.querySelector('.pagination') as HTMLElement;
    const controller = createSiteRecordsSectionController({
      mountParent,
      mountAfter,
      showMessage: vi.fn(),
      getMergeFilterState: () => defaultState(),
      getRecordsPerPage: () => 1,
      refreshLegacy: vi.fn(),
    });
    clientMock.fetchSiteMovieRecords.mockResolvedValue({ success: true, records: rows, truncated: false });
    clientMock.fetchLegacyCodeEntries.mockResolvedValue([]);
    await controller.load();
    expect(mountParent.querySelector('.site-records-page-next')).toBeTruthy();
    expect(mountParent.querySelector('.site-record-row strong')?.textContent).toBe('AA-1');
    (mountParent.querySelector('.site-records-page-next') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(mountParent.querySelector('.site-record-row strong')?.textContent).toBe('AA-2');
    expect((mountParent.querySelector('.site-records-page-next') as HTMLButtonElement).disabled).toBe(true);
    expect((mountParent.querySelector('.site-records-page-prev') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an error note with retry when the scan fails', async () => {
    document.body.innerHTML = '<div class="records-page"><div class="pagination-controls"><div class="pagination"></div></div></div>';
    const mountParent = document.querySelector('.records-page') as HTMLElement;
    const controller = createSiteRecordsSectionController({
      mountParent,
      mountAfter: document.querySelector('.pagination') as HTMLElement,
      showMessage: vi.fn(),
      getMergeFilterState: () => defaultState(),
      getRecordsPerPage: () => 20,
      refreshLegacy: vi.fn(),
    });
    clientMock.fetchSiteMovieRecords.mockRejectedValue(new Error('请在拓展的番号库查看站点记录'));
    clientMock.fetchLegacyCodeEntries.mockResolvedValue([]);
    await controller.load();
    expect(controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-123' })).toBe('');
    const note = mountParent.querySelector('.site-records-note');
    expect(note?.textContent).toContain('站点记录读取失败');
    expect(note?.querySelector('.site-records-reload')).toBeTruthy();
  });
});


// ---------------------------------------------------------------------------
// 统一读视图合并行：主表里的站点行不在段落容器子树内，段落委托覆盖不到。
// 这批用例锁「逐行接线」这条唯一可用路径：收藏/状态/删除都能落写，且宿主收到刷新通知。
// ---------------------------------------------------------------------------
describe('unified merged row actions', () => {
  function createMergedHarness(record: SiteMovieRecord) {
    document.body.innerHTML = '<div class="records-page"><div class="pagination-controls"><div class="pagination"></div></div></div>';
    const showMessage = vi.fn();
    const onSiteMutated = vi.fn();
    const controller = createSiteRecordsSectionController({
      mountParent: document.querySelector('.records-page') as HTMLElement,
      mountAfter: document.querySelector('.pagination') as HTMLElement,
      showMessage,
      getMergeFilterState: () => defaultState(),
      getRecordsPerPage: () => 20,
      refreshLegacy: vi.fn(),
      onSiteMutated,
    });
    clientMock.fetchSiteMovieRecords.mockResolvedValue({ success: true, records: [], truncated: false });
    clientMock.fetchLegacyCodeEntries.mockResolvedValue([]);
    // 合并行由主表渲染器提供，段落自己的 rowsByKey 里并没有这条记录。
    const host = document.createElement('ul');
    host.innerHTML = siteRecordRowHtml(record, { withDeleteAction: true });
    const li = host.firstElementChild as HTMLLIElement;
    document.body.appendChild(li);
    controller.bindMergedRowActions(li, record);
    return { controller, li, onSiteMutated, showMessage };
  }

  it('favorite click writes through the passed record and notifies the host', async () => {
    const record = siteRecord('javbus', 'MERGE-FAV', { isFavorite: false });
    const { controller, li, onSiteMutated } = createMergedHarness(record);
    clientMock.setSiteMovieFavorite.mockResolvedValue({ isFavorite: true, bindingRevision: 4 });
    (li.querySelector('.site-record-favorite') as HTMLElement).click();
    await flush();
    expect(clientMock.setSiteMovieFavorite).toHaveBeenCalledWith(record.ref, true, 3);
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
    expect(record.isFavorite).toBe(true);
    controller.dispose();
  });

  it('status change writes through the passed record and notifies the host', async () => {
    const record = siteRecord('javbus', 'MERGE-STATUS', { status: 'browsed' });
    const { controller, li, onSiteMutated } = createMergedHarness(record);
    clientMock.setSiteMovieStatus.mockResolvedValue({ status: 'viewed', bindingRevision: 4 });
    const select = li.querySelector('.site-record-status') as HTMLSelectElement;
    select.value = 'viewed';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(clientMock.setSiteMovieStatus).toHaveBeenCalledWith(record.ref, 'viewed', 3);
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
    expect(record.status).toBe('viewed');
    controller.dispose();
  });

  it('delete click opens the confirmation modal and the confirmed write notifies the host', async () => {
    const record = siteRecord('javbus', 'MERGE-DEL');
    const { controller, li, onSiteMutated } = createMergedHarness(record);
    let captured: any = null;
    modalMock.showConfirmationModal.mockImplementation((opts: any) => { captured = opts; });
    clientMock.deleteSiteMovieRecord.mockResolvedValue(undefined);
    (li.querySelector('.site-record-delete') as HTMLElement).click();
    expect(modalMock.showConfirmationModal).toHaveBeenCalledTimes(1);
    expect(captured?.title).toBe('删除站点记录');
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
    captured.onConfirm();
    await flush();
    expect(clientMock.deleteSiteMovieRecord).toHaveBeenCalledWith(record.ref);
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('bound merged row renders no delete button; a hand-injected one is still inert', async () => {
    const record = siteRecord('javbus', 'MERGE-BOUND', { legacyRecordId: 'v1' });
    const { controller, li, onSiteMutated } = createMergedHarness(record);
    expect(li.querySelector('.site-record-delete')).toBeNull();
    const injected = document.createElement('button');
    injected.className = 'site-record-delete';
    li.appendChild(injected);
    injected.click();
    await flush();
    expect(modalMock.showConfirmationModal).not.toHaveBeenCalled();
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
    expect(onSiteMutated).not.toHaveBeenCalled();
    controller.dispose();
  });
});
