/**
 * 数据同步UI管理模块
 */

import { emit } from '../services/eventBus';
import type { SyncType, SyncProgress, SyncResult } from './types';
import type { SyncMode } from '../config/syncConfig';
import { recordSiteSyncCompleted } from '../../platform/storage/siteLastSync';
import { JAVDB_ACTOR_SOURCE } from '../../shared/records/actorSource';

/**
 * 同步结果条的节点标识：这块条在模板里就一个出处
 * （`apps/extension/src/dashboard/partials/tabs/sync.html` 的 `<div id="syncResult">`），
 * 查找键只许用这里的常量，模板与查找键的同源关系由
 * `tests/regression/syncResultBannerTargets.test.ts` 钉住。
 */
export const SYNC_RESULT_BANNER_ID = 'syncResult';

/**
 * 同步结果条里承载那句结果的文案节点标识，与上面的条子同一套规矩：
 * 只在本文件定义一次，模板照着写，两边不一致就让锁变红。
 */
export const SYNC_RESULT_TEXT_ID = 'syncResultText';

/** 缺节点时的告警要指回模板，改版的人一眼知道该补哪儿。 */
const SYNC_RESULT_TEMPLATE_PATH = 'apps/extension/src/dashboard/partials/tabs/sync.html';

/**
 * UI管理类
 */
export class SyncUI {
    private static instance: SyncUI;
    private currentSyncType: SyncType | null = null;
    private currentSyncMode: SyncMode | null = null;
    private eventsInitialized = false; // 跟踪事件是否已初始化
    private static globalInitialized = false; // 全局初始化标志

    private constructor() {}

    public static getInstance(): SyncUI {
        if (!SyncUI.instance) {
            SyncUI.instance = new SyncUI();
        }
        return SyncUI.instance;
    }

    /**
     * 初始化数据同步UI
     */
    public async init(): Promise<void> {
        if (SyncUI.globalInitialized) {
            return; // 防止重复初始化
        }

        // 这两块是同步页真正在用的节点：进度区的取消按钮与「已获取影片」列表。
        // 12-08 之前 `init()` 先调 `renderSyncOptions()`，而它找的是
        // `.sync-options-grid`——那个容器已被 `a70588390`（12-01）从模板删掉，
        // 函数第一行就 return，连带把 `bindSyncEvents()` 里那条 `video-fetched` 监听
        // 一起掐死：`api.ts:1815` 每次取到一部影片都在发这个事件，却已经没有任何人听，
        // 进度区里那块「已获取影片」从 12-01 起就再也没填上过。死渲染删掉的同时，
        // 这条还活着的接线搬到这里单独挂，宿主与查找键的同源关系由
        // `tests/regression/syncHostNodesSingleSource.test.ts` 钉住。
        this.bindFetchedVideosEvent();
        if (!this.eventsInitialized) {
            this.bindCancelSyncEvent();
            this.eventsInitialized = true;
        }

        SyncUI.globalInitialized = true;
    }

    /**
     * 挂「已获取影片」那块的接线。
     *
     * 这是 12-08 从死的 `bindSyncEvents()` 里搬出来的唯一还活着的一条：
     * 发送方 `api.ts` 每取到一部影片就发一次 `video-fetched`，接收方是本模块，
     * 宿主节点 `#fetchedVideosList` / `#fetchedVideosContainer` 写在同步页模板里。
     * 这三个名字的同源关系由 `tests/regression/syncHostNodesSingleSource.test.ts` 钉住——
     * 改版把节点删掉、或把查找键改成第二处抄的字面量，那条锁当场红。
     */
    private bindFetchedVideosEvent(): void {
        document.addEventListener('video-fetched', ((event: CustomEvent) => {
            const { videoNumber, videoTitle, isSuccess } = event.detail;
            this.addFetchedVideo(videoNumber, videoTitle, isSuccess);
        }) as EventListener);
    }

    // 演员性别同步功能已移除，性别信息将从分类页面直接获取

