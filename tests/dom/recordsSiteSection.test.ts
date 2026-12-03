/**
 * @file recordsSiteSection.test.ts
 * @description 番号库站点记录：段落撤掉后不留任何版面、行上牌子只说站点名、行内与批量写都落这一站的通道 @module tests/dom
 */
import { describe, expect, it, vi } from 'vitest';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { VideoRecord } from '../../apps/extension/src/types';

const clientMock = vi.hoisted(() => ({
  fetchSiteMovieRecords: vi.fn(),
  fetchLegacyCodeEntries: vi.fn(),
  setSiteMovieStatus: vi.fn(),
  setSiteMovieFavorite: vi.fn(),
  deleteSiteMovieRecord: vi.fn(),
}));

vi.mock('../../apps/extension/src/dashboard/tabs/records/siteRecordsClient', () => clientMock);

// 删除确认沿用本页既有先例（ui/modal 的 showConfirmationModal）；替身记下参数供用例驱动 onConfirm。
const modalMock = vi.hoisted(() => ({ showConfirmationModal: vi.fn() }));
vi.mock('../../apps/extension/src/dashboard/ui/modal', () => modalMock);

import { createRecordsItemElement } from '../../apps/extension/src/dashboard/tabs/records/itemController';
import { createUnifiedServerPageProvider } from '../../apps/extension/src/dashboard/tabs/records/unifiedReadGateway';
import { toUnifiedSiteRow } from '../../apps/extension/src/dashboard/tabs/records/siteRecordsModel';
import {
  createSiteRecordsSectionController,
  type SiteRecordsSectionController,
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

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  controller: SiteRecordsSectionController;
  showMessage: ReturnType<typeof vi.fn>;
  refreshLegacy: ReturnType<typeof vi.fn>;
  onSiteMutated: ReturnType<typeof vi.fn>;
}

/** 站点记录现在只是这份数据的读取方与写通道，不再往页面上挂任何一块版面。 */
function createHarness(standaloneRows: SiteMovieRecord[], legacyEntries: any[] = []): Harness {
  document.body.innerHTML = '<div class="records-page"><ul class="video-list"></ul><div class="pagination-controls"><div class="pagination"></div></div></div>';
  const showMessage = vi.fn();
  const refreshLegacy = vi.fn();
  const onSiteMutated = vi.fn();
  const controller = createSiteRecordsSectionController({ showMessage, refreshLegacy, onSiteMutated });
  clientMock.fetchSiteMovieRecords.mockResolvedValue({ success: true, records: standaloneRows, truncated: false });
  clientMock.fetchLegacyCodeEntries.mockResolvedValue(legacyEntries);
  return { controller, showMessage, refreshLegacy, onSiteMutated };
}

/** 用真正的行模板渲染一条站点行（这条用例集要盯的就是"同一套模板"这件事）。 */
function renderSiteRow(record: SiteMovieRecord, overrides: Record<string, unknown> = {}, badgeHtml = ''): HTMLLIElement {
  const selectedRecordIds = new Set<string>();
  const row = createRecordsItemElement({
    record: toUnifiedSiteRow(record) as VideoRecord,
    viewMode: 'list',
    coversEnabled: false,
    selectedRecordIds,
    selectedTags: new Set<string>(),
    selectedListIds: new Set<string>(),
    listNameById: new Map<string, string>(),
    searchEngines: [],
    fallbackIconUrl: 'fallback.png',
    imageTooltipElement: document.createElement('div') as HTMLDivElement,
    coverObserver: { observe: vi.fn() },
    bindImageTooltip: vi.fn(),
    siteBadgeHtml: badgeHtml,
    onToggleRecordSelection: vi.fn(),
    onToggleTagFilter: vi.fn(),
    onToggleListFilter: vi.fn(),
    actionCallbacks: {
      onToggleFavorite: vi.fn(),
      onEdit: vi.fn(),
      onRefresh: vi.fn(),
      onDelete: vi.fn(),
      onOpenListPicker: vi.fn(),
    },
    escapeHtml: undefined,
    ...overrides,
  } as any);
  document.querySelector('.video-list')?.appendChild(row);
  return row;
}

