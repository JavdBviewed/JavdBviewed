import { STATE } from '../state';
import { VIDEO_STATUS, STORAGE_KEYS } from '../../utils/config';
import { getValue, saveSettings } from '../../utils/storage';
import { saveSettingsTopLevelDelta, type SettingsDeltaWriter } from '../../utils/settingsDelta';

// 10-21 A 组：records 页内保存迁顶层键 delta 原语——只写本页负责的顶层键，
// 写前紧贴重读 raw，不再整包写 STATE.settings 快照（抹掉网络/后台窗口内并发落盘的其他节）。
const settingsDeltaWriter: SettingsDeltaWriter = {
    readRawSettings: () => getValue(STORAGE_KEYS.SETTINGS, undefined),
    getMergedSettings: async () => ({ ...STATE.settings }),
    saveSettings,
};
import type { VideoRecord, VideoStatus } from '../../types';
import { showMessage } from '../ui/toast';
import { showConfirmationModal } from '../ui/modal';
import { dbViewedPage, dbViewedStats, dbViewedDelete, dbViewedBulkDelete, dbViewedQuery, dbViewedPut, dbViewedGet, dbViewedFallbackMigrate, dbViewedCount } from '../dbClient';
import { dbListsGetAllNormalized, dbViewedPatchList, dbViewedBulkPatchList } from '../dbClient';
import { createRecordsCoverRuntimeController } from './records/coverRuntimeController';
import { createRecordsAdvancedConditionsController } from './records/advancedConditionsController';
import { createRecordsViewToolbarController } from './records/viewToolbarController';
import { isMediaStateSelectValue, parseMediaStateSelectValue } from './records/filterModel';
import { createRecordsBatchSelectionController } from './records/batchSelectionController';
import { createRecordsExportController } from './records/exportController';
import { createRecordsSearchSuggestController } from './records/searchSuggestController';
import { createRecordsStatsController } from './records/statsController';
import { createRecordsListMetaController } from './records/listMetaController';
import { createRecordsSearchResultCountController } from './records/searchResultCountController';
import { createRecordsRenderCoordinator } from './records/renderCoordinator';
import { createRecordsDataBackfill } from './records/recordsDataBackfill';
import { createMediaStateFilterRuntime, type MediaStateFilterRuntime } from './records/mediaStateFilterRuntime';
import { createMediaStateChipResolver } from './records/mediaStateChipResolver';
import { bindAdvancedSearchToggleDelegation } from './records/advancedSearchToggleBinding';
import { collectRecordsPageElements, ensureUntrackedStatusOption } from './records/pageElements';
import { refreshRecordsSingleRecord } from './records/refreshRecordService';
import { hideRecordsProgressModal, showRecordsProgressModal } from './records/progressModalController';
import { createRecordsQueryRuntime, type RecordsQueryRuntime } from './records/queryRuntime';
import { createRecordsStateRefreshController, type RecordsStateRefreshController } from './records/stateRefreshController';
import { createRecordsItemActionsRuntime } from './records/itemActionsRuntime';
import { createRecordsBatchOperationsRuntime, type RecordsBatchOperationsRuntime } from './records/batchOperationsRuntime';
import { createRecordsFilterRuntime, type RecordsFilterRuntime } from './records/filterRuntime';
import { createRecordsViewRuntime, type RecordsViewRuntime } from './records/viewRuntime';
import { createSiteRecordsSectionController, type SiteRecordsSectionController } from './records/siteRecordsSection';
import { createRecordsItemElement } from './records/itemController';
import { isUnifiedSiteRow, isUnifiedSiteRowId, splitSiteRowIds } from './records/siteRecordsModel';
import {
    createUnifiedServerPageProvider,
    invalidateUnifiedReadCache,
    loadUnifiedStats,
} from './records/unifiedReadGateway';
import { invalidateHomeStatsSnapshot } from '../home/homeStatsSnapshot';
import { createRecordsLifecycleRuntime } from './records/lifecycleRuntime';
import { shouldRenderRecordsOnRestore } from './records/restorePolicy';
import { type RecordsAdvancedCondition as AdvCondition } from './records/advancedConditionModel';
import { createRecordsBatchImportController, type RecordsBatchImportSubmission } from './records/batchImportController';
import { normalizeBatchNumbers } from './records/batchImportModel';
import { processBatchImportItem, type BatchImportMode } from './records/batchImportService';
import { runBatchImportTask } from './records/batchImportRunner';
import {
    BATCH_IMPORT_TASK_STORAGE_KEY,
    clearBatchImportTask,
    loadBatchImportTask,
    saveBatchImportTask,
    type BatchImportTaskSnapshot,
} from './records/batchImportTaskStore';
import { fetchHtml, parseDetailPage, parseSearchResults } from '../../features/records';
import { dashboardTabLifecycle } from './tabLifecycle';
// 各站对照这块 12-07 落在本页底部：跨站取值只允许扩展自己的 Dashboard 顶层页面读，
// 接在原站详情页上第一条消息就被发送方挡下（见 mountSiteFieldComparison 头部说明）。
import {
    hideSiteFieldComparison,
    mountSiteFieldComparison,
    unmountSiteFieldComparison,
} from '../../apps/dashboard/components/mountSiteFieldComparison';
// 「这条为什么没算已看」12-08 也落在本页：用户是在这里看见那枚牌子才发现"这条没算已看"的，
// 入口要摆在起疑的那一页。挂的是媒体库页那同一个组件，判定与文案不在这里重写第二份
// （同源口径见 mountMediaStateDiag.tsx 头部说明与 tests/regression/mediaStateDiagRecordsMount.test.ts）。
import {
    hideMediaStateDiag,
    mountMediaStateDiag,
    unmountMediaStateDiag,
} from '../../apps/dashboard/components/mountMediaStateDiag';

// 防重复初始化（避免多次绑定事件导致重复行为）
let RECORDS_TAB_INITIALIZED = false;
let recordsActive = true;
let recordsLifecycleUnregister: (() => void) | null = null;