    /**
     * 绑定取消同步按钮事件
     *
     * 这是 `#cancelSyncBtn` 全仓唯一的一处点击绑定：取消动作的接收方（`dataSync/index.ts` 的
     * `handleCancelSyncRequest` → 停掉所有同步 + 复位这块进度）与按钮的复位都在本模块，
     * 绑定也只能有这一处。数据同步标签页曾另绑过一次，一次点击派发两次取消请求、
     * 页面每次重新初始化还会再多一次；12-04 已删掉那一处，不许再绑回来
     * （钉住的地方见 `tests/dom/syncCancelClickOnce.test.ts`）。
     */
    private bindCancelSyncEvent(): void {
        const cancelBtn = document.getElementById('cancelSyncBtn');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', () => {
                this.handleCancelSync();
            });
        }
    }

    /**
     * 处理取消同步
     */
    private async handleCancelSync(): Promise<void> {
        // 触发取消同步事件
        const event = new CustomEvent('sync-cancel-requested');
        document.dispatchEvent(event);
    }

    /**
     * 设置按钮加载状态
     */
    public setButtonLoading(buttonId: string, loading: boolean): void {
        const button = document.getElementById(buttonId) as HTMLButtonElement;
        if (!button) return;

        if (loading) {
            button.classList.add('loading');
            button.disabled = true;
            // 保存原始文本
            const originalText = button.querySelector('span')?.textContent || button.textContent;
            button.setAttribute('data-original-text', originalText || '');

            // 更新按钮文本
            const span = button.querySelector('span');
            if (span) {
                span.textContent = '同步中...';
            }
        } else {
            button.classList.remove('loading');
            button.disabled = false;

            // 恢复原始文本
            const originalText = button.getAttribute('data-original-text');
            if (originalText) {
                const span = button.querySelector('span');
                if (span) {
                    span.textContent = originalText;
                }
                button.removeAttribute('data-original-text');
            }
        }
    }

    /**
     * 设置按钮成功状态
     */
    public setButtonSuccess(buttonId: string, message?: string): void {
        const button = document.getElementById(buttonId) as HTMLButtonElement;
        if (!button) return;

        button.classList.add('success');

        if (message) {
            const span = button.querySelector('span');
            if (span) {
                const originalText = span.textContent;
                span.textContent = message;

                // 3秒后恢复原始状态
                setTimeout(() => {
                    button.classList.remove('success');
                    if (originalText) {
                        span.textContent = originalText;
                    }
                }, 3000);
            }
        }
    }

    /**
     * 设置按钮错误状态
     */
    public setButtonError(buttonId: string, message?: string): void {
        const button = document.getElementById(buttonId) as HTMLButtonElement;
        if (!button) return;

        button.classList.add('error');

        if (message) {
            const span = button.querySelector('span');
            if (span) {
                const originalText = span.textContent;
                span.textContent = message;

                // 3秒后恢复原始状态
                setTimeout(() => {
                    button.classList.remove('error');
                    if (originalText) {
                        span.textContent = originalText;
                    }
                }, 3000);
            }
        }
    }

    /**
     * 显示/隐藏同步进度
     */
    public showSyncProgress(show: boolean): void {
        const progressElement = document.getElementById('syncProgress');
        const resultElement = document.getElementById(SYNC_RESULT_BANNER_ID);
        
        if (progressElement) {
            progressElement.style.display = show ? 'block' : 'none';
        }
        
        if (resultElement && show) {
            resultElement.style.display = 'none';
        }
        
        // 开始新同步时清空影片列表
        if (show) {
            this.clearFetchedVideos();
        }
    }

    /**
     * 更新同步进度
     */
    public updateProgress(progress: SyncProgress): void {
        // 检查是否为演员同步进度（包含stats信息）
        if (progress.stats) {
            this.updateActorSyncProgress(progress);
            return;
        }

        // 更新阶段信息显示
        this.updatePhaseInfo(progress);

        if (progress.stage === 'pages') {
            this.updatePagesProgress(progress);
        } else if (progress.stage === 'details') {
            this.updateDetailsProgress(progress);
        } else {
            // 向后兼容：如果没有stage，默认更新详情进度
            this.updateDetailsProgress(progress);
        }
    }

    /**
     * 更新演员同步进度（使用统计信息而非进度条）
     */
    private updateActorSyncProgress(progress: SyncProgress): void {
        const stats = progress.stats!;

        // 获取或创建演员同步统计容器
        let actorStatsContainer = document.getElementById('actorSyncStats');
        if (!actorStatsContainer) {
            actorStatsContainer = this.createActorStatsContainer();
        }

        // 显示统计容器，隐藏传统进度条
        actorStatsContainer.style.display = 'block';
        this.hidePagesProgress();
        this.hideDetailsProgress();

        // 更新统计信息
        this.updateActorStats(stats, progress.message);
    }

    /**
     * 创建演员同步统计容器
     */
    private createActorStatsContainer(): HTMLElement {
        const progressContainer = document.getElementById('syncProgress');
        if (!progressContainer) {
            throw new Error('Progress container not found');
        }

        // 查找 .progress-section 容器
        const progressSection = progressContainer.querySelector('.progress-section');
        if (!progressSection) {
            throw new Error('Progress section not found');
        }

        const container = document.createElement('div');
        container.id = 'actorSyncStats';
        container.className = 'actor-sync-stats';
        container.innerHTML = `
            <div class="actor-stats-header">
                <h5>演员同步进度</h5>
                <div class="actor-stats-status" id="actorStatsStatus">准备中...</div>
            </div>
            <div class="actor-stats-grid">
                <div class="stat-card">
                    <div class="stat-icon">📄</div>
                    <div class="stat-content">
                        <div class="stat-label">当前页面</div>
                        <div class="stat-value" id="currentPageStat">-</div>
                    </div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon">👥</div>
                    <div class="stat-content">
                        <div class="stat-label">已处理</div>
                        <div class="stat-value" id="totalProcessedStat">0</div>
                    </div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon">✨</div>
                    <div class="stat-content">
                        <div class="stat-label">新增</div>
                        <div class="stat-value" id="newActorsStat">0</div>
                    </div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon">🔄</div>
                    <div class="stat-content">
                        <div class="stat-label">更新</div>
                        <div class="stat-value" id="updatedActorsStat">0</div>
                    </div>
                </div>
                <div class="stat-card">
                    <div class="stat-icon">⏭️</div>
                    <div class="stat-content">
                        <div class="stat-label">跳过</div>
                        <div class="stat-value" id="skippedActorsStat">0</div>
                    </div>
                </div>
                <div class="stat-card current-page-detail" id="currentPageDetail" style="display: none;">
                    <div class="stat-icon">📋</div>
                    <div class="stat-content">
                        <div class="stat-label">本页进度</div>
                        <div class="stat-value" id="currentPageProgressStat">-</div>
                    </div>
                </div>
            </div>
        `;

        // 插入到 .progress-section 的开头（在 h5 之后）
        const sectionTitle = progressSection.querySelector('h5');
        if (sectionTitle && sectionTitle.nextSibling) {
            progressSection.insertBefore(container, sectionTitle.nextSibling);
        } else {
            progressSection.insertBefore(container, progressSection.firstChild);
        }
        
        return container;
    }

    /**
     * 更新演员统计信息
     */
    private updateActorStats(stats: any, message: string): void {
        // 更新状态消息
        const statusElement = document.getElementById('actorStatsStatus');
        if (statusElement) {
            statusElement.textContent = message;
        }

        // 更新各项统计
        const currentPageElement = document.getElementById('currentPageStat');
        if (currentPageElement && stats.currentPage) {
            currentPageElement.textContent = `第 ${stats.currentPage} 页`;
        }

        const totalProcessedElement = document.getElementById('totalProcessedStat');
        if (totalProcessedElement) {
            totalProcessedElement.textContent = stats.totalProcessed?.toString() || '0';
        }

        const newActorsElement = document.getElementById('newActorsStat');
        if (newActorsElement) {
            newActorsElement.textContent = stats.newActors?.toString() || '0';
        }

        const updatedActorsElement = document.getElementById('updatedActorsStat');
        if (updatedActorsElement) {
            updatedActorsElement.textContent = stats.updatedActors?.toString() || '0';
        }

        const skippedActorsElement = document.getElementById('skippedActorsStat');
        if (skippedActorsElement) {
            skippedActorsElement.textContent = stats.skippedActors?.toString() || '0';
        }

        // 如果有当前页面的详细进度，显示它
        const currentPageDetail = document.getElementById('currentPageDetail');
        const currentPageProgressElement = document.getElementById('currentPageProgressStat');

        if (stats.currentPageProgress !== undefined && stats.currentPageTotal !== undefined) {
            if (currentPageDetail) currentPageDetail.style.display = 'block';
            if (currentPageProgressElement) {
                currentPageProgressElement.textContent = `${stats.currentPageProgress}/${stats.currentPageTotal}`;
            }
        } else {
            if (currentPageDetail) currentPageDetail.style.display = 'none';
        }
    }

    /**
     * 隐藏页面进度条
     */
    private hidePagesProgress(): void {
        const pagesProgress = document.getElementById('pagesProgress');
        if (pagesProgress) {
            pagesProgress.style.display = 'none';
        }
    }

    /**
     * 隐藏详情进度条
     */
    private hideDetailsProgress(): void {
        const detailsProgress = document.getElementById('detailsProgress');
        if (detailsProgress) {
            detailsProgress.style.display = 'none';
        }
    }

    /**
     * 更新阶段信息显示
     */
    private updatePhaseInfo(progress: SyncProgress): void {
        if (!progress.phaseInfo) return;

        const phaseInfo = progress.phaseInfo;

        // 更新阶段标题
        const syncTitle = document.querySelector('.sync-progress h3');
        if (syncTitle) {
            syncTitle.textContent = `同步进度 - ${phaseInfo.phaseName} (${phaseInfo.currentPhase}/${phaseInfo.totalPhases})`;
        }

        // 更新进度文本，添加阶段前缀
        const enhancedMessage = `[${phaseInfo.phaseName}] ${progress.message}`;

        // 创建一个新的progress对象，包含增强的消息
        const enhancedProgress = {
            ...progress,
            message: enhancedMessage
        };

        // 如果有阶段信息，使用增强的消息
        if (progress.stage === 'pages') {
            this.updatePagesProgressWithMessage(enhancedProgress);
        } else if (progress.stage === 'details') {
            this.updateDetailsProgressWithMessage(enhancedProgress);
        }

        return; // 阻止后续的普通更新
    }

    /**
     * 更新页面获取进度（带自定义消息）
     */
    private updatePagesProgressWithMessage(progress: SyncProgress): void {
        this.updatePagesProgressInternal(progress);
    }

    /**
     * 更新页面获取进度
     */
    private updatePagesProgress(progress: SyncProgress): void {
        // 如果有阶段信息，跳过普通更新（已在updatePhaseInfo中处理）
        if (progress.phaseInfo) return;

        this.updatePagesProgressInternal(progress);
    }

    /**
     * 内部页面进度更新方法
     */
    private updatePagesProgressInternal(progress: SyncProgress): void {
        const pagesProgress = document.getElementById('pagesProgress');
        const progressFill = document.getElementById('pagesProgressFill');
        const progressText = document.getElementById('pagesProgressText');
        const progressPercentage = document.getElementById('pagesProgressPercentage');

        // 显示页面进度容器
        if (pagesProgress) {
            pagesProgress.style.display = 'block';
        }

        if (progressFill) {
            progressFill.style.width = `${progress.percentage}%`;

            // 如果是容忍中断，改变进度条颜色
            if (progress.message && progress.message.includes('容忍度')) {
                progressFill.style.background = 'linear-gradient(90deg, #ffc107, #e0a800)';
            } else {
                progressFill.style.background = 'linear-gradient(90deg, #007bff, #0056b3)';
            }
        }

        if (progressText) {
            progressText.textContent = progress.message;

            // 如果是容忍中断，添加特殊样式
            if (progress.message && progress.message.includes('容忍度')) {
                progressText.style.color = '#856404';
                progressText.style.fontWeight = '600';
            } else {
                progressText.style.color = '#6c757d';
                progressText.style.fontWeight = 'normal';
            }
        }

        if (progressPercentage) {
            progressPercentage.textContent = `${Math.round(progress.percentage)}%`;
        }
    }

    /**
     * 更新详情获取进度（带自定义消息）
     */
    private updateDetailsProgressWithMessage(progress: SyncProgress): void {
        this.updateDetailsProgressInternal(progress);
    }

    /**
     * 更新详情获取进度
     */
    private updateDetailsProgress(progress: SyncProgress): void {
        // 如果有阶段信息，跳过普通更新（已在updatePhaseInfo中处理）
        if (progress.phaseInfo) return;

        this.updateDetailsProgressInternal(progress);
    }

    /**
     * 内部详情进度更新方法
     */
    private updateDetailsProgressInternal(progress: SyncProgress): void {
        const detailsProgress = document.getElementById('detailsProgress');
        const progressFill = document.getElementById('detailsProgressFill');
        const progressText = document.getElementById('detailsProgressText');
        const progressPercentage = document.getElementById('detailsProgressPercentage');

        // 显示详情进度容器
        if (detailsProgress) {
            detailsProgress.style.display = 'block';
        }

        if (progressFill) {
            progressFill.style.width = `${progress.percentage}%`;
        }

        if (progressText) {
            progressText.textContent = progress.message;
        }

        if (progressPercentage) {
            progressPercentage.textContent = `${Math.round(progress.percentage)}%`;
        }
        
        // 显示已获取影片列表容器
        const fetchedVideosContainer = document.getElementById('fetchedVideosContainer');
        if (fetchedVideosContainer && progress.current && progress.current > 0) {
            fetchedVideosContainer.style.display = 'block';
        }
    }
    
    /**
     * 添加已获取的影片到列表
     */
    public addFetchedVideo(videoNumber: number, videoTitle: string, isSuccess: boolean = true): void {
        const fetchedVideosList = document.getElementById('fetchedVideosList');
        if (!fetchedVideosList) return;
        
        // 创建影片项
        const videoItem = document.createElement('div');
        videoItem.className = `fetched-video-item ${isSuccess ? 'success' : 'error'}`;
        videoItem.innerHTML = `
            <span class="video-number">${videoNumber}.</span>
            <span class="video-title">${this.escapeHtml(videoTitle)}</span>
        `;
        
        // 插入到列表顶部（降序）
        fetchedVideosList.insertBefore(videoItem, fetchedVideosList.firstChild);
        
        // 限制列表长度，最多显示100条
        while (fetchedVideosList.children.length > 100) {
            fetchedVideosList.removeChild(fetchedVideosList.lastChild!);
        }
        
        // 自动滚动到顶部显示最新的
        fetchedVideosList.scrollTop = 0;
    }
    
    /**
     * 清空已获取影片列表
     */
    public clearFetchedVideos(): void {
        const fetchedVideosList = document.getElementById('fetchedVideosList');
        if (fetchedVideosList) {
            fetchedVideosList.innerHTML = '';
        }
        
        const fetchedVideosContainer = document.getElementById('fetchedVideosContainer');
        if (fetchedVideosContainer) {
            fetchedVideosContainer.style.display = 'none';
        }
    }
    
    /**
     * HTML转义
     */
    private escapeHtml(text: string): string {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * 显示同步结果
     *
     * 这一条只认页面里真存在的那块结果条。文案节点在条子里头：模板带着它就直接用，
     * 模板被改版删掉了就地补一个，两种情况都要把话说出来——
     * 以前是「条子和文案节点都得在」，缺一就整块一声不吭（同族翻车见
     * `tests/regression/syncResultBannerTargets.test.ts` 的文件头）。
     */
    public showSyncResult(result: SyncResult): void {
        const resultElement = document.getElementById(SYNC_RESULT_BANNER_ID);
        if (!resultElement) {
            // 条子整块没了才是真挂：控制台留一行指回缺失标识与模板文件，界面上不额外报错
            console.warn(`[dataSync] 缺少同步结果条节点 "${SYNC_RESULT_BANNER_ID}"，这次同步的结果无处显示（模板：${SYNC_RESULT_TEMPLATE_PATH}）`);
            return;
        }

        resultElement.className = `sync-result ${result.success ? 'success' : 'error'}`;
        resultElement.style.display = 'flex';

        // 构建详细的结果消息
        let message = result.message;
        if (result.details) {
            message += `\n${result.details}`;
        }

        // 如果有统计信息，添加到消息中
        if (result.syncedCount !== undefined) {
            const stats: string[] = [];
            if (result.syncedCount > 0) {
                stats.push(`同步: ${result.syncedCount}`);
            }
            if (result.skippedCount !== undefined && result.skippedCount > 0) {
                stats.push(`跳过: ${result.skippedCount}`);
            }
            if (result.errorCount !== undefined && result.errorCount > 0) {
                stats.push(`错误: ${result.errorCount}`);
            }
            if (stats.length > 0) {
                message += `\n(${stats.join(', ')})`;
            }
        }

        const resultText = this.ensureSyncResultText(resultElement);
        resultText.textContent = message;
        resultText.style.whiteSpace = 'pre-line'; // 支持换行显示

        // 更新图标
        const icon = resultElement.querySelector('i');
        if (icon) {
            icon.className = result.success ? 'fas fa-check-circle' : 'fas fa-exclamation-circle';
        }

        // 不自动隐藏，让用户手动关闭或开始下一次同步时隐藏
        // 添加关闭按钮（如果还没有）
        let closeBtn = resultElement.querySelector('.result-close-btn') as HTMLButtonElement | null;
        if (!closeBtn) {
            closeBtn = document.createElement('button');
            closeBtn.className = 'result-close-btn';
            closeBtn.innerHTML = '<i class="fas fa-times"></i>';
            closeBtn.title = '关闭';
            closeBtn.style.cssText = 'margin-left: auto; background: none; border: none; color: inherit; cursor: pointer; padding: 4px 8px; opacity: 0.7; transition: opacity 0.2s;';
            const closeTarget: HTMLButtonElement = closeBtn;
            closeTarget.addEventListener('mouseenter', () => closeTarget.style.opacity = '1');
            closeTarget.addEventListener('mouseleave', () => closeTarget.style.opacity = '0.7');
            closeTarget.addEventListener('click', () => {
                resultElement.style.display = 'none';
            });
            resultElement.appendChild(closeTarget);
        }
    }

    /**
     * 取结果条里写文案的那个节点；模板被改版删掉时就地补一个。
     *
     * 补出来的节点放在关闭按钮之前，顺序与模板里写好的那份一致。
     */
    private ensureSyncResultText(resultElement: HTMLElement): HTMLElement {
        const existing = document.getElementById(SYNC_RESULT_TEXT_ID);
        if (existing) {
            return existing;
        }
        console.warn(`[dataSync] 同步结果条里缺少文案节点 "${SYNC_RESULT_TEXT_ID}"，已就地补一个（模板：${SYNC_RESULT_TEMPLATE_PATH}）`);
        const created = document.createElement('span');
        created.id = SYNC_RESULT_TEXT_ID;
        resultElement.insertBefore(created, resultElement.querySelector('.result-close-btn'));
        return created;
    }

    /**
     * 设置按钮加载状态
     */
    public setButtonLoadingState(type: SyncType, loading: boolean): void {
        // 根据同步类型和模式选择正确的按钮
        let button: HTMLButtonElement | null = null;

        if (this.currentSyncMode) {
            // 如果有保存的同步模式，使用精确选择器
            button = document.querySelector(`[data-sync-type="${type}"][data-sync-mode="${this.currentSyncMode}"]`) as HTMLButtonElement;
        }

        // 如果没找到或没有模式信息，回退到通用选择器
        if (!button) {
            button = document.querySelector(`[data-sync-type="${type}"]`) as HTMLButtonElement;
        }

        if (button) {
            if (loading) {
                button.classList.add('loading');
                button.disabled = true;
                this.currentSyncType = type;
            } else {
                button.classList.remove('loading');
                button.disabled = false;
                this.currentSyncType = null;
                this.currentSyncMode = null; // 清除模式信息
            }
        }
    }

    /**
     * 设置当前同步模式
     */
    public setSyncMode(mode: SyncMode): void {
        this.currentSyncMode = mode;
    }

    /**
     * 获取当前同步类型
     */
    public getCurrentSyncType(): SyncType | null {
        return this.currentSyncType;
    }

    /**
     * 重置UI状态
     */
    public reset(): void {
        this.showSyncProgress(false);
        this.currentSyncType = null;

        // 重置两个进度条
        this.resetProgressBars();

        // 隐藏结果显示
        const resultElement = document.getElementById(SYNC_RESULT_BANNER_ID);
        if (resultElement) {
            resultElement.style.display = 'none';
        }
    }

    /**
     * 重置进度条状态
     */
    private resetProgressBars(): void {
        // 重置页面进度
        const pagesProgress = document.getElementById('pagesProgress');
        const pagesProgressFill = document.getElementById('pagesProgressFill');
        const pagesProgressText = document.getElementById('pagesProgressText');
        const pagesProgressPercentage = document.getElementById('pagesProgressPercentage');

        if (pagesProgress) pagesProgress.style.display = 'none';
        if (pagesProgressFill) pagesProgressFill.style.width = '0%';
        if (pagesProgressText) pagesProgressText.textContent = '准备获取...';
        if (pagesProgressPercentage) pagesProgressPercentage.textContent = '0%';

        // 重置详情进度
        const detailsProgress = document.getElementById('detailsProgress');
        const detailsProgressFill = document.getElementById('detailsProgressFill');
        const detailsProgressText = document.getElementById('detailsProgressText');
        const detailsProgressPercentage = document.getElementById('detailsProgressPercentage');

        if (detailsProgress) detailsProgress.style.display = 'none';
        if (detailsProgressFill) detailsProgressFill.style.width = '0%';
        if (detailsProgressText) detailsProgressText.textContent = '等待开始...';
        if (detailsProgressPercentage) detailsProgressPercentage.textContent = '0%';

        // 重置演员同步统计
        const actorSyncStats = document.getElementById('actorSyncStats');
        if (actorSyncStats) {
            actorSyncStats.style.display = 'none';
        }
    }

    /**
     * 显示错误消息
     */
    public showError(message: string): void {
        // 失败也要发一条：这一页会显示同步的留痕，跑完一次失败的同步同样要当场重看，
        // 由数据同步页自己订阅这个消息（见 dashboard/tabs/sync.ts）。
        emit('data-sync-error', { error: message });
        this.showSyncResult({
            success: false,
            message: message
        });
    }

    /**
     * 显示成功消息
     */
    public showSuccess(message: string, details?: string, result?: SyncResult): void {
        // 这些拉取流程读的都是 JavDB 的页面，跑完一次就是 JavDB 这一站同步过一次；
        // 时刻记在同步结束这一刻，不记在界面渲染时（口径见 platform/storage/siteLastSync.ts）。
        void recordSiteSyncCompleted(JAVDB_ACTOR_SOURCE);
        // 时刻记完就把消息发出去：数据同步页听到后当场重新取数重画，
        // "上次同步"与计数不用再刷新页面才变新。
        emit('data-sync-completed', { result });
        this.showSyncResult({
            success: true,
            message: message,
            details: details,
            syncedCount: result?.syncedCount,
            skippedCount: result?.skippedCount,
            errorCount: result?.errorCount
        });
    }
}
