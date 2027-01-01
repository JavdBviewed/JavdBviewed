// src/dashboard/tabs/newWorks.ts
// 新作品标签页实现

import { newWorksManager } from '../../features/newWorks';
import { resolveStoredLinkForOpen, type StoredSiteLink } from '../../features/routeManagement/siteLink';
import { updateNewWorksCloudScanGuidance } from './newWorksCloudScanGuidanceRuntime';
// 新站发现合并卡 12-06 从「来源资料」页搬到本页下方，12-07 那页整页删除。
// 移除未使用的 actorManager 与 newWorksCollector 引用
import { actorSelector } from '../components/actorSelector';
import { showMessage } from '../ui/toast';
import { showConfirm, showDanger } from '../components/confirmModal';
import {
    UNREAD_BATCH_OPEN_INTERVAL_MS,
    UNREAD_BATCH_OPEN_INTERVAL_SECONDS,
    UNREAD_BATCH_OPEN_SIZE,
    NEW_WORKS_PAGE_SIZE_DEFAULT,
    getNewWorksPageSize,
} from './newWorksBatchOpenPolicy';
import { runUnreadBatchOpenWorkflow } from './newWorksBatchOpenWorkflow';
import { showBatchOpenConfirmDialog, showBatchOpenProgressModal, type BatchOpenProgressController } from './newWorksBatchOpenModal';
import { createContinuousBatchOpen, type ContinuousBatchOpenController } from './newWorksBatchOpenContinuous';
import type { NewWorkRecord } from '../../types';
import {
    attachNewWorksFilterControls,
    attachNewWorksPageSizeControl,
} from './newWorksFilterControlsRuntime';
import { createNewWorksTabState } from './newWorksTabState';
import { createNewWorksAllResultsSelectionRuntime } from './newWorksAllResultsSelectionRuntime';
import { renderNewWorksListRuntime, type RenderNewWorksListResult } from './newWorksListRuntime';
import {
    clearNewWorksSelection,
    selectAllCurrentNewWorksPage,
    syncNewWorksBatchOperations,
} from './newWorksListRuntime';
import { runNewWorksManualCheckWorkflow } from './newWorksManualCheckWorkflow';
import {
    runNewWorksManualConfirmWorkflow,
    type NewWorksManualCommitResponse,
} from './newWorksManualConfirmWorkflow';
import type {
    NewWorksManualConfirmSource,
    NewWorksManualPendingWork,
} from './newWorksManualConfirmViewModel';
import { runNewWorksStatusSyncWorkflow } from './newWorksStatusSyncWorkflow';
import { runNewWorksAutoStatusSyncWorkflow } from './newWorksAutoStatusSyncWorkflow';
import {
    runDeleteWorksWorkflow,
    runMarkWorksAsReadWorkflow,
    runVisitWorkWorkflow,
} from './newWorksItemActionsWorkflow';
import { attachNewWorksHelpTooltip } from './newWorksHelpTooltipRuntime';
import { updateNewWorksLastCheckTimeDisplay } from './newWorksLastCheckTimeRuntime';
import { openSubscriptionManagementModal } from './newWorksSubscriptionModalRuntime';
import { createNewWorksSubscriptionActionsRuntime } from './newWorksSubscriptionActionsRuntime';
import {
    attachNewWorksProgressListener,
    detachNewWorksProgressListener,
    ensureNewWorksProgressUI,
    hideNewWorksProgressUIAfter,
    updateNewWorksProgressUI,
} from './newWorksProgressRuntime';
import type { NewWorksProgressData } from './newWorksProgressRuntime';
import {
    buildScanInterruptedToastMessage,
    buildScanSummaryToastMessage,
    restoreNewWorksScanState,
    type RestoreRunningScanState,
    type ScanStatusQueryResult,
} from './newWorksScanRestoreWorkflow';
import { runNewWorksRestoredPendingWorkflow } from './newWorksRestoredPendingWorkflow';
import type { ManualPendingBatch } from '../../features/newWorks/newWorksManualPendingBatch';
import type { ManualScanResultSummary } from '../../features/newWorks/newWorksScanState';
import { renderNewWorksStatsRuntime } from './newWorksStatsRuntime';
import {
    findSelectedBatchWorkById,
    runSelectedBatchOpenWorkflow,
} from './newWorksSelectedBatchWorkflow';
import {
    getSelectedBatchCurrentPageWork,
    setBatchOpenSelectedButtonLoading,
} from './newWorksSelectedBatchRuntime';
import { runBatchDeleteSelectedWorkflow } from './newWorksBatchDeleteWorkflow';
import { attachNewWorksButtonEvents } from './newWorksButtonEventsRuntime';
import {
    setBatchDeleteSelectedButtonLoading as setBatchDeleteSelectedButtonLoadingState,
    setCheckNowButtonLoading as setCheckNowButtonLoadingState,
    setSyncStatusButtonLoading as setSyncStatusButtonLoadingState,
    updateBatchOpenUnreadButtonState,
} from './newWorksButtonStateRuntime';
import { dashboardTabLifecycle } from './tabLifecycle';
import { createSingleFlightAsyncTask } from './activationScheduler';
import { waitForDomReady } from './domReadyPoller';
import { readNewWorksDiagnosticMode } from './newWorksDiagnosticMode';
import { renderNewWorksPage } from './newWorksRenderPlan';
import { createNewWorksAutoSyncScheduler } from './newWorksAutoSyncScheduler';
import { createNewWorksReturnSyncTrigger, type NewWorksReturnSyncTrigger } from './newWorksReturnSync';
import { subscribeViewedChanges } from '../../platform/storage/viewedChangeEvents';
import { createNewWorksViewedChangeSync, type NewWorksViewedChangeSync } from './newWorksViewedChangeSync';
import { measureNewWorksInitializationPhase } from './newWorksInitializationDiagnostics';
import { scheduleHomeChartRender } from '../home/homeRenderScheduler';
import { enableNewWorksDiagnosticsFromQuery, recordNewWorksDiagnosticCounter, beginNewWorksDiagnosticSpan } from '../../features/newWorks/newWorksDiagnostics';
import { STATE } from '../state';
import { STORAGE_KEYS } from '../../utils/config';
import { getValue, saveSettings } from '../../utils/storage';
import { saveSettingsTopLevelDelta, type SettingsDeltaWriter } from '../../utils/settingsDelta';

// 11-02 G1：新作品页内保存迁顶层键 delta 原语——只写本页负责的 newWorksPageSize，
// 写前紧贴重读 raw，不再整包写 STATE.settings 快照（抹掉并发落盘的其他节）。
const newWorksSettingsDeltaWriter: SettingsDeltaWriter = {
    readRawSettings: () => getValue(STORAGE_KEYS.SETTINGS, undefined),
    getMergedSettings: async () => ({ ...STATE.settings }),
    saveSettings,
};