describe('番号库站点记录：段落已撤', () => {
  it('读完数据后页面上一块站点版面都没有，也不留一句说明', async () => {
    const { controller } = createHarness([siteRecord('javbus', 'BBTU-999', { title: '样本' })]);
    await controller.load();
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.querySelector('[data-site-records]')).toBeNull();
    expect(document.querySelector('.site-records-note')).toBeNull();
    expect(document.querySelector('.site-records-total')).toBeNull();
    // 原来这块版面自带一套独立分页与「更新」按钮，撤壳后都不该还在
    expect(document.querySelector('.site-records-pagination')).toBeNull();
    expect(document.querySelector('.site-records-reload')).toBeNull();
    expect(document.body.textContent).not.toContain('站点记录');
    // 数据读取本身照旧（合并行与行上牌子都靠它）
    expect(controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-999', status: 'viewed' })).toContain('JavBus');
  });

  it('没有可显示的站点记录时也不留空白段', async () => {
    const { controller } = createHarness([]);
    await controller.load();
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.querySelector('.site-records-empty')).toBeNull();
    // 空数据时段落连容器都不该出现（不是"挂一块空壳在里面"）
    expect(document.body.querySelector('section')).toBeNull();
    expect(controller.getBadgeHtml({ id: 'v1', videoCode: 'ANY-1', status: 'viewed' })).toBe('');
  });

  it('读失败：安静退场，页面上不写"读取失败/重试"这类话', async () => {
    const { controller } = createHarness([]);
    clientMock.fetchSiteMovieRecords.mockRejectedValue(new Error('请在拓展的番号库查看站点记录'));
    await controller.load();
    expect(document.querySelector('.site-records-note')).toBeNull();
    expect(document.body.textContent).not.toContain('读取失败');
    expect(controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-123' })).toBe('');
  });

  it('筛到只剩本机记录的那一类条件下，页面同样不留任何一段说明', async () => {
    const { controller } = createHarness([siteRecord('javbus', 'BBTU-999')]);
    await controller.load();
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.body.textContent).not.toContain('暂不');
    expect(document.body.textContent).not.toContain('统一读视图');
    expect(document.body.textContent).not.toContain('kill-switch');
    expect(document.body.textContent).not.toContain('旧库');
  });

  it('dispose 之后依旧什么都不留（撤壳不靠回收兜底）', async () => {
    const { controller } = createHarness([siteRecord('javbus', 'BBTU-999')]);
    await controller.load();
    controller.dispose();
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.querySelector('[data-site-records]')).toBeNull();
  });
});

describe('番号库行上的来源牌子', () => {
  it('牌子上只有站点名，状态说法在悬停里', async () => {
    const { controller } = createHarness([siteRecord('javbus', 'BBTU-123', { status: 'browsed' })], [{ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }]);
    await controller.load();
    const badge = controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' });
    const visible = badge.replace(/<span[^>]*>/, '').replace(/<\/span>/, '');
    expect(visible).toBe('JavBus');
    expect(badge).toContain('这一站（JavBus）记的是「已浏览」，本机记的是「已观看」');
    expect(controller.getBadgeHtml({ id: 'v2', videoCode: 'ZZZ-1', status: 'viewed' })).toBe('');
  });

  it('牌子挂到真实行上时，一行只出现一处状态说法', async () => {
    const record = siteRecord('javbus', 'BBTU-123', { status: 'browsed' });
    const { controller } = createHarness([record], [{ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }]);
    await controller.load();
    const row = createRecordsItemElement({
      record: { id: 'v1', videoCode: 'BBTU-123', title: '样本', status: 'viewed', createdAt: 1, updatedAt: 2 } as VideoRecord,
      viewMode: 'list',
      coversEnabled: false,
      selectedRecordIds: new Set<string>(),
      selectedTags: new Set<string>(),
      selectedListIds: new Set<string>(),
      listNameById: new Map<string, string>(),
      searchEngines: [],
      fallbackIconUrl: 'fallback.png',
      imageTooltipElement: null,
      coverObserver: null,
      onToggleRecordSelection: vi.fn(),
      onToggleTagFilter: vi.fn(),
      onToggleListFilter: vi.fn(),
      siteBadgeHtml: controller.getBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }),
      actionCallbacks: {
        onToggleFavorite: vi.fn(), onEdit: vi.fn(), onRefresh: vi.fn(), onDelete: vi.fn(), onOpenListPicker: vi.fn(),
      },
    } as any);
    expect(row.querySelector('.video-status.status-viewed')?.textContent).toBe('已观看');
    expect(row.querySelector('.site-source-badge')?.textContent).toBe('JavBus');
    // 牌子上不再重复写一遍状态（原来那行会同时出现「已观看」和「JavBus·已浏览」）
    expect(row.textContent).not.toContain('已浏览');
  });
});