function recordRecordsLifecycleSnapshot(
    stage: 'before-hidden' | 'after-hidden' | 'microtask-after-hidden',
    root: HTMLElement,
    videoList: HTMLElement,
): void {
    const probe = (globalThis as typeof globalThis & {
        __JAVDB_PERF_PROBE__?: { recordsLifecycleSnapshots?: unknown[] };
    }).__JAVDB_PERF_PROBE__;
    if (!probe) return;
    probe.recordsLifecycleSnapshots ??= [];
    probe.recordsLifecycleSnapshots.push({
        stage,
        rootDomNodes: root.querySelectorAll('*').length + 1,
        videoListDomNodes: videoList.querySelectorAll('*').length + 1,
        rootChildCount: root.children.length,
        rootChildren: Array.from(root.children).map((child) => ({
            id: child.id || null,
            className: typeof child.className === 'string' ? child.className.slice(0, 120) : null,
            domNodes: child.querySelectorAll('*').length + 1,
            imageCount: child.querySelectorAll('img').length,
            childMetrics: Array.from(child.children).map((nested) => ({
                id: nested.id || null,
                className: typeof nested.className === 'string' ? nested.className.slice(0, 120) : null,
                domNodes: nested.querySelectorAll('*').length + 1,
            })),
        })),
    });
}