export class NewWorksTab {
    public isInitialized: boolean = false;
    private readonly state = createNewWorksTabState();
    private readonly allResultsSelection = createNewWorksAllResultsSelectionRuntime({
        selectedWorks: this.state.selectedWorks,
        getNewWorks: query => newWorksManager.getNewWorks(query),
        showMessage,
    });
    private readonly subscriptionActions = createNewWorksSubscriptionActionsRuntime({
        initialize: () => newWorksManager.initialize(),
        getSubscriptions: () => newWorksManager.getSubscriptions(),
        showActorSelector: (subscribedIds, onSelected) => actorSelector.showSelector(subscribedIds, onSelected),
        addSubscription: actorId => newWorksManager.addSubscription(actorId),
        // 弹窗展示后台 / 云同步写入的最新订阅字段：先重读存储再取列表
        getGlobalSubscriptionsForModal: async () => {
            await newWorksManager.reloadSubscriptionsFromStorage();
            return newWorksManager.getSubscriptions();
        },
        openSubscriptionManagementModal,
        toggleSubscription: (actorId, enabled) => newWorksManager.toggleSubscription(actorId, enabled),
        removeSubscription: actorId => newWorksManager.removeSubscription(actorId),
        confirmRemove: actorName => showDanger(`确定要移除对演员 ${actorName} 的订阅吗？`, '移除订阅'),
        sendSingleActorCheck: subscription => new Promise<any>((resolve) => {
            chrome.runtime.sendMessage(
                {
                    type: 'new-works-check-single-actor',
                    actorId: subscription.actorId,
                    actorName: subscription.actorName,
                    // 新作品页订阅行的「扫描」= 手动检查路径：后台只收集，确认后入库
                    confirmRequired: true,
                },
                resolve,
            );
        }),
        confirmAndCommit: source => this.confirmAndCommitNewWorksManualResults(source),
        render: () => this.render(),
        showMessage,
        logInfo: (message, data) => data === undefined ? console.log(message) : console.log(message, data),
        logError: (message, error) => console.error(message, error),
    });
    private debounceRender = this.debounce(() => this.render(), 300);
    private progressListener?: (message: any) => void;
    private progressEl?: HTMLElement;
    /** 手动检查在途标记：发起页收到 finished 广播不重复收口（由 sendResponse 结果路径收口） */
    private manualCheckInFlight = false;
    /** 进度 UI 世代：延迟隐藏到期时校验仍属当前扫描（窗口内重开新扫描，旧延迟不得拆新 UI） */
    private progressUiGeneration = 0;
    /** 终态收口标记：查询回填与终态广播双路径互斥，防重复 toast */
    private scanTerminalHandled = false;
    private unreadBatchOpenCooldownTimer?: number;
    private active = true;
    private renderGeneration = 0;
    private lifecycleUnregister: (() => void) | null = null;
    private refreshEventHandler: (() => void) | null = null;
    private returnSyncTrigger: NewWorksReturnSyncTrigger | null = null;
    private continuousBatchOpen: ContinuousBatchOpenController | null = null;
    private continuousProgressModal: BatchOpenProgressController | null = null;
    /** 番号库变化事件订阅与局部对账（初始化完成后挂上，页面销毁时释放） */
    private viewedChangeSync: NewWorksViewedChangeSync | null = null;
    private viewedChangeUnsubscribe: (() => void) | null = null;
    private domReadyController: AbortController | null = null;
    private readonly initializeSingleFlight = createSingleFlightAsyncTask(() => this.initializeInternal());
    private readonly diagnosticMode = readNewWorksDiagnosticMode();
    private readonly autoSyncScheduler = createNewWorksAutoSyncScheduler({
        run: () => { void this.autoSyncStatus(); },
        schedule: callback => scheduleHomeChartRender(callback, { timeoutMs: 1200 }),
    });
    private readonly statsScheduler = createNewWorksAutoSyncScheduler({
        run: () => { void this.renderStats(); },
        schedule: callback => scheduleHomeChartRender(callback, { timeoutMs: 1200 }),
    });

    constructor() {
        enableNewWorksDiagnosticsFromQuery(window.location.search);
    }

    /**
     * 初始化新作品标签页
     */
    async initialize(): Promise<void> {
        if (this.isInitialized) return;
        return this.initializeSingleFlight();
    }

    private async initializeInternal(): Promise<void> {
        if (this.isInitialized) return;
        this.ensureLifecycle();
        try {
            console.log('[NewWorks] 开始初始化新作品标签页');

            // 确保DOM元素存在
            const domReady = await measureNewWorksInitializationPhase(
                'page.initialize.domReady.duration',
                () => this.waitForDOM(),
            );
            if (!domReady) return;

            // 11-02 G1：先恢复每页数量再绑定事件（保证首轮渲染即按持久化页大小取数）
            this.loadNewWorksPageSize();

            // 设置事件监听器
            await measureNewWorksInitializationPhase(
                'page.initialize.eventListeners.duration',
                () => this.setupEventListeners(),
            );

            // 监听刷新事件
            this.refreshEventHandler = () => {
                if (!this.active) return;
                console.log('[NewWorks] 收到刷新事件，重新渲染列表');
                this.render();
                void updateNewWorksCloudScanGuidance();
            };
            window.addEventListener('newworks-refresh', this.refreshEventHandler);

            // 去看完作品切回本页/把窗口切回来时：立刻和番号库对比一次，未读列表自动更新
            // （不靠手动刷新；也不吃 5 分钟自动同步的节流）
            this.returnSyncTrigger = createNewWorksReturnSyncTrigger({
                canSync: () => this.isInitialized && this.active,
                sync: () => this.syncStatusOnReturn(),
            });

            // 渲染页面
            await measureNewWorksInitializationPhase(
                'page.initialize.render.duration',
                () => this.render(),
            );
            // 云托管扫描引导行复评（fire-and-forget；判定失败静默隐藏，不影响页面）
            void updateNewWorksCloudScanGuidance();

            this.isInitialized = true;
            // 番号库写成功后广播变化的作品 id：只对命中的新作品做局部对账（回页面/聚焦的全量对比仍兜底）
            this.attachViewedChangeSubscription();
            // issue#52：刷新/重开后向 SW 查询扫描状态回填（fire-and-forget；查询失败 logError 静默跳过）
            void this.restoreManualScanState();
            // 自动同步状态不与首轮列表竞争；隐藏页会取消未启动的空闲任务。
            if (this.diagnosticMode.autoSync) this.autoSyncScheduler.request();
            console.log('[NewWorks] 新作品标签页初始化完成');
        } catch (error) {
            console.error('[NewWorks] 初始化新作品标签页失败:', error);
        }
    }