describe('站点行走同一套行模板并能被选中', () => {
  it('渲染成普通行：有 .video-item、行键进 data-record-id、显示的是番号不是内部键', async () => {
    const record = siteRecord('missav', 'SSIS-001', { title: '样本标题' });
    const { controller } = createHarness([record]);
    await controller.load();
    const row = renderSiteRow(record, {}, controller.getBadgeHtml({ id: `site:${record.key}`, videoCode: 'SSIS-001', status: 'browsed' }));
    expect(row.classList.contains('video-item')).toBe(true);
    expect(row.classList.contains('site-record-row')).toBe(false);
    expect(row.dataset.recordId).toBe('site:' + JSON.stringify(['site', 1, 'missav', 'movie', 'SSIS-001']));
    expect(row.querySelector('.video-id-container')?.textContent).toContain('SSIS-001');
    expect(row.textContent).not.toContain('site:');
    expect(row.querySelector('.video-title')?.textContent).toBe('样本标题');
    expect(row.querySelector('.site-source-badge')?.textContent).toBe('MissAV');
  });

  it('点这一行会走选中（批量勾选与卡片视图同一条路）', () => {
    const onToggleRecordSelection = vi.fn();
    const row = renderSiteRow(siteRecord('javbus', 'BBTU-999'), { onToggleRecordSelection });
    row.click();
    expect(onToggleRecordSelection).toHaveBeenCalledTimes(1);
    expect(String(onToggleRecordSelection.mock.calls[0][0])).toBe('site:' + JSON.stringify(['site', 1, 'javbus', 'movie', 'BBTU-999']));
  });

  it('切卡片视图时这一行也长成一张卡片', () => {
    const record = siteRecord('javbus', 'BBTU-999', { title: '样本' });
    const selectedRecordIds = new Set([`site:${record.key}`]);
    const row = renderSiteRow(record, { viewMode: 'card', coversEnabled: true, selectedRecordIds });
    expect(row.classList.contains('video-item')).toBe(true);
    expect(row.classList.contains('selected')).toBe(true);
    expect(row.querySelector('.video-content-wrapper')).toBeTruthy();
    expect(row.querySelector('.video-cover') || row.querySelector('.video-cover-placeholder') || row.querySelector('img')).toBeTruthy();
  });

  it('做不到的动作置灰并说清原因，不给点了没反应的假按钮', () => {
    const actionCallbacks = {
      onToggleFavorite: vi.fn(), onEdit: vi.fn(), onRefresh: vi.fn(), onDelete: vi.fn(), onOpenListPicker: vi.fn(),
    };
    const row = renderSiteRow(siteRecord('javbus', 'BBTU-999'), { actionCallbacks });
    const edit = row.querySelector('.edit-button') as HTMLButtonElement;
    const refresh = row.querySelector('.sync-button') as HTMLButtonElement;
    const addToList = row.querySelector('.add-to-list-btn') as HTMLButtonElement;
    expect(edit.disabled).toBe(true);
    expect(refresh.disabled).toBe(true);
    expect(addToList.disabled).toBe(true);
    expect(edit.title).toContain('JavBus');
    expect(refresh.title).toBeTruthy();
    expect(addToList.title).toContain('清单');
    edit.click();
    refresh.click();
    addToList.click();
    expect(actionCallbacks.onEdit).not.toHaveBeenCalled();
    expect(actionCallbacks.onRefresh).not.toHaveBeenCalled();
    expect(actionCallbacks.onOpenListPicker).not.toHaveBeenCalled();
  });

  it('收藏与删除这两个按钮没绑本机写口（写了会凭空多一条本机记录）', () => {
    const actionCallbacks = {
      onToggleFavorite: vi.fn(), onEdit: vi.fn(), onRefresh: vi.fn(), onDelete: vi.fn(), onOpenListPicker: vi.fn(),
    };
    const row = renderSiteRow(siteRecord('javbus', 'BBTU-999'), { actionCallbacks });
    (row.querySelector('.favorite-button') as HTMLButtonElement).click();
    (row.querySelector('.delete-button') as HTMLButtonElement).click();
    expect(actionCallbacks.onToggleFavorite).not.toHaveBeenCalled();
    expect(actionCallbacks.onDelete).not.toHaveBeenCalled();
  });

  it('已经跟着本机记录的站点行没有能点的删除按钮', () => {
    const row = renderSiteRow(siteRecord('javbus', 'BBTU-998', { legacyRecordId: 'v1' }));
    const del = row.querySelector('.delete-button') as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    expect(del.title).toContain('要删请删本机那一条');
  });
});