export function initRecordsTab(): void {
    if (RECORDS_TAB_INITIALIZED) {
        console.warn('[RecordsTab] initRecordsTab() called more than once, skipping re-init');
        return;
    }
    RECORDS_TAB_INITIALIZED = true;
    recordsActive = true;
    const pageElements = collectRecordsPageElements();
    const {
        searchInput,
        filterSelect,
        sortSelect,
        videoList,
        paginationContainer,
        recordsPerPageSelect,
        searchResultCount,
    } = pageElements.required;
    ensureUntrackedStatusOption(filterSelect, {
        untracked: VIDEO_STATUS.UNTRACKED,
        viewed: VIDEO_STATUS.VIEWED,
    });

    const {
        advConditionsEl,
        quickTimeField,
        quickTimeValue,
        quickTimeUnit,
    } = pageElements.advanced;
    const searchSuggest = pageElements.searchSuggest;
    const {
        batchOperations,
        selectAllCheckbox,
        selectedCount,
        batchActionsBtn,
        batchActionsDropdown,
        batchModifyListBtn,
        batchAddTagBtn,
        batchModifyStatusBtn,
        batchRefreshBtn,
        batchDeleteBtn,
        cancelBatchBtn,
    } = pageElements.batch;
    const {
        toggleCoversBtn,
        toggleViewModeBtn,
        myFavoritesBtn,
        batchImportBtn,
    } = pageElements.toolbar;
    let currentViewMode: 'list' | 'card' = STATE.settings.recordsViewMode || 'list'; // 从设置中读取，默认列表视图
    let favoritesFilterActive = false;
    // 10-08：媒体库状态筛选并入 #filterSelect（optgroup 媒体库），激活态=select 值派生，无独立 flag

    const coverRuntimeController = createRecordsCoverRuntimeController({
        fallbackUrl: chrome.runtime.getURL('assets/alternate-search.png'),
    });

    // 选择状态
    let selectedRecords = new Set<string>();

    // Tags filter state
    let selectedTags = new Set<string>();
    // 由搜索输入解析出的标签（自动同步到 selectedTags）
    let tokenSelectedTags = new Set<string>();
    let allTags = new Set<string>();
    let allTagsStale = true;

    let selectedListIds = new Set<string>();
    let tokenSelectedListIds = new Set<string>();

    let selectedSeriesIds = new Set<string>();
    let tokenSelectedSeriesIds = new Set<string>();
    let selectedLabelIds = new Set<string>();
    let tokenSelectedLabelIds = new Set<string>();
    let selectedMakerIds = new Set<string>();
    let tokenSelectedMakerIds = new Set<string>();
    let selectedDirectorIds = new Set<string>();
    let tokenSelectedDirectorIds = new Set<string>();

    const listMetaController = createRecordsListMetaController({
        loadLists: dbListsGetAllNormalized,
        shouldRenderAfterLoad: () => {
            try {
                const hasAnyLists = (Array.isArray(STATE.records) ? STATE.records : [])
                    .some((record: any) => Array.isArray(record?.listIds) && record.listIds.length > 0);
                return hasAnyLists || selectedSeriesIds.size > 0 || selectedLabelIds.size > 0 || selectedMakerIds.size > 0 || selectedDirectorIds.size > 0;
            } catch {
                return false;
            }
        },
        onAfterLoaded: () => render(),
    });
    const {
        listIdToName,
        listIdToSource,
        seriesIdToName,
        labelIdToName,
        seriesIdToRecord,
        labelIdToRecord,
        makerIdToName,
        directorIdToName,
        makerIdToRecord,
        directorIdToRecord,
    } = listMetaController.maps;
    const ensureListMetaLoaded = () => {
        void listMetaController.ensureLoaded();
    };

    const escapeHtml = (s: string) => String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    // ---------- 搜索框 tag 自动补全 ----------
    // 简单防抖实现
    function debounce<F extends (...args: any[]) => void>(fn: F, wait = 150) {
        let t: number | undefined;
        return (...args: Parameters<F>) => {
            if (t) window.clearTimeout(t);
            t = window.setTimeout(() => fn(...args), wait);
        };
    }
    function ensureAllTagsCollected() {
        try { if (allTagsStale) { collectAllTags(); allTagsStale = false; } } catch {}
    }

    // 立即初始化 Tooltip 容器
    coverRuntimeController.ensureTooltipElement();

    // 高级搜索按钮 - 事件委托兜底（避免早期返回导致监听未绑定）
    bindAdvancedSearchToggleDelegation();

    // Advanced search state
    let advConditions: AdvCondition[] = [];

    // 已移除：高级搜索方案相关逻辑（保存/载入/删除）

    // 已移除：rebuildAdvRows（方案功能去除后不再需要）

    if (!searchInput || !videoList || !sortSelect || !recordsPerPageSelect || !paginationContainer) return;

    let currentPage = 1;
    let recordsPerPage = STATE.settings.recordsPerPage || 10;
    let filteredRecords: VideoRecord[] = [];
    // IDB 分页模式
    let serverModeActive = false;
    let serverPageItems: VideoRecord[] = [];
    // 取数在途标记：这一页正在取时，命中集变了也不插一帧重画（画的是上一页），
    // 等这一页落地自己带上最新判定——「改完立刻看得见」靠这个避免中间那帧没牌。
    let serverPageFetching = false;
    let serverTotal = 0;
    let lastQueryDurationMs: number | null = null;
    let hasRenderedRecordsPage = false;
    let recordsRenderStale = true;
    let viewRuntime: RecordsViewRuntime;
    let siteRecordsController: SiteRecordsSectionController | null = null;
    let queryRuntime: RecordsQueryRuntime;
    let stateRefreshController: RecordsStateRefreshController;
    let filterRuntime: RecordsFilterRuntime;
    let batchOperationsRuntime: RecordsBatchOperationsRuntime;
    let mediaStateFilterRuntime: MediaStateFilterRuntime | null = null;
    // 10-08 修复（288，A1a 竞态）：空命中映射一次性修复位（首次索引载先于回填完成 → 钉死空表；
    // 本地媒体渲染时若「空表 + 数据源非空」→ 一次性 invalidate 重算，防再渲染循环）
    let mediaHitsEmptyRepaired = false;
    const searchResultCountController = createRecordsSearchResultCountController({
        container: searchResultCount,
        searchInput,
        filterSelect,
        getTotalCount: () => serverModeActive ? serverTotal : filteredRecords.length,
        // 10-08 扩项（288）：本地路径无真实查询耗时 → null（横幅不渲染耗时文案）
        getDurationMs: () => (serverModeActive ? lastQueryDurationMs : null),
        getSelectedTagsCount: () => selectedTags.size,
        getSelectedListIdsCount: () => selectedListIds.size,
        getSelectedSeriesIdsCount: () => selectedSeriesIds.size,
        getSelectedLabelIdsCount: () => selectedLabelIds.size,
        getSelectedMakerIdsCount: () => selectedMakerIds.size,
        getSelectedDirectorIdsCount: () => selectedDirectorIds.size,
        getAdvancedConditionsCount: () => advConditions.length,
    });
    const updateSearchResultCount = () => searchResultCountController.update();
    const exportController = createRecordsExportController({
        getExportCountText: () => filteredRecords.length > 0
            ? `当前筛选条件下共 ${filteredRecords.length} 条记录`
            : `共 ${STATE.records.length} 条记录`,
        getRecords: async () => viewRuntime.getRecordsForExport(),
        getListName: (listId) => listIdToName.get(String(listId)) || String(listId),
        showMessage,
        getSelectedRecordIds: () => Array.from(selectedRecords),
        getSelectedCountText: () => `仅导出选中记录（${selectedRecords.size} 条）`,
    });
    const itemActionsController = createRecordsItemActionsRuntime({
        getRecords: () => STATE.records,
        selectedRecords,
        saveRecord: dbViewedPut,
        deleteRecord: dbViewedDelete,
        sendRuntimeMessage: (message) => chrome.runtime.sendMessage(message),
        showMessage,
        showConfirmationModal,
        videoStatus: VIDEO_STATUS,
        updateFilteredRecords,
        render,
        isFavoritesFilterActive: () => favoritesFilterActive,
    });
    const searchSuggestController = createRecordsSearchSuggestController({
        input: searchInput,
        suggest: searchSuggest,
        getTags: () => allTags,
        ensureTagsLoaded: ensureAllTagsCollected,
        onApply: () => {
            stateRefreshController.resetAndRender();
        },
    });
    const advancedConditionsController = createRecordsAdvancedConditionsController({
        container: advConditionsEl,
        quickTimeField,
        quickTimeValue,
        quickTimeUnit,
        quickTimePreview: document.getElementById('quickTimePreview') as HTMLSpanElement,
        getConditions: () => advConditions,
        setConditions: (conditions) => {
            advConditions = conditions;
        },
        onConditionsChange: () => {
            stateRefreshController.resetAndRender();
        },
        showMessage,
    });
    const statsController = createRecordsStatsController({
        container: document.getElementById('recordsStatsContainer'),
        searchInput,
        filterSelect,
        selectedTags,
        tokenSelectedTags,
        selectedListIds,
        tokenSelectedListIds,
        refreshTagsFilter: () => tagsFilterController.refresh(),
        refreshListsFilter: () => {
            try { listsFilterController.refresh(); } catch {}
        },
        setAdvancedConditions: (conditions) => {
            advConditions = conditions;
        },
        renderAdvancedConditions: () => advancedConditionsController.renderConditions(),
        onFilterApplied: () => {
            stateRefreshController.resetAndRender();
        },
        getRecords: () => STATE.records,
        isServerModeActive: () => serverModeActive,
        // 统一读视图（逻辑合并第 1 批）：番号库页统计与主表同源（旧库+站点去重合并）；
        // kill-switch 关闭或站点读失败时 loadUnifiedStats 自动回退 dbViewedStats 旧链口径。
        loadServerStats: () => loadUnifiedStats({ loadLegacyStats: dbViewedStats }),
        isActive: () => recordsActive,
    });
    const batchSelectionController = createRecordsBatchSelectionController({
        batchOperations,
        selectAllCheckbox,
        selectedCount,
        batchActionsBtn,
        selectedRecords,
        getCurrentRecords: () => (
            serverModeActive
                ? serverPageItems
                : filteredRecords.slice((currentPage - 1) * recordsPerPage, currentPage * recordsPerPage)
        ),
        onRender: () => render(),
    });
    batchOperationsRuntime = createRecordsBatchOperationsRuntime({
        selectedRecords,
        getVisibleRecords: () => (serverModeActive ? serverPageItems : filteredRecords),
        loadLists: dbListsGetAllNormalized,
        // 清单只收本机记录（行里那个加清单钮已置灰说明原因）。这里把站点行算成失败而不是"没改动"，
        // 否则本机那条通路对找不到的 id 回一句没变化，界面就会报"已加入 N 条"这种没发生的话。
        patchList: (videoId, listId, action) => {
            if (isUnifiedSiteRowId(videoId)) return Promise.reject(new Error('这一条来自别的网站，进不了本机清单'));
            return dbViewedPatchList(videoId, listId, action);
        },
        bulkPatchList: async (videoIds, listId, action) => {
            const { legacyIds } = splitSiteRowIds(videoIds);
            const skipped = videoIds.length - legacyIds.length;
            if (legacyIds.length === 0) return { successCount: 0, failCount: skipped };
            const result = await dbViewedBulkPatchList(legacyIds, listId, action);
            return { successCount: result.successCount, failCount: result.failCount + skipped };
        },
        showMessage,
        render,
        escapeHtml,
        getSelectedIds: () => Array.from(selectedRecords),
        // 站点记录是硬删：混着选的时候得先把这半句说出来，别让用户以为都能从回收站捞回来。
        getDeleteNotice: () => (splitSiteRowIds(Array.from(selectedRecords)).siteIds.length > 0
            ? '其中来自别的网站的几条是直接删掉的，回收站里找不回来。'
            : ''),
        // 站点行没有"回原站重取资料"这条路（行里那个刷新钮已经置灰说明），批量刷新照实报这一条刷不了。
        refreshRecord: (recordId) => {
            if (isUnifiedSiteRowId(recordId)) {
                return Promise.reject(new Error('这一条来自别的网站，本机刷不了它的源资料'));
            }
            return refreshRecordsSingleRecord(recordId, (message, callback) => {
                chrome.runtime.sendMessage(message, callback);
            });
        },
        deleteRecords: async (selectedIds) => {
            const { siteIds, legacyIds } = splitSiteRowIds(selectedIds);
            if (siteIds.length > 0 && !siteRecordsController) throw new Error('站点那几条暂时还删不了');
            // 站点那几条先验后删：有一条删不了就整批停手，不删一半留一半。
            await siteRecordsController?.deleteByIds(siteIds);
            if (legacyIds.length > 0) await dbViewedBulkDelete(legacyIds);
            if (siteIds.length > 0) {
                invalidateUnifiedReadCache();
                invalidateHomeStatsSnapshot();
            }
            const idSet = new Set(selectedIds);
            STATE.records = Array.isArray(STATE.records)
                ? STATE.records.filter(record => !idSet.has(record.id))
                : [];
        },
        clearSelection: () => {
            selectedRecords.clear();
        },
        afterMutation: () => {
            stateRefreshController.refreshAndRenderBatch();
        },
        toolbarElements: {
            selectAllCheckbox,
            batchActionsBtn,
            batchActionsDropdown,
            batchModifyListBtn,
            batchAddTagBtn,
            batchModifyStatusBtn,
            batchRefreshBtn,
            batchDeleteBtn,
            cancelBatchBtn,
        },
        onSelectAll: () => batchSelectionController.handleSelectAll(),
        onClearSelection: () => batchSelectionController.clearAllSelection(),
        getRecordById: async (id) => {
            const { dbViewedGet } = await import('../dbClient');
            return dbViewedGet(id);
        },
        // 批量加标签同一条口径：站点行不走本机写入（否则会以 `site:…` 这个行键在本机库里凭空多一条）。
        putRecord: async (record) => {
            if (isUnifiedSiteRowId(record.id)) throw new Error('这一条来自别的网站，加不了本机的标签');
            return dbViewedPut(record);
        },
        updateRecordStatus: async (recordId, status) => {
            // 站点行走这一站的写通道；本机行照旧读本机记录改写。
            if (isUnifiedSiteRowId(recordId)) {
                // 接线器还没建好就说"改好了"是假话：这一条按失败计，让批量流程报出来。
                if (!siteRecordsController) throw new Error('这一条暂时还改不了');
                await siteRecordsController.applyStatusById(recordId, status);
                invalidateUnifiedReadCache();
                invalidateHomeStatsSnapshot();
                return;
            }
            const record = await dbViewedGet(recordId);
            if (!record) throw new Error(`记录不存在: ${recordId}`);
            record.status = status;
            await dbViewedPut(record);
        },
    });
    const viewToolbarController = createRecordsViewToolbarController({
        toggleCoversBtn,
        toggleViewModeBtn,
        favoritesButton: myFavoritesBtn,
        videoList,
        getCoversEnabled: () => !!STATE.settings.showCoversInRecords,
        setCoversEnabled: (enabled) => {
            STATE.settings.showCoversInRecords = enabled;
        },
        getViewMode: () => currentViewMode,
        setViewMode: (mode) => {
            currentViewMode = mode;
            STATE.settings.recordsViewMode = mode;
        },
        getFavoritesActive: () => favoritesFilterActive,
        setFavoritesActive: (active) => {
            favoritesFilterActive = active;
        },
        persistSettings: () => {
            void saveSettingsTopLevelDelta(
                settingsDeltaWriter,
                STATE.settings,
                ['showCoversInRecords', 'recordsViewMode'],
                () => ({
                    showCoversInRecords: STATE.settings.showCoversInRecords,
                    recordsViewMode: STATE.settings.recordsViewMode,
                }),
            ).catch(() => {});
        },
        onFilterChanged: () => {
            stateRefreshController.resetAndRender();
        },
        onRender: () => render(),
    });
    recordsPerPageSelect.value = String(recordsPerPage);

    function updateFilteredRecords() {
        filterRuntime.updateFilteredRecords();
    }

    function renderVideoList() {
        viewRuntime.renderVideoList();
        hasRenderedRecordsPage = true;
        recordsRenderStale = false;
    }

    function renderPagination() {
        viewRuntime.renderPagination();
    }

    async function updateStats() {
        await statsController.updateStats();
    }

    // 12-04（默认视图出牌）：翻页取数这一页的行也要有「已入库 / 真实已看」牌子。
    // 资料库索引没读到位就把行画出来，会先出一排没牌的列表、下一帧才补牌——正是用户说的「看不到」。
    // 这里让「取这一页」和「读索引」并行，两条都齐了才交给渲染：ensureLoaded 是单飞 + 版本键缓存，
    // 索引早就位时这一步零成本，也不新增请求、定时器或开关。
    const unifiedServerPageLoader = createUnifiedServerPageProvider({ mergeAllowed: isSiteMergeAllowedByFilters });
    const loadServerPageWithMediaState = async (
        input: Parameters<typeof unifiedServerPageLoader>[0],
    ): Promise<Awaited<ReturnType<typeof unifiedServerPageLoader>>> => {
        const runtime = mediaStateFilterRuntime;
        // 已就位就别白等一帧（ensureLoaded 命中缓存也是零成本，但 ready 让意图写在明面上）
        const indexReady: Promise<void> = runtime && !runtime.ready()
            ? Promise.resolve(runtime.ensureLoaded()).catch((error: unknown) => {
                // 索引读不到不拦渲染：这一帧按「没得判」处理，不画牌（也不瞎猜原因）
                console.warn('[records] 资料库索引未就位，本次列表先不画牌子:', error);
            })
            : Promise.resolve();
        serverPageFetching = true;
        try {
            const page = await unifiedServerPageLoader(input);
            await indexReady;
            return page;
        } finally {
            serverPageFetching = false;
        }
    };

    queryRuntime = createRecordsQueryRuntime({
        searchInput,
        filterSelect,
        sortSelect,
        videoList,
        getCurrentPage: () => currentPage,
        getRecordsPerPage: () => recordsPerPage,
        selectedTags,
        selectedListIds,
        selectedSeriesIds,
        selectedLabelIds,
        selectedMakerIds,
        selectedDirectorIds,
        listNameById: listIdToName,
        getAdvancedConditions: () => advConditions,
        isFavoritesFilterActive: () => favoritesFilterActive,
        queryRecords: dbViewedQuery,
        pageRecords: dbViewedPage,
        // 站点行只在游标分页这条路上并进列表；搜索/标签/清单/高级/收藏这些只认本机记录的查法原样走本机。
        loadServerPage: loadServerPageWithMediaState,
        setServerModeActive: (active) => {
            serverModeActive = active;
            viewToolbarController.update();
        },
        setServerPageItems: (items) => {
            serverPageItems = items;
        },
        setServerTotal: (total) => {
            serverTotal = total;
        },
        setLastQueryDurationMs: (duration) => {
            lastQueryDurationMs = duration;
        },
        renderVideoList,
        renderPagination,
        updateSearchResultCount,
        showMessage,
        // 10-08：IDB 分页路径首屏 0 行时兜底补迁移（老键有数据→IDB），一次性、best-effort
        fallbackMigrate: async () => (await dbViewedFallbackMigrate()).migrated,
        isActive: () => recordsActive,
    });

    // 10-08 扩项（288）：全量滤路径数据源一次性回填（IDB 非空主用户态 bootstrap STATE.records=[] 为设计 → 本地滤路径 0 行）
    const recordsDataBackfill = createRecordsDataBackfill({
        dbViewedCount: () => dbViewedCount(),
        dbViewedQueryAll: (limit) => dbViewedQuery({ limit }),
        setRecords: (items) => { STATE.records = items; },
        onError: (error) => { console.warn('[records] 数据回填失败（本次渲染照常）:', error); },
    });

    const renderCoordinator = createRecordsRenderCoordinator({
        videoList,
        shouldUseIDB: queryRuntime.shouldUseIDB,
        setServerModeActive: (active) => {
            serverModeActive = active;
            viewToolbarController.update();
        },
        renderServerPage: queryRuntime.renderServerPage,
        updateFilteredRecords,
        renderVideoList,
        renderPagination,
        updateSearchResultCount,
        updateStats,
        isActive: () => recordsActive,
        ensureLocalRecordsLoaded: () => recordsDataBackfill.ensureLoaded(),
        // 10-08 修复（288，A1a 竞态）：媒体索引懒载由渲染编排拥有（回填后、过滤前），
        // 不再在 select change 时 fire-and-forget（recompute 依赖 STATE.records，先载=钉死空表）
        prepareMediaState: async () => {
            // 10-24 state-dict：解除早退门控（无条件 ensureLoaded；runtime 单飞+版本键缓存，已载零成本）
            const rt = mediaStateFilterRuntime;
            if (!rt) return;
            const hits = rt.getHits();
            if (hits && hits.size === 0 && STATE.records.length > 0 && !mediaHitsEmptyRepaired) {
                mediaHitsEmptyRepaired = true;
                rt.invalidate();
            }
            await rt.ensureLoaded();
        },
    });

    function render() {
        if (!recordsActive) {
            recordsRenderStale = true;
            return;
        }
        recordsRenderStale = true;
        renderCoordinator.render();
    }

    stateRefreshController = createRecordsStateRefreshController({
        resetCurrentPage: () => {
            currentPage = 1;
        },
        updateFilteredRecords,
        render,
        updateBatchUI,
    });

    mediaStateFilterRuntime = createMediaStateFilterRuntime({
        getRecords: () => STATE.records,
        onLibrarySnapshotChanged: () => recordsDataBackfill.invalidate(),
        // 10-08：触发源换绑 select（runtime 契约零改，派生在线接层）
        getInLibraryActive: () => parseMediaStateSelectValue(filterSelect?.value).inLibraryFilterActive,
        getRealWatchedActive: () => parseMediaStateSelectValue(filterSelect?.value).realWatchedFilterActive,
        onIndicesChanged: () => {
            if (isMediaStateSelectValue(filterSelect?.value)) {
                // 10-08 既有语义（chip 激活）：重滤+回第一页
                stateRefreshController.resetAndRender();
                return;
            }
            if (!hasRenderedRecordsPage) return;
            // 10-24 state-dict：列表已渲染且有命中 → 派生 chip 补一次渲染（不重置页码；M1 双渲染口径，STATUS 已报备）
            if (serverModeActive) {
                // 翻页取数这条路的行已经在手上，变的只是资料库判定 → 只重画这些行，不重新取一页。
                // 取数在途时不插这一帧（插进去画的是上一页），等这一页落地自己会带上最新判定。
                if (!serverPageFetching) renderVideoList();
                return;
            }
            stateRefreshController.refreshAndRender();
        },
        logWarning: (message, error) => {
            console.warn(message, error ?? '');
        },
    });

    // 牌子的取数口径（见 mediaStateChipResolver）：整表命中 / 按当前页现算命中，两条路共用同一把记录主键。
    const mediaStateChipResolver = createMediaStateChipResolver({
        isServerModeActive: () => serverModeActive,
        getPageRecords: () => serverPageItems,
        getSource: () => mediaStateFilterRuntime,
    });

    let batchImportCancelRequested = false;
    const batchImportStorage = {
        get: async (key: string): Promise<unknown> => {
            const result = await chrome.storage.local.get(key);
            return result[key];
        },
        set: async (key: string, value: unknown): Promise<void> => {
            await chrome.storage.local.set({ [key]: value });
        },
        remove: async (key: string): Promise<void> => {
            await chrome.storage.local.remove(key);
        },
    };

    const syncImportedRecordToState = (record: VideoRecord) => {
        const index = STATE.records.findIndex(item => item.id === record.id);
        if (index >= 0) {
            STATE.records[index] = record;
        } else {
            STATE.records.push(record);
        }
        allTagsStale = true;
    };

    const batchImportController = createRecordsBatchImportController({
        onClose: () => {
            batchImportCancelRequested = true;
        },
        onSubmit: async (submission: RecordsBatchImportSubmission) => {
            const normalized = normalizeBatchNumbers(submission.input);
            if (normalized.length === 0) throw new Error('没有识别到可处理的番号。');

            const task: BatchImportTaskSnapshot = {
                version: 1,
                id: `batch-import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                mode: submission.mode,
                userTags: submission.userTags,
                items: normalized.map(item => ({
                    code: item.code,
                    sourceText: item.sourceText,
                    status: item.status === 'ready' ? 'pending' : item.status,
                })),
                cursor: 0,
                status: 'running',
                updatedAt: Date.now(),
            };
            batchImportCancelRequested = false;
            activeBatchImportTask = task;
            await runBatchImportTaskWithUI(task);
        },
        onRetryItem: (index: number) => {
            const task = activeBatchImportTask;
            const item = task?.items[index];
            if (!task || !item || item.status !== 'failed') return;
            item.status = 'pending';
            delete item.error;
            task.cursor = index;
            task.status = 'paused';
            void runBatchImportTaskWithUI(task);
        },
        onExportFailures: (codes: string[]) => {
            if (codes.length === 0) {
                showMessage('当前没有失败的番号可导出', 'info');
                return;
            }
            const blob = new Blob([`${codes.join('\n')}\n`], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `batch-import-failures-${new Date().toISOString().slice(0, 10)}.txt`;
            anchor.click();
            URL.revokeObjectURL(url);
            showMessage(`已导出 ${codes.length} 个失败番号`, 'success');
        },
    });

    let activeBatchImportTask: BatchImportTaskSnapshot | null = null;

    async function runBatchImportTaskWithUI(task: BatchImportTaskSnapshot): Promise<void> {
        batchImportCancelRequested = false;
        batchImportController.setBusy(true);
        const updateProgress = (snapshot: BatchImportTaskSnapshot) => {
            const completed = snapshot.items.filter(item => !['pending', 'searching'].includes(item.status)).length;
            const failed = snapshot.items.filter(item => item.status === 'failed').length;
            batchImportController.setProgress(`已处理 ${completed}/${snapshot.items.length}${failed > 0 ? `，失败 ${failed}` : ''}`);
            batchImportController.setResults(snapshot.items);
        };

        const dependencies = {
            processItem: async (code: string, mode: BatchImportMode, userTags: string[]) => processBatchImportItem(
                code,
                mode,
                userTags,
                {
                    findExactMatch: async (itemCode: string) => {
                        const searchUrl = `https://javdb.com/search?q=${encodeURIComponent(itemCode)}&f=all`;
                        const html = await fetchHtml(searchUrl);
                        return parseSearchResults(html, itemCode);
                    },
                    fetchMatchMetadata: async (match: { href: string; title: string }) => {
                        const html = await fetchHtml(match.href);
                        return {
                            ...parseDetailPage(html),
                            title: match.title,
                            javdbUrl: match.href,
                        };
                    },
                    getRecord: dbViewedGet,
                    putRecord: async (record: VideoRecord) => {
                        await dbViewedPut(record);
                        syncImportedRecordToState(record);
                    },
                },
            ),
            findExactMatch: async (code: string) => {
                const searchUrl = `https://javdb.com/search?q=${encodeURIComponent(code)}&f=all`;
                const html = await fetchHtml(searchUrl);
                return parseSearchResults(html, code);
            },
            fetchMatchMetadata: async (match: { href: string; title: string }) => {
                const html = await fetchHtml(match.href);
                return {
                    ...parseDetailPage(html),
                    title: match.title,
                    javdbUrl: match.href,
                };
            },
            getRecord: dbViewedGet,
            putRecord: async (record: VideoRecord) => {
                await dbViewedPut(record);
                syncImportedRecordToState(record);
            },
            shouldCancel: () => batchImportCancelRequested,
            saveTask: async (snapshot: BatchImportTaskSnapshot) => {
                await saveBatchImportTask(batchImportStorage, snapshot);
                updateProgress(snapshot);
                render();
            },
        };

        await saveBatchImportTask(batchImportStorage, task);
        batchImportController.setResults(task.items);
        try {
            const result = await runBatchImportTask(task, dependencies);
            if (result.status === 'completed') {
                await clearBatchImportTask(batchImportStorage);
                batchImportController.setResults(result.items);
                const failed = result.items.filter(item => item.status === 'failed').length;
                const notFound = result.items.filter(item => item.status === 'not-found').length;
                const placeholders = result.items.filter(item => item.status === 'placeholder').length;
                const imported = result.items.filter(item => ['imported', 'existing'].includes(item.status)).length;
                const skipped = result.items.filter(item => ['duplicate', 'invalid'].includes(item.status)).length;
                batchImportController.setProgress(`处理完成：${imported} 项已加入收藏，${placeholders} 项待补全，${notFound} 项未找到，${skipped} 项跳过，${failed} 项失败。`);
                showMessage(failed > 0 ? `批量导入完成，有 ${failed} 项失败` : '批量导入完成', failed > 0 ? 'warning' : 'success');
            } else {
                batchImportController.setProgress(`已暂停：下次打开“批量导入收藏”可继续（${result.cursor}/${result.items.length}）。`);
                showMessage('批量导入已暂停，可以稍后继续。', 'warning');
            }
            stateRefreshController.resetAndRender();
        } finally {
            batchImportController.setBusy(false);
        }
    }

    batchImportBtn.addEventListener('click', () => {
        batchImportCancelRequested = false;
        batchImportController.open();
        void loadBatchImportTask(batchImportStorage).then((task) => {
            if (!task || task.status === 'completed' || task.cursor >= task.items.length) return;
            batchImportController.setResumeAvailable(
                `继续上次任务（已处理 ${task.cursor}/${task.items.length} 项）`,
                () => {
                    batchImportCancelRequested = false;
                    void runBatchImportTaskWithUI(task);
                },
            );
        });
    });

    function collectAllTags() {
        allTags.clear();
        STATE.records.forEach(record => {
            if (record.tags && Array.isArray(record.tags)) {
                record.tags.forEach(tag => allTags.add(tag));
            }
            if (record.userTags && Array.isArray(record.userTags)) {
                record.userTags.forEach(tag => allTags.add(tag));
            }
        });
    }

    const handleFilterSelectionChanged = () => {
        stateRefreshController.resetAndRender();
    };

    filterRuntime = createRecordsFilterRuntime({
        elements: {
            searchInput,
            filterSelect,
            sortSelect,
            filters: pageElements.filters,
        },
        getRecords: () => STATE.records,
        selectedTags,
        selectedListIds,
        selectedSeriesIds,
        selectedLabelIds,
        selectedMakerIds,
        selectedDirectorIds,
        getTokenSelectedTags: () => tokenSelectedTags,
        setTokenSelectedTags: (value) => {
            tokenSelectedTags = value;
        },
        getTokenSelectedListIds: () => tokenSelectedListIds,
        setTokenSelectedListIds: (value) => {
            tokenSelectedListIds = value;
        },
        getTokenSelectedSeriesIds: () => tokenSelectedSeriesIds,
        setTokenSelectedSeriesIds: (value) => {
            tokenSelectedSeriesIds = value;
        },
        getTokenSelectedLabelIds: () => tokenSelectedLabelIds,
        setTokenSelectedLabelIds: (value) => {
            tokenSelectedLabelIds = value;
        },
        getTokenSelectedMakerIds: () => tokenSelectedMakerIds,
        setTokenSelectedMakerIds: (value) => {
            tokenSelectedMakerIds = value;
        },
        getTokenSelectedDirectorIds: () => tokenSelectedDirectorIds,
        setTokenSelectedDirectorIds: (value) => {
            tokenSelectedDirectorIds = value;
        },
        getAllTags: () => {
            collectAllTags();
            return Array.from(allTags).map(String);
        },
        listNameById: listIdToName,
        listSourceById: listIdToSource,
        seriesNameById: seriesIdToName,
        labelNameById: labelIdToName,
        makerNameById: makerIdToName,
        directorNameById: directorIdToName,
        seriesIdToRecord,
        labelIdToRecord,
        makerIdToRecord,
        directorIdToRecord,
        ensureListMetaLoaded,
        getAdvancedConditions: () => advConditions,
        isFavoritesFilterActive: () => favoritesFilterActive,
        getMediaStateHits: () => mediaStateFilterRuntime?.getHits() ?? null,
        isInLibraryFilterActive: () => parseMediaStateSelectValue(filterSelect?.value).inLibraryFilterActive,
        isRealWatchedFilterActive: () => parseMediaStateSelectValue(filterSelect?.value).realWatchedFilterActive,
        setFilteredRecords: (records) => {
            filteredRecords = records;
        },
        onFilterChanged: handleFilterSelectionChanged,
        escapeHtml,
    });
    const syncDropdownBackdrop = filterRuntime.syncDropdownBackdrop;
    const filterControllers = filterRuntime.filterControllers;
    const tagsFilterController = filterControllers.tags;
    const listsFilterController = filterControllers.lists;
    const seriesFilterController = filterControllers.series;
    const labelsFilterController = filterControllers.labels;
    const makersFilterController = filterControllers.makers;
    const directorsFilterController = filterControllers.directors;
    viewRuntime = createRecordsViewRuntime({
        videoList,
        paginationContainer,
        getSourceRecords: () => serverModeActive ? serverPageItems : (Array.isArray(filteredRecords) ? filteredRecords : []),
        isServerModeActive: () => serverModeActive,
        getServerTotal: () => serverTotal,
        getFilteredCount: () => filteredRecords.length,
        getCurrentPage: () => currentPage,
        setCurrentPage: (page) => {
            currentPage = page;
        },
        getRecordsPerPage: () => recordsPerPage,
        getViewMode: () => currentViewMode,
        getCoversEnabled: () => !!STATE.settings.showCoversInRecords,
        coverRuntime: coverRuntimeController,
        updateSearchResultCount,
        ensureListMetaLoaded,
        selectedRecordIds: selectedRecords,
        selectedTags,
        selectedListIds,
        listNameById: listIdToName,
        getSearchEngines: () => Array.isArray(STATE.settings?.searchEngines) ? STATE.settings.searchEngines : [],
        fallbackIconUrl: chrome.runtime.getURL('assets/alternate-search.png'),
        escapeHtml,
        onToggleRecordSelection: handleRecordSelection,
        // 10-24 state-dict：per-record 派生命中注入视图层（视图只收参数不读 storage）。
        // 12-04 修「默认打开番号库一枚牌子都不画」：以前这里对 server 模式直接 return null，
        // 而默认视图走的就是 server 模式（queryRuntime.shouldUseIDB）→ 牌子永远不出现。
        // 现在两条取数路径共用同一个判定入口与同一把记录主键（见 mediaStateChipResolver）。
        getMediaStateHit: mediaStateChipResolver.getMediaStateHit,
        // 行上的来源牌子：数据没到位或这一行没有关联站点记录时是空串（这一行 DOM 一个字都不变）。
        getSiteBadgeHtml: (record) => siteRecordsController ? siteRecordsController.getBadgeHtml(record) : '',
        // 站点行走的是和本机记录同一套行模板：卡片视图、点行选中、批量勾选都自动跟上，不再另长一份精简行。
        createItemElement: (itemOptions) => {
            const row = createRecordsItemElement(itemOptions);
            const record = itemOptions.record;
            if (isUnifiedSiteRow(record)) {
                // 模板给站点行留的收藏/删除两个按钮没绑本机写口，这里接到这一站的写通道上。
                siteRecordsController?.bindMergedRowActions(row, record.unifiedSiteRecord);
            }
            return row;
        },
        onFilterChanged: handleFilterSelectionChanged,
        refreshTags: () => tagsFilterController.refresh(),
        refreshLists: () => listsFilterController.refresh(),
        actionCallbacks: {
            onToggleFavorite: itemActionsController.onToggleFavorite,
            onEdit: itemActionsController.onEdit,
            onRefresh: itemActionsController.onRefresh,
            onDelete: itemActionsController.onDelete,
            onOpenListPicker: (targetRecord) => {
                batchOperationsRuntime.listPickerRuntime.openSingle(targetRecord);
            },
        },
        onRenderRecordError: (error, record) => {
            if (record?.id) {
                console.error('[Records] 渲染记录项时出错:', error, record);
                return;
            }
            console.error('[Records] 渲染视频列表时出错:', error);
        },
        getFilteredRecords: () => filteredRecords,
        getSearchText: () => (searchInput?.value || '').trim(),
        getStatus: () => parseMediaStateSelectValue(filterSelect?.value).status,
        getSort: () => queryRuntime.parseSort(),
        getAdvancedConditions: () => advConditions,
        queryRecords: dbViewedQuery,
        showProgress: showRecordsProgressModal,
        hideProgress: hideRecordsProgressModal,
        exportController,
        renderPage: () => {
            render();
        },
    });

    // 读侧把站点记录与本机记录并到同一张表；写侧各走各的通道：
    // 本机行照走 DB:VIEWED_*，站点行只走 SITE_MOVIE:*，不跨域伪造一条写入。
    // 「历史」tab 仍只读本机 logs（DB:LOGS_QUERY），站点记录不在那里。
    function isSiteMergeAllowedByFilters(): boolean {
        const parsed = parseMediaStateSelectValue(filterSelect?.value);
        if (parsed.inLibraryFilterActive || parsed.realWatchedFilterActive) return false;
        if (advConditions.length > 0) return false;
        if (selectedTags.size > 0 || selectedListIds.size > 0) return false;
        if (selectedSeriesIds.size > 0 || selectedLabelIds.size > 0 || selectedMakerIds.size > 0 || selectedDirectorIds.size > 0) return false;
        return true;
    }

    siteRecordsController = createSiteRecordsSectionController({
        showMessage,
        refreshLegacy: () => { render(); },
        // 行内写完之后：这份快照作废，重读一次并刷页——刚删掉的那一条不会还挂在列表里。
        onSiteMutated: () => {
            invalidateUnifiedReadCache();
            invalidateHomeStatsSnapshot();
            void siteRecordsController?.load();
            if (serverModeActive) void queryRuntime?.renderServerPage();
        },
    });
    void siteRecordsController.load();
    // 已移除：精确查询事件监听器

    // Advanced search 切换使用文档级事件委托（见前文注入），此处不再重复绑定

    // 已移除：高级搜索方案事件绑定（保存/载入/删除）

    // 已移除：初始化预置下拉

    const triggerSuggest = searchSuggestController.createDebouncedUpdate();
    const triggerFilter = debounce(() => stateRefreshController.resetAndRender(), 150);

    createRecordsLifecycleRuntime({
        pageElements,
        getRecordsPerPage: () => recordsPerPage,
        setRecordsPerPage: (value) => {
            recordsPerPage = value;
            STATE.settings.recordsPerPage = value;
        },
        persistRecordsPerPage: () => {
            void saveSettingsTopLevelDelta(
                settingsDeltaWriter,
                STATE.settings,
                ['recordsPerPage'],
                () => ({ recordsPerPage: STATE.settings.recordsPerPage }),
            ).catch(() => {});
        },
        resetCurrentPage: () => {
            currentPage = 1;
        },
        updateFilteredRecords,
        render,
        syncDropdownBackdrop,
        triggerSuggest,
        triggerFilter,
        viewToolbar: viewToolbarController,
        batchToolbar: batchOperationsRuntime.batchToolbarController,
        searchSuggest: searchSuggestController,
        filters: {
            tags: tagsFilterController,
            lists: listsFilterController,
            series: seriesFilterController,
            labels: labelsFilterController,
            makers: makersFilterController,
            directors: directorsFilterController,
        },
        advancedConditions: advancedConditionsController,
        addAdvancedCondition: (condition) => {
            advConditions.push(condition);
        },
        setAdvancedConditions: (conditions) => {
            advConditions = conditions;
        },
        listPickerRuntime: batchOperationsRuntime.listPickerRuntime,
        coverRuntime: coverRuntimeController,
        handleExportRecords: () => viewRuntime.handleExportRecords(),
        updateBatchUI,
        debounce,
        // 10-08 修复（288，A1a 竞态）：索引懒载移至 renderCoordinator 本地分支（回填后、过滤前 await）；
        // 此处若先载，recompute 以空 STATE.records 计算并把空命中映射钉死（gap 态首选媒体项 0 行）
        onFilterSelectChanged: () => {
            // no-op（保留钩位；触发源=select change 的 reset+filter+render 流不受影响）
        },
    }).bind();

    function handleRecordSelection(recordId: string, isSelected: boolean) {
        batchSelectionController.handleRecordSelection(recordId, isSelected);
    }

    function updateBatchUI() {
        batchSelectionController.updateBatchUI();
    }

    recordsLifecycleUnregister = dashboardTabLifecycle.register('tab-records', {
        onActive: () => {
            recordsActive = true;
            // 10-24 state-dict：解除门控（无条件 ensureLoaded；runtime 单飞+版本键缓存，已载零成本）
            void mediaStateFilterRuntime?.ensureLoaded();
            // 各站对照这块跟着页面进眼前：它只在点查询时读，挂上不会多发一条消息。
            mountSiteFieldComparison();
            // 取证这块同理：只在点「查这条」时才读，挂上不多发一条消息。
            mountMediaStateDiag();
        },
        onRestore: () => {
            recordsActive = true;
            // 切回本页时重新挂上：上一次查到的对照直接回显，不再发一遍消息。
            mountSiteFieldComparison();
            mountMediaStateDiag();
            if (shouldRenderRecordsOnRestore({
                hasRenderedPage: hasRenderedRecordsPage,
                stale: recordsRenderStale,
            })) {
                render();
            }
            // 仅恢复已选摘要；候选项等到用户展开下拉框时再生成，避免恢复页面立即重建数千个节点。
            filterRuntime.filterControllers.tags.refresh();
            filterRuntime.filterControllers.lists.refresh();
            filterRuntime.filterControllers.series.refresh();
            filterRuntime.filterControllers.labels.refresh();
            filterRuntime.filterControllers.makers.refresh();
            filterRuntime.filterControllers.directors.refresh();
        },
        onHidden: () => {
            const recordsRoot = videoList.closest('.records-page') as HTMLElement | null;
            if (recordsRoot) recordRecordsLifecycleSnapshot('before-hidden', recordsRoot, videoList);
            recordsActive = false;
            // 切走就收起这块：不在眼前时留着一片没人看的对照没有意义（读取本来就只在点查询时发生）。
            hideSiteFieldComparison();
            // 取证入口同理收起：不在眼前时不该留一枚随时可点的按钮，也避免与媒体库页那份同时在 DOM 里。
            hideMediaStateDiag();
            queryRuntime.invalidate();
            batchSelectionController.clearAllSelection();
            filterRuntime.clearRenderedOptions();
            if (recordsRoot) {
                recordRecordsLifecycleSnapshot('after-hidden', recordsRoot, videoList);
                queueMicrotask(() => recordRecordsLifecycleSnapshot('microtask-after-hidden', recordsRoot, videoList));
            }
        },
        onDispose: () => {
            recordsActive = false;
            queryRuntime.invalidate();
            mediaStateFilterRuntime?.dispose();
            coverRuntimeController.teardownObserver();
            siteRecordsController?.dispose();
            siteRecordsController = null;
            // 这块由 React 自己维护，节点还留在模板里，必须在这里拆干净，别把 root 挂在已废弃的页面上。
            unmountSiteFieldComparison();
            unmountMediaStateDiag();
            recordsLifecycleUnregister?.();
            recordsLifecycleUnregister = null;
        },
    });

}