    /**
     * 批量打开当前页的未读新作品（只打开，不标已读：已读由和番号库对比后更新）
     */
    private async batchOpenCurrentPageUnread(): Promise<void> {
        await runUnreadBatchOpenWorkflow({
            filters: this.state.filters,
            page: this.state.getPage(),
            pageSize: this.getCurrentPageSize(),
            deps: {
                getCooldownRemaining: () => this.getUnreadBatchOpenCooldownRemaining(),
                getCooldownSeconds: () => this.getUnreadBatchOpenCooldownSeconds(),
                updateButton: options => this.updateBatchOpenUnreadButton(options),
                getNewWorks: query => newWorksManager.getNewWorks(query as any),
                confirm: async (options) => showBatchOpenConfirmDialog({
                    messageHtml: options.message,
                    continuousMessageHtml: await this.buildContinuousConfirmMessage(options.message),
                }),
                openWorkUrl: link => this.openNewWorkUrl(link),
                startContinuous: () => this.startContinuousBatchOpen(),
                wait: ms => new Promise<void>(resolve => setTimeout(resolve, ms)),
                startCooldown: () => this.startUnreadBatchOpenCooldown(),
                render: () => this.render(),
                showMessage,
                logWarn: (message, error) => console.warn(message, error),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    private async openNewWorkUrl(link: StoredSiteLink): Promise<void> {
        await this.openNewWorkTab(link, false);
    }

    /**
     * 打开一条新作品：返回新标签页的 tabId（拿不到为 null）。
     * @param background true = 后台标签页（不切走当前标签、不抢焦点），持续模式用
     */
    private async openNewWorkTab(link: StoredSiteLink, background: boolean): Promise<number | null> {
        // 记录里存的是扫描当时的绝对地址，域名可能已换/已注销：打开前按站点 + 站内路径换成当前线路；
        // 首选线路本身打不开（停放页/过期）时就换本站另一条能用的线路再打开。
        const resolved = await resolveStoredLinkForOpen(link);
        const target = resolved.url || link.url || '';
        if (!background && resolved.switchedFrom && resolved.switchedTo) {
            let toHost = resolved.switchedTo;
            try { toHost = new URL(resolved.switchedTo).host; } catch { /* 地址不合法就原样显示 */ }
            showMessage(`首选线路打不开，已换到 ${toHost}`, 'info');
        }
        if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
            return await new Promise<number | null>((resolve) => {
                try {
                    chrome.tabs.create({ url: target, active: !background }, (tab) => {
                        resolve(typeof tab?.id === 'number' ? tab.id : null);
                    });
                } catch { resolve(null); }
            });
        }
        window.open(target, '_blank');
        return null;
    }

    /** 持续模式：按全部未读排队，后台打开，盯本次打开的存活标签数续批 */
    private async startContinuousBatchOpen(): Promise<void> {
        if (this.continuousBatchOpen) return;
        const modal = showBatchOpenProgressModal({
            onStop: () => this.stopContinuousBatchOpen(),
            onClosed: () => { this.continuousProgressModal = null; },
            batchSize: UNREAD_BATCH_OPEN_SIZE,
        });
        this.continuousProgressModal = modal;
        const controller = createContinuousBatchOpen({
            batchSize: UNREAD_BATCH_OPEN_SIZE,
            intervalMs: UNREAD_BATCH_OPEN_INTERVAL_MS,
            listUnread: () => this.listAllUnreadWorks(),
            openWork: work => this.openNewWorkTab({ url: work.javdbUrl, siteId: work.siteId, sitePath: work.sitePath }, true),
            tabs: {
                onRemoved: listener => { try { chrome.tabs?.onRemoved?.addListener(listener); } catch { /* 无 tabs API 时只开首批 */ } },
                offRemoved: listener => { try { chrome.tabs?.onRemoved?.removeListener(listener); } catch { /* 同上 */ } },
            },
            onProgress: progress => modal.update(progress),
            onComplete: summary => {
                modal.complete(summary);
                this.continuousBatchOpen = null;
                this.startUnreadBatchOpenCooldown();
            },
        });
        this.continuousBatchOpen = controller;
        await controller.start();
    }

    private stopContinuousBatchOpen(): void {
        if (!this.continuousBatchOpen && !this.continuousProgressModal) return;
        this.continuousBatchOpen?.stop();
        this.continuousBatchOpen = null;
        this.continuousProgressModal?.close();
        this.continuousProgressModal = null;
        this.startUnreadBatchOpenCooldown();
    }

    /**
     * 勾选持续模式后的确认弹窗正文：把「当前页共有 N 个…」换成「全部未读共 N 个…」。
     * 查不到总数时返回 undefined（弹窗保留原正文，不编数字）。
     */
    private async buildContinuousConfirmMessage(baseMessage: string): Promise<string | undefined> {
        try {
            const result = await newWorksManager.getNewWorks({ filter: 'unread', page: 1, pageSize: 1, includeStats: false });
            const total = typeof result.total === 'number' && result.total > 0 ? result.total : 0;
            if (total <= 0) return undefined;
            const summary = `全部未读共 ${total} 个作品，将开启持续模式逐批打开（每批 ${UNREAD_BATCH_OPEN_SIZE} 个，批次间隔 ${UNREAD_BATCH_OPEN_INTERVAL_SECONDS} 秒）：本次打开的影片页少于 ${UNREAD_BATCH_OPEN_SIZE} 个时自动打开下一批，继续吗？`;
            const replaced = baseMessage.replace(/^<p>[\s\S]*?<\/p>/, `<p>${summary}</p>`);
            return replaced === baseMessage ? undefined : replaced;
        } catch {
            return undefined;
        }
    }

    /**
     * 全部未读（持续模式用）：按当前列表的排序方式分页取全量，不限当前页。
     * 用户切了「按发现时间（最新 / 最早）」，排队与打开顺序就跟着切。
     */
    private async listAllUnreadWorks(): Promise<NewWorkRecord[]> {
        const sort = this.state.filters?.sort || 'discoveredAt_desc';
        const pageSize = 100;
        const out: NewWorkRecord[] = [];
        for (let page = 1; page <= 200; page += 1) {
            const result = await newWorksManager.getNewWorks({ filter: 'unread', sort, page, pageSize, includeStats: false });
            const works = Array.isArray(result.works) ? result.works : [];
            out.push(...works.filter(work => work && !work.isRead));
            if (!result.hasMore || works.length === 0) break;
        }
        return out;
    }

    private getCurrentPageSize(): number {
        return getNewWorksPageSize(this.state.filters.filter, this.state.getPageSize());
    }

    // 11-02 G1：每页数量初始化/持久化（settings 顶层键 newWorksPageSize，缺省 10）
    private loadNewWorksPageSize(): void {
        const stored = STATE.settings?.newWorksPageSize;
        this.state.setPageSize(typeof stored === 'number' ? stored : NEW_WORKS_PAGE_SIZE_DEFAULT);
    }

    private persistNewWorksPageSize(size: number): void {
        STATE.settings.newWorksPageSize = size;
        void saveSettingsTopLevelDelta(
            newWorksSettingsDeltaWriter,
            STATE.settings,
            ['newWorksPageSize'],
            () => ({ newWorksPageSize: STATE.settings.newWorksPageSize }),
        ).catch(() => {});
    }

    private applyNewWorksPageSizeChange(size: number): void {
        this.state.setPageSize(size);
        this.state.setPage(1);
        this.persistNewWorksPageSize(size);
        void this.render();
    }

    private getUnreadBatchOpenCooldownRemaining(now: number = Date.now()): number {
        return this.state.getUnreadBatchOpenCooldownRemaining(now);
    }

    private getUnreadBatchOpenCooldownSeconds(now: number = Date.now()): number {
        return this.state.getUnreadBatchOpenCooldownSeconds(now);
    }

    private startUnreadBatchOpenCooldown(): void {
        this.state.startUnreadBatchOpenCooldown();
        if (this.unreadBatchOpenCooldownTimer) {
            window.clearInterval(this.unreadBatchOpenCooldownTimer);
        }

        this.updateBatchOpenUnreadButton();
        this.unreadBatchOpenCooldownTimer = window.setInterval(() => {
            this.updateBatchOpenUnreadButton();
            if (this.getUnreadBatchOpenCooldownRemaining() <= 0 && this.unreadBatchOpenCooldownTimer) {
                window.clearInterval(this.unreadBatchOpenCooldownTimer);
                this.unreadBatchOpenCooldownTimer = undefined;
            }
        }, 1000);
    }

    private updateBatchOpenUnreadButton(options?: { loading?: boolean }): void {
        updateBatchOpenUnreadButtonState({
            loading: options?.loading,
            cooldownSeconds: this.getUnreadBatchOpenCooldownSeconds(),
            maxOpenCount: UNREAD_BATCH_OPEN_SIZE,
            batchIntervalSeconds: UNREAD_BATCH_OPEN_INTERVAL_SECONDS,
        });
    }

    /**
     * 等待DOM元素准备就绪
     */
    private async waitForDOM(): Promise<boolean> {
        this.domReadyController?.abort();
        const controller = new AbortController();
        this.domReadyController = controller;

        const ready = await waitForDomReady(() => {
                const newWorksTab = document.getElementById('tab-new-works');
                const checkNowBtn = document.getElementById('checkNowBtn');
                const syncStatusBtn = document.getElementById('syncStatusBtn');
                const cleanupReadBtn = document.getElementById('cleanupReadWorksBtn');
                const addSubscriptionBtn = document.getElementById('addSubscriptionBtn');
                const manageSubscriptionsBtn = document.getElementById('manageSubscriptionsBtn');
                const batchOpenUnreadBtn = document.getElementById('batchOpenUnreadBtn');
                const selectAllCurrentPageBtn = document.getElementById('selectAllCurrentPageBtn');
                const selectAllResultsBtn = document.getElementById('selectAllResultsBtn');
                const clearSelectionBtn = document.getElementById('clearSelectionBtn');
                const batchOpenSelectedBtn = document.getElementById('batchOpenSelectedBtn');

                return Boolean(newWorksTab && checkNowBtn && syncStatusBtn && cleanupReadBtn && addSubscriptionBtn && manageSubscriptionsBtn && batchOpenUnreadBtn && selectAllCurrentPageBtn && selectAllResultsBtn && clearSelectionBtn && batchOpenSelectedBtn);
        }, { signal: controller.signal });

        if (this.domReadyController === controller) {
            this.domReadyController = null;
        }
        if (ready) {
            console.log('新作品标签页DOM元素已准备就绪');
        }
        return ready;
    }

    /**
     * 设置事件监听器
     */
    private async setupEventListeners(): Promise<void> {
        // 使用事件委托，确保在DOM元素存在时绑定事件
        this.bindButtonEvents();
        this.bindFormEvents();
    }

    /**
     * 绑定按钮事件
     */
    private bindButtonEvents(): void {
        attachNewWorksButtonEvents({
            checkNow: () => this.checkNewWorksNow(),
            syncStatus: () => this.syncNewWorksStatus(),
            setupSyncHelp: () => this.setupHelpIcon(),
            setupCheckNowHelp: () => this.setupCheckNowHelpIcon(),
            addSubscription: () => this.showAddSubscriptionModal(),
            manageSubscriptions: () => this.showManageSubscriptionsModal(),
            confirmCleanupRead: () => showDanger('将删除所有已读的新作品，操作不可撤销，确认继续？', '清理已读'),
            cleanupReadWorks: () => newWorksManager.cleanupReadWorks(),
            render: () => this.render(),
            showMessage,
            logError: (message, error) => console.error(message, error),
            batchOpenUnread: () => this.batchOpenCurrentPageUnread(),
            updateBatchOpenUnreadButton: () => this.updateBatchOpenUnreadButton(),
            selectAllCurrentPage: () => this.selectAllCurrentPage(),
            selectAllResults: () => this.allResultsSelection.toggle(this.state.filters),
            clearSelection: () => this.clearSelection(),
            batchOpenSelected: () => this.batchOpenSelected(),
            batchDeleteSelected: () => this.batchDeleteSelected(),
        });
        this.setupEnableCloudScanHelpIcon();
    }

    /**
     * 绑定表单事件
     */
    private bindFormEvents(): void {
        attachNewWorksFilterControls(this.state.filters, {
            setPage: page => { this.state.setPage(page); },
            render: () => this.render(),
            debounceRender: () => this.debounceRender(),
            clearSelection: () => this.clearSelection(),
            setAllResultsAvailable: total => this.allResultsSelection.setAvailable(total),
        });

        // 11-02 G1：每页数量选择器（change → 落盘 + 回 1 页 + 重渲染）
        const pageSizeSelect = document.getElementById('newWorksPageSizeSelect') as HTMLSelectElement | null;
        if (pageSizeSelect) {
            attachNewWorksPageSizeControl({
                select: pageSizeSelect,
                getPageSize: () => this.state.getPageSize(),
                onPageSizeChange: size => this.applyNewWorksPageSizeChange(size),
            });
        }
    }

    /**
     * 渲染页面
     */
    private async render(): Promise<void> {
        if (!this.active || this.state.isLoading()) return;

        const generation = ++this.renderGeneration;
        
        try {
            this.state.setLoading(true);
            await renderNewWorksPage({
                options: this.diagnosticMode,
                renderList: () => this.renderNewWorksList(),
                renderStats: stats => this.renderStats(stats),
                scheduleStats: () => this.statsScheduler.request(),
            });
            if (!this.active || generation !== this.renderGeneration) return;
        } catch (error) {
            console.error('渲染新作品页面失败:', error);
        } finally {
            this.state.setLoading(false);
        }
    }

    private ensureLifecycle(): void {
        if (this.lifecycleUnregister) return;
        this.lifecycleUnregister = dashboardTabLifecycle.register('tab-new-works', {
            onActive: () => {
                this.active = true;
                this.autoSyncScheduler.setActive(true);
                this.statsScheduler.setActive(true);
                // 新站发现这块跟着页面进眼前：它自己会读列表，新作品页不驱动它。
            },
            onRestore: () => {
                this.active = true;
                this.autoSyncScheduler.setActive(true);
                this.statsScheduler.setActive(true);
                // 切回本页时重新挂上：这块自己会重读发现列表与筛选，不用新作品页喂数据。
                if (this.isInitialized) {
                    void this.render();
                    void updateNewWorksCloudScanGuidance();
                    this.updateBatchOpenUnreadButton();
                    // 从作品页切回来时再对一次番号库：已看的作品由番号库状态决定是否离开未读。
                    this.syncStatusOnReturn();
                } else {
                    // 初始化可能在隐藏时被取消，恢复后允许重新建立一次初始化流程。
                    void this.initialize().then(() => {
                        if (!this.isInitialized && this.active) void this.initialize();
                    });
                }
            },
            onHidden: () => { this.suspendForHiddenTab(); },
            onDispose: () => {
                this.autoSyncScheduler.dispose();
                this.statsScheduler.dispose();
                this.suspendForHiddenTab();
                if (this.refreshEventHandler) {
                    window.removeEventListener('newworks-refresh', this.refreshEventHandler);
                    this.refreshEventHandler = null;
                }
                this.returnSyncTrigger?.dispose();
                this.returnSyncTrigger = null;
                this.detachViewedChangeSubscription();
                this.lifecycleUnregister?.();
                this.lifecycleUnregister = null;
            },
        });
    }

    private suspendForHiddenTab(): void {
        this.stopContinuousBatchOpen();
        this.allResultsSelection.invalidate();
        this.allResultsSelection.setAvailable(undefined);
        this.active = false;
        this.autoSyncScheduler.setActive(false);
        this.statsScheduler.setActive(false);
        this.renderGeneration += 1;
        this.domReadyController?.abort();
        this.domReadyController = null;
        this.detachProgressListener();
        if (this.unreadBatchOpenCooldownTimer) {
            window.clearInterval(this.unreadBatchOpenCooldownTimer);
            this.unreadBatchOpenCooldownTimer = undefined;
        }
        this.progressEl?.remove();
        this.progressEl = undefined;
        document.getElementById('newWorksStatsContainer')?.replaceChildren();
        document.getElementById('newWorksList')?.replaceChildren();
        document.getElementById('newWorksPagination')?.replaceChildren();
        this.state.setLoading(false);
    }

    /**
     * 渲染统计信息
     */
    private async renderStats(stats?: import('../../types').NewWorksStats): Promise<void> {
        await renderNewWorksStatsRuntime({
            filters: this.state.filters,
            stats,
            deps: {
                getStats: async () => {
                    recordNewWorksDiagnosticCounter('page.stats.calls');
                    const end = beginNewWorksDiagnosticSpan('page.stats.duration');
                    try { return await newWorksManager.getStats(); } finally { end(); }
                },
                setPage: page => { this.state.setPage(page); },
                render: () => this.render(),
                openSubscriptionManager: () => {
                    const manageBtn = document.getElementById('manageSubscriptionsBtn') as HTMLButtonElement | null;
                    manageBtn?.click();
                },
                updateLastCheckTimeDisplay: lastCheckTime => this.updateLastCheckTimeDisplay(lastCheckTime),
                logInfo: (message, data) => data === undefined ? console.log(message) : console.log(message, data),
                logWarn: message => console.warn(message),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 渲染新作品列表
     */
    private async renderNewWorksList(): Promise<RenderNewWorksListResult | undefined> {
        return await renderNewWorksListRuntime({
            filters: this.state.filters,
            page: this.state.getPage(),
            pageSize: this.getCurrentPageSize(),
            selectedWorks: this.state.selectedWorks,
            deps: {
                getNewWorks: async query => {
                    recordNewWorksDiagnosticCounter('page.list.calls');
                    const end = beginNewWorksDiagnosticSpan('page.list.duration');
                    try { return await newWorksManager.getNewWorks({ ...query, includeStats: false }); } finally { end(); }
                },
                setPage: page => { this.state.setPage(page); },
                render: () => this.render(),
                updateBatchOpenUnreadButton: () => this.updateBatchOpenUnreadButton(),
                markWorksAsRead: workIds => this.markWorksAsRead(workIds),
                visitWork: workId => this.visitWork(workId),
                deleteWorks: workIds => this.deleteWorks(workIds),
                updateBatchOperations: () => this.updateBatchOperations(),
                onSelectionChanged: () => this.allResultsSelection.onSelectionChanged(),
                setAllResultsAvailable: total => this.allResultsSelection.setAvailable(total),
                logInfo: (message, data) => data === undefined ? console.log(message) : console.log(message, data),
                logWarn: message => console.warn(message),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 防抖函数
     */
    private debounce(func: Function, wait: number) {
        let timeout: NodeJS.Timeout;
        return function executedFunction(...args: any[]) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    }

    /**
     * 标记作品为已读
     */
    private async markWorksAsRead(workIds: string[]): Promise<void> {
        await runMarkWorksAsReadWorkflow({
            workIds,
            deps: {
                markAsRead: ids => newWorksManager.markAsRead(ids),
                render: () => this.render(),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 访问作品
     */
    private async visitWork(workId: string): Promise<void> {
        await runVisitWorkWorkflow({
            workId,
            deps: {
                getNewWorks: query => newWorksManager.getNewWorks(query),
                openUrl: link => this.openNewWorkUrl(link),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 删除作品
     */
    private async deleteWorks(workIds: string[]): Promise<void> {
        await runDeleteWorksWorkflow({
            workIds,
            deps: {
                confirm: message => confirm(message),
                deleteWorks: ids => newWorksManager.deleteWorks(ids),
                clearSelection: () => this.clearSelection(),
                render: () => this.render(),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 同步新作品状态
     */
    private async syncNewWorksStatus(): Promise<void> {
        await runNewWorksStatusSyncWorkflow({
            deps: {
                setSyncButtonLoading: loading => this.setSyncStatusButtonLoading(loading),
                syncWithVideoRecords: async () => {
                    recordNewWorksDiagnosticCounter('page.manualSync.calls');
                    const end = beginNewWorksDiagnosticSpan('page.manualSync.duration');
                    try { return await newWorksManager.syncWithVideoRecords({ force: true }); } finally { end(); }
                },
                render: () => this.render(),
                showMessage,
                logInfo: (message, data) => data === undefined ? console.log(message) : console.log(message, data),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    private setSyncStatusButtonLoading(loading: boolean): void {
        setSyncStatusButtonLoadingState(loading);
    }

    /**
     * 回到新作品页时按番号库重新对比一次（带 force，避免被自动同步的 5 分钟节流跳过）
     */
    private syncStatusOnReturn(): void {
        if (!this.diagnosticMode.autoSync) return;
        void this.autoSyncStatus(true);
    }

    /**
     * 订阅番号库变化事件：只对变化的作品做局部对账，不必等回到页面
     * （页面未初始化/不在前台时事件被忽略，回到页面时的全量对比负责兜底）
     */
    private attachViewedChangeSubscription(): void {
        if (this.viewedChangeUnsubscribe) return;
        this.viewedChangeSync = createNewWorksViewedChangeSync({
            canApply: () => this.isInitialized && this.active,
            apply: ids => newWorksManager.applyViewedStatusChanges(ids),
            // 防抖重绘：连续变化合并到下一次，render 内部还有 active/loading 保护
            render: () => this.debounceRender(),
            logInfo: message => console.log(message),
            logError: (message, error) => console.error(message, error),
        });
        const sync = this.viewedChangeSync;
        this.viewedChangeUnsubscribe = subscribeViewedChanges(payload => {
            sync.handle(payload.ids);
        });
    }

    /**
     * 取消番号库变化事件订阅并丢弃未执行的合并任务
     */
    private detachViewedChangeSubscription(): void {
        this.viewedChangeUnsubscribe?.();
        this.viewedChangeUnsubscribe = null;
        this.viewedChangeSync?.dispose();
        this.viewedChangeSync = null;
    }

    /**
     * 自动同步状态（静默执行）
     * @param force 跳过自动同步的节流间隔（回到页面时用）
     */
    private async autoSyncStatus(force = false): Promise<void> {
        await runNewWorksAutoStatusSyncWorkflow({
            deps: {
                syncWithVideoRecords: async () => {
                    recordNewWorksDiagnosticCounter('page.autoSync.calls');
                    const end = beginNewWorksDiagnosticSpan('page.autoSync.duration');
                    try { return await newWorksManager.syncWithVideoRecords({ force }); } finally { end(); }
                },
                render: () => this.render(),
                logInfo: message => console.log(message),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    /**
     * 设置帮助图标的自定义tooltip
     */
    private setupHelpIcon(): void {
        const helpIcon = document.getElementById('syncStatusHelpIcon');
        if (!helpIcon) return;

        const helpText = '将新作品列表中的作品状态与番号库同步。\n\n例如：如果某个新作品在番号库中被标记为"已看"或"已浏览"，点击此按钮后会自动更新新作品列表中的状态。\n\n建议在浏览完作品后点击此按钮，保持状态一致。';
        attachNewWorksHelpTooltip(helpIcon, helpText);
    }

    /**
     * 设置立即检查按钮的帮助图标
     */
    private setupCheckNowHelpIcon(): void {
        const helpIcon = document.getElementById('checkNowHelpIcon');
        if (!helpIcon) return;

        const helpText = '立即检查所有已启用的订阅演员的新作品。\n\n系统会根据设置的并发数量同时检查多个演员，并自动过滤已看、已浏览等状态的作品。\n\n检查完成后，新发现的作品会显示在下方列表中。';
        attachNewWorksHelpTooltip(helpIcon, helpText);
    }

    /**
     * 设置开启云扫描按钮的帮助图标
     */
    private setupEnableCloudScanHelpIcon(): void {
        const helpIcon = document.getElementById('enableCloudScanHelpIcon');
        if (!helpIcon) return;

        const helpText = '云扫描未开启：电脑关机期间，云服务会按你的订阅列表定时扫描新作品。\n\n点击前往设置页开启云扫描；开启后由云端定时执行，无需本机保持开机。';
        attachNewWorksHelpTooltip(helpIcon, helpText);
    }

    /**
     * 更新批量操作状态
     */
    private updateBatchOperations(): void {
        syncNewWorksBatchOperations(this.state.selectedWorks);
    }

    /**
     * 本页全选
     */
    private selectAllCurrentPage(): void {
        this.allResultsSelection.onSelectionChanged();
        selectAllCurrentNewWorksPage(this.state.selectedWorks);
        this.updateBatchOperations();
    }

    /**
     * 清空选择
     */
    private clearSelection(): void {
        this.allResultsSelection.onSelectionChanged();
        console.log('执行清空选择，当前选中数量:', this.state.selectedWorks.size);
        clearNewWorksSelection(this.state.selectedWorks);
        this.updateBatchOperations();
        console.log('清空选择完成');
    }

    /**
     * 批量打开（已选）
     */
    private async batchOpenSelected(): Promise<void> {
        const ids = Array.from(this.state.selectedWorks);
        await runSelectedBatchOpenWorkflow({
            selectedIds: ids,
            deps: {
                confirm: options => showConfirm(options),
                setLoading: loading => this.setBatchOpenSelectedLoading(loading),
                getCurrentPageWork: id => getSelectedBatchCurrentPageWork(id),
                findWorkById: id => findSelectedBatchWorkById(id, query => newWorksManager.getNewWorks(query)),
                openWorkUrl: link => this.openNewWorkUrl(link),
                removeSelection: workIds => {
                    workIds.forEach(workId => this.state.selectedWorks.delete(workId));
                    this.allResultsSelection.onSelectionChanged();
                },
                render: () => this.render(),
                showMessage,
                updateBatchOperations: () => this.updateBatchOperations(),
                logWarn: (message, error) => console.warn(message, error),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    private setBatchOpenSelectedLoading(loading: boolean): void {
        setBatchOpenSelectedButtonLoading({
            loading,
            selectedCount: this.state.selectedWorks.size,
        });
    }

    /**
     * 批量删除（已选）
     */
    private async batchDeleteSelected(): Promise<void> {
        await runBatchDeleteSelectedWorkflow({
            selectedWorks: this.state.selectedWorks,
            deps: {
                confirm: options => showConfirm(options),
                setDeletingButtonLoading: (loading, selectedCount) => this.setBatchDeleteSelectedLoading(loading, selectedCount),
                deleteWorks: async workIds => {
                    await newWorksManager.deleteWorks(workIds);
                    this.allResultsSelection.onSelectionChanged();
                },
                render: () => this.render(),
                showMessage,
                updateBatchOperations: () => this.updateBatchOperations(),
                logError: (message, error) => console.error(message, error),
            },
        });
    }

    private setBatchDeleteSelectedLoading(loading: boolean, selectedCount: number): void {
        setBatchDeleteSelectedButtonLoadingState({
            loading,
            selectedCount,
        });
    }

    /**
     * 更新上一次检查时间显示
     */
    private updateLastCheckTimeDisplay(lastCheckTime?: number): void {
        updateNewWorksLastCheckTimeDisplay(lastCheckTime);
    }

    /**
     * 立即检查新作品
     */
    private async checkNewWorksNow(): Promise<void> {
        this.manualCheckInFlight = true;
        this.scanTerminalHandled = false;
        try {
            await runNewWorksManualCheckWorkflow({
                deps: {
                    setCheckingButtonLoading: loading => this.setCheckNowButtonLoading(loading),
                    getSubscriptions: () => newWorksManager.getSubscriptions(),
                    ensureProgressUI: () => this.ensureProgressUI(),
                    updateProgressUI: data => this.updateProgressUI(data),
                    attachProgressListener: () => this.attachProgressListener(),
                    detachProgressListener: () => this.detachProgressListener(),
                    hideProgressUIAfter: ms => this.hideProgressUIAfter(ms),
                    sendManualCheck: () => new Promise<any>((resolve) => {
                        // confirmRequired = 后台只收集不入库，弹窗确认后才写（无标记仍是旧直写）
                        chrome.runtime.sendMessage({ type: 'new-works-manual-check', confirmRequired: true }, resolve);
                    }),
                    confirmAndCommit: source => this.confirmAndCommitNewWorksManualResults(source),
                    render: () => this.render(),
                    showMessage,
                    logWarn: (message, error) => console.warn(message, error),
                    logError: (message, error) => console.error(message, error),
                    ackScanState: () => this.sendManualScanStateAck(),
                    consumePendingBatch: () => this.sendManualPendingBatchConsume(),
                },
            });
        } finally {
            this.manualCheckInFlight = false;
        }
    }

    private setCheckNowButtonLoading(loading: boolean): void {
        setCheckNowButtonLoadingState(loading);
    }

    /**
     * 手动检查结果的「确认后才入库」流程。
     * 适用范围 = 新作品页两条手动检查路径（立刻检查 / 订阅行单演员扫描）；
     * 演员选择器与演员页扫描按钮未接此流程，仍是当场扫描即入库。
     */
    private async confirmAndCommitNewWorksManualResults(source: NewWorksManualConfirmSource): Promise<void> {
        await runNewWorksManualConfirmWorkflow({
            deps: {
                showConfirmModal: ({ title, html, confirmLabel, cancelLabel }) => showConfirm({
                    title,
                    message: html,
                    isHtml: true,
                    confirmText: confirmLabel,
                    cancelText: cancelLabel,
                    type: 'info',
                    className: 'newworks-confirm-modal',
                }),
                sendManualCommit: (works: NewWorksManualPendingWork[]) => new Promise<NewWorksManualCommitResponse>((resolve) => {
                    chrome.runtime.sendMessage(
                        { type: 'new-works-manual-commit', works },
                        (response?: NewWorksManualCommitResponse) => {
                            if (chrome.runtime.lastError) {
                                resolve({ success: false, error: chrome.runtime.lastError.message });
                                return;
                            }
                            resolve(response || { success: false, error: '后台无响应' });
                        },
                    );
                }),
                render: () => this.render(),
                showMessage,
                logError: (message, error) => console.error(message, error),
            },
            source,
        });
    }

    /**
     * 创建进度UI（若不存在）
     */
    private ensureProgressUI(): void {
        // 世代 +1：旧延迟隐藏到期时若世代已变，不拆新扫描 UI
        this.progressUiGeneration++;
        this.progressEl = ensureNewWorksProgressUI(this.progressEl, {
            sendCancelMessage: () => {
                try {
                    chrome.runtime.sendMessage({ type: 'new-works-manual-cancel' }, (_res?: any) => {});
                } catch {}
            },
        });
    }

    /**
     * 更新进度UI
     */
    private updateProgressUI(data: NewWorksProgressData): void {
        updateNewWorksProgressUI(this.progressEl, data);
    }

    /**
     * 隐藏进度UI（延迟）
     */
    private hideProgressUIAfter(ms: number): void {
        const generation = this.progressUiGeneration;
        hideNewWorksProgressUIAfter(this.progressEl, ms, () => {
            if (this.progressUiGeneration === generation) this.progressEl = undefined;
        }, window, () => this.progressUiGeneration === generation);
    }

    /**
     * 绑定后台进度消息监听
     */
    private attachProgressListener(): void {
        this.progressListener = attachNewWorksProgressListener(
            this.progressListener,
            data => {
                this.updateProgressUI(data);
                // 本页发起的扫描由 sendResponse 结果路径收口（确认弹窗/直写提示）；finished 广播只服务离线恢复页
                if (data.finished && !this.manualCheckInFlight) this.onManualScanFinished(data);
            },
            chrome.runtime as any,
        );
    }

    /**
     * 解绑后台进度消息监听
     */
    private detachProgressListener(): void {
        this.progressListener = detachNewWorksProgressListener(this.progressListener, chrome.runtime as any);
    }

    /**
     * 显示添加订阅弹窗
     */
    private async showAddSubscriptionModal(): Promise<void> {
        await this.subscriptionActions.showAddSubscriptionModal();
    }

    /**
     * 显示管理订阅弹窗
     */
    private async showManageSubscriptionsModal(): Promise<void> {
        await this.subscriptionActions.showManageSubscriptionsModal();
    }
    /**
     * issue#52：刷新/重开后向 SW 查询手动扫描状态并回填
     * （running → 恢复进度 UI + 取消按钮；terminal → 一次性提示；idle → 无操作）
     */
    private async restoreManualScanState(): Promise<void> {
        let restoredRunning: RestoreRunningScanState | null = null;
        await restoreNewWorksScanState({
            queryStatus: () => this.queryManualScanState(),
            restoreProgressUI: state => {
                restoredRunning = state;
                this.restoreManualScanProgressUI(state);
            },
            showSummaryToast: (status, result) => showMessage(buildScanSummaryToastMessage(status, result), 'info'),
            showInterruptedToast: () => showMessage(buildScanInterruptedToastMessage(), 'info'),
            logError: (message, error) => console.error('[NewWorks]', message, error),
            restorePendingWorks: (status, result) => {
                this.runRestoredPendingConfirmFlow(status, result);
            },
            restoreOrphanPendingWorks: () => {
                this.runRestoredPendingWorkflow();
            },
        });
        if (!restoredRunning) return;
        // 二次查询：兜「首查与 UI 恢复之间扫描已结束、本页错过终态广播」窗口
        // （terminal 已被 SW 查询侧消费；广播与回填双路径由 scanTerminalHandled 互斥防重复提示）
        const recheck = await this.queryManualScanStateSafe();
        if (!recheck) return;
        if (recheck.status === 'done' || recheck.status === 'cancelled') {
            this.onManualScanFinished({
                finished: true,
                cancelled: recheck.status === 'cancelled',
                resultSummary: recheck.result,
            });
        } else if (recheck.status === 'interrupted') {
            showMessage(buildScanInterruptedToastMessage(), 'info');
        }
    }

    /** running 回填：恢复进度 UI + 取消按钮 + 进行中按钮态（取消机制零改动，原样复用） */
    private restoreManualScanProgressUI(state: RestoreRunningScanState): void {
        this.setCheckNowButtonLoading(true);
        this.ensureProgressUI();
        this.updateProgressUI({
            processed: state.processed,
            total: state.total,
            identifiedTotal: state.identifiedTotal,
            pendingTotal: state.pendingTotal,
            actorName: state.actorName,
            activeActorNames: state.activeActorNames,
            concurrency: state.concurrency,
        });
        this.attachProgressListener();
    }

    /**
     * 终态收口（双路径入口：SW finished 广播 / 查询回填二次查询）；
     * scanTerminalHandled 保证每页加载只收口一次（防广播与回填竞态重复提示）
     */
    private onManualScanFinished(data: NewWorksProgressData): void {
        if (this.scanTerminalHandled) return;
        this.scanTerminalHandled = true;
        this.detachProgressListener();
        this.setCheckNowButtonLoading(false);
        this.hideProgressUIAfter(1500);
        if (!data.error && data.resultSummary) {
            showMessage(buildScanSummaryToastMessage(data.cancelled ? 'cancelled' : 'done', data.resultSummary), 'info');
            // 10-19：终态收集数 > 0 → 取回 SW 持久化作品弹入库确认弹窗（刷新后回填页的终态收口路径）
            if (typeof data.resultSummary.pendingCount === 'number' && data.resultSummary.pendingCount > 0) {
                this.runRestoredPendingConfirmFlow(data.cancelled ? 'cancelled' : 'done', data.resultSummary);
            }
        }
        this.sendManualScanStateAck();
    }

    /** 查询 SW 手动扫描状态（失败 reject；调用方决定静默或记日志） */
    private queryManualScanState(): Promise<ScanStatusQueryResult> {
        return new Promise<ScanStatusQueryResult>((resolve, reject) => {
            try {
                chrome.runtime.sendMessage({ type: 'new-works-manual-scan-status' }, (response: any) => {
                    const lastError = chrome.runtime.lastError;
                    if (lastError) {
                        reject(new Error(lastError.message || 'scan status query failed'));
                        return;
                    }
                    if (!response || response.success !== true || !response.status || typeof response.status !== 'object') {
                        reject(new Error(response && response.error ? String(response.error) : 'scan status query failed'));
                        return;
                    }
                    resolve(this.mapScanStatusResponse(response.status));
                });
            } catch (error) {
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    private async queryManualScanStateSafe(): Promise<ScanStatusQueryResult | null> {
        try {
            return await this.queryManualScanState();
        } catch {
            return null;
        }
    }

    /** SW 侧完整状态 → 页面侧扁平形态（防御性字段过滤） */
    private mapScanStatusResponse(status: any): ScanStatusQueryResult {
        if (status.status === 'running') {
            return {
                status: 'running',
                processed: typeof status.processed === 'number' ? status.processed : 0,
                total: typeof status.total === 'number' ? status.total : 0,
                identifiedTotal: typeof status.identifiedTotal === 'number' ? status.identifiedTotal : 0,
                pendingTotal: typeof status.pendingTotal === 'number' ? status.pendingTotal : 0,
                actorName: typeof status.actorName === 'string' ? status.actorName : undefined,
                activeActorNames: Array.isArray(status.activeActorNames)
                    ? status.activeActorNames.filter((name: unknown): name is string => typeof name === 'string')
                    : [],
                concurrency: typeof status.concurrency === 'number' ? status.concurrency : undefined,
            };
        }
        if (status.status === 'done' || status.status === 'cancelled') {
            return {
                status: status.status,
                result: status.result && typeof status.result === 'object' ? status.result : undefined,
            };
        }
        if (status.status === 'interrupted') {
            return { status: 'interrupted' };
        }
        return { status: 'idle' };
    }

    /** 终态消费确认（SW 只清 terminal；running/SW 缺席均安全 no-op） */
    private sendManualScanStateAck(): void {
        try {
            chrome.runtime.sendMessage({ type: 'new-works-manual-scan-ack' }, () => {
                void chrome.runtime.lastError;
            });
        } catch {}
    }

    /** 10-19：取回 SW 持久化的 pending 批次（只读不消费；SW 缺席/失败静默 null） */
    private queryManualPendingBatchSafe(): Promise<ManualPendingBatch | null> {
        return new Promise<ManualPendingBatch | null>((resolve) => {
            try {
                chrome.runtime.sendMessage({ type: 'new-works-manual-pending-fetch' }, (response: any) => {
                    if (chrome.runtime.lastError || !response || response.success !== true) {
                        resolve(null);
                        return;
                    }
                    resolve(response.batch && typeof response.batch === 'object' ? response.batch : null);
                });
            } catch {
                resolve(null);
            }
        });
    }

    /** 10-19：pending 批次清盘（fire-and-forget；SW 缺席/失败静默——SW 侧幂等，下一批次覆盖兜底） */
    private sendManualPendingBatchConsume(): void {
        try {
            chrome.runtime.sendMessage({ type: 'new-works-manual-pending-consume' }, () => {
                void chrome.runtime.lastError;
            });
        } catch {}
    }

    /**
     * 10-19：terminal（done/cancelled）+ pendingCount>0 → 取回持久化作品喂入库确认弹窗（恢复回填）。
     * 双路径入口：刷新回填（restoreManualScanState terminal 分支）/ 终态收口（onManualScanFinished）；
     * 同一次页载至多一路径触发（首查 terminal 与 running 回填互斥），两页同开时先到者确认收口清盘，
     * 后到者 fetch=null 自然 no-op（批次只弹一次）。
     */
    private runRestoredPendingConfirmFlow(status: 'done' | 'cancelled', result: ManualScanResultSummary): void {
        void this.runRestoredPendingWorkflow();
    }

    /**
     * 10-05 F-2：孤儿批次页载再弹入口（restoreManualScanState idle/interrupted 分支）。
     * 与 terminal 回填同一工作流：取回批次→喂既有确认弹窗（R1 恢复脚注）→收口必清盘。
     * 批次在位=用户尚未收口的旧终态批次；再弹后确认/取消均清盘，单页载至多弹一次（状态互斥）。
     */
    private runRestoredPendingWorkflow(): void {
        void runNewWorksRestoredPendingWorkflow({
            deps: {
                fetchPendingBatch: () => this.queryManualPendingBatchSafe(),
                confirmAndCommit: source => this.confirmAndCommitNewWorksManualResults(source),
                consumePendingBatch: () => this.sendManualPendingBatchConsume(),
                logError: (message, error) => console.error('[NewWorks]', message, error),
            },
        });
    }
}

// 导出实例
export const newWorksTab = new NewWorksTab();