// 站点记录并进列表这件事有两个取值（编译期常量 + 一个隐藏项）。两边都要落地的真相只有一个：
// 开着 → 站点行就在列表里；关掉 → 就是不进列表；两种情况下都不许出现第二块版面或一句解释。
describe('两种取值下的页面结果', () => {
  function fakePageRecords(rows: Array<{ id: string; updatedAt: number }>) {
    return vi.fn(async (params: { limit: number }) => ({
      items: [...rows].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, params.limit),
      total: rows.length,
    }));
  }

  function serverInput(pageRecords: ReturnType<typeof fakePageRecords>) {
    return {
      currentPage: 1,
      recordsPerPage: 10,
      searchText: '',
      status: 'all',
      sort: { orderBy: 'updatedAt', order: 'desc' },
      selectedTags: new Set<string>(),
      selectedListIds: new Set<string>(),
      listNameById: new Map<string, string>(),
      advancedConditions: [],
      favoritesFilterActive: false,
      queryRecords: vi.fn(async () => ({ items: [], total: 0 })),
      pageRecords,
    } as any;
  }

  it('开着：站点行就在列表里，页面上没有第二块版面', async () => {
    const record = siteRecord('javbus', 'ON-1', { title: '开着的那条', updatedAt: 50 });
    const { controller } = createHarness([record], [{ id: 'v1', videoCode: 'OFF-1', status: 'viewed' }]);
    await controller.load();
    const pageRecords = fakePageRecords([{ id: 'v1', updatedAt: 40 }]);
    const res = await createUnifiedServerPageProvider()(serverInput(pageRecords));
    for (const item of res.items) {
      document.querySelector('.video-list')?.appendChild(createRecordsItemElement({
        record: item as VideoRecord,
        viewMode: 'list',
        coversEnabled: false,
        selectedRecordIds: new Set<string>(),
        selectedTags: new Set<string>(),
        selectedListIds: new Set<string>(),
        listNameById: new Map<string, string>(),
        searchEngines: [],
        fallbackIconUrl: 'fallback.png',
        imageTooltipElement: null,
        coverObserver: null,
        onToggleRecordSelection: vi.fn(),
        onToggleTagFilter: vi.fn(),
        onToggleListFilter: vi.fn(),
        siteBadgeHtml: controller.getBadgeHtml(item as VideoRecord),
        actionCallbacks: { onToggleFavorite: vi.fn(), onEdit: vi.fn(), onRefresh: vi.fn(), onDelete: vi.fn(), onOpenListPicker: vi.fn() },
      } as any));
    }
    expect(res.items.map((item: any) => item.id)).toEqual(['site:' + record.key, 'v1']);
    expect(document.querySelectorAll('.video-list .video-item')).toHaveLength(2);
    expect(document.querySelector('.video-list .site-source-badge')?.textContent).toBe('JavBus');
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.querySelector('.site-records-pagination')).toBeNull();
  });

  it('关掉：这一站那条就是不进列表，页面上同样一块空白版面都没有', async () => {
    globalThis.localStorage?.setItem('jdb.unifiedReadDisabled', '1');
    const record = siteRecord('javbus', 'OFF-2', { title: '关掉的那条', updatedAt: 50 });
    const { controller } = createHarness([record], [{ id: 'v1', videoCode: 'ON-1', status: 'viewed' }]);
    await controller.load();
    // 关掉之后走的就是原来那条取数路（base），这里用一个只回本机行的 base 顶上去
    const base = vi.fn(async () => ({ items: [{ id: 'v1', videoCode: 'ON-1', status: 'viewed', updatedAt: 40, createdAt: 40 }], total: 1, durationMs: 0 }));
    const res = await createUnifiedServerPageProvider({ base })(serverInput(fakePageRecords([])));
    expect(res.items.map((item: any) => item.id)).toEqual(['v1']);
    expect(base).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.site-records-section')).toBeNull();
    expect(document.querySelector('.site-records-note')).toBeNull();
    expect(document.body.textContent).not.toContain('站点记录');
    globalThis.localStorage?.removeItem('jdb.unifiedReadDisabled');
  });
});

describe('站点行的写通道', () => {
  it('接线后的收藏按钮点在行上就走 SITE_MOVIE:SET_FAVORITE 并通知宿主', async () => {
    const record = siteRecord('javbus', 'MERGE-FAV', { isFavorite: false });
    const { controller, onSiteMutated } = createHarness([]);
    clientMock.setSiteMovieFavorite.mockResolvedValue({ isFavorite: true, bindingRevision: 4 });
    await controller.load();
    const row = renderSiteRow(record);
    controller.bindMergedRowActions(row, record);
    (row.querySelector('.favorite-button') as HTMLButtonElement).click();
    await flush();
    expect(clientMock.setSiteMovieFavorite).toHaveBeenCalledWith(record.ref, true, 3);
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
    expect(record.isFavorite).toBe(true);
  });

  it('接线后的删除钮走本页确认框，确认后才写', async () => {
    const record = siteRecord('javbus', 'MERGE-DEL');
    const { controller, onSiteMutated, showMessage } = createHarness([]);
    let captured: any = null;
    modalMock.showConfirmationModal.mockImplementation((opts: any) => { captured = opts; });
    clientMock.deleteSiteMovieRecord.mockResolvedValue(undefined);
    await controller.load();
    const row = renderSiteRow(record);
    controller.bindMergedRowActions(row, record);
    (row.querySelector('.delete-button') as HTMLButtonElement).click();
    expect(modalMock.showConfirmationModal).toHaveBeenCalledTimes(1);
    expect(captured).toBeTruthy();
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
    captured.onConfirm();
    await flush();
    expect(clientMock.deleteSiteMovieRecord).toHaveBeenCalledWith(record.ref);
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
    expect(showMessage).toHaveBeenCalledWith('已删掉这条记录，其他设备同步后会一并没有', 'success');
  });

  it('批量改状态对站点行生效：走 SITE_MOVIE:SET_STATUS，带上这一行的修订号', async () => {
    const record = siteRecord('javbus', 'BATCH-STATUS', { status: 'browsed' });
    const { controller } = createHarness([record]);
    clientMock.setSiteMovieStatus.mockResolvedValue({ status: 'viewed', bindingRevision: 4 });
    await controller.load();
    await controller.applyStatusById(`site:${record.key}`, 'viewed');
    expect(clientMock.setSiteMovieStatus).toHaveBeenCalledWith(record.ref, 'viewed', 3);
    expect(record.status).toBe('viewed');
  });

  it('批量改状态遇到已经不在这台机器上的行：报错交给批量流程按条计', async () => {
    const { controller } = createHarness([]);
    await controller.load();
    await expect(controller.applyStatusById('site:' + JSON.stringify(['site', 1, 'javbus', 'movie', 'GONE']), 'viewed')).rejects.toThrow('已经不在这台机器上');
  });

  it('批量删除：先验一遍再动手，有一条跟着本机记录就整批不删', async () => {
    const free = siteRecord('javbus', 'BATCH-FREE');
    const bound = siteRecord('missav', 'BATCH-BOUND', { legacyRecordId: 'v9' });
    const { controller } = createHarness([free, bound], [{ id: 'v9', videoCode: 'BATCH-BOUND', status: 'viewed' }]);
    clientMock.deleteSiteMovieRecord.mockResolvedValue(undefined);
    await controller.load();
    // bound 命中了活的本机行，不进独立集合；这里直接按 key 从索引取它，验的是"先验后删"这条规矩
    await expect(controller.deleteByIds([`site:${free.key}`, `site:${bound.key}`])).rejects.toThrow('要删请删本机那一条');
    expect(clientMock.deleteSiteMovieRecord).not.toHaveBeenCalled();
  });

  it('批量删除能删的那几条逐条写站点通道', async () => {
    const first = siteRecord('javbus', 'BATCH-A');
    const second = siteRecord('missav', 'BATCH-B');
    const { controller } = createHarness([first, second]);
    clientMock.deleteSiteMovieRecord.mockResolvedValue(undefined);
    await controller.load();
    await controller.deleteByIds([`site:${first.key}`, `site:${second.key}`]);
    expect(clientMock.deleteSiteMovieRecord).toHaveBeenNthCalledWith(1, first.ref);
    expect(clientMock.deleteSiteMovieRecord).toHaveBeenNthCalledWith(2, second.ref);
  });

  it('行内写失败只提示一句，宿主仍会刷新（不留半改状态）', async () => {
    const record = siteRecord('javbus', 'MERGE-FAIL');
    const { controller, showMessage, onSiteMutated } = createHarness([]);
    clientMock.setSiteMovieFavorite.mockRejectedValue(new Error('版本冲突'));
    await controller.load();
    const row = renderSiteRow(record);
    controller.bindMergedRowActions(row, record);
    (row.querySelector('.favorite-button') as HTMLButtonElement).click();
    await flush();
    expect(showMessage).toHaveBeenCalledWith('版本冲突', 'error');
    expect(onSiteMutated).toHaveBeenCalledTimes(1);
  });
});
