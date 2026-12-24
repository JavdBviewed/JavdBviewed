/**
 * 数据同步模块主入口文件
 */

import { logAsync } from '../logger';
import { recordSyncRun, type SyncRunOutcome } from '../../platform/storage/syncHistory';
import {
    beginSyncProgressSession,
    clearSyncProgress,
    describeSyncFlow,
    getAllFlowProgress,
    getSavedSyncProgress,
    markSyncSessionStopped,
    reconcileInterruptedSync,
    touchSyncHeartbeat,
    HEARTBEAT_INTERVAL_MS,
} from './progressManager';
import type { SavedSyncProgress, SyncType as FlowSyncType } from '../config/syncConfig';
import { log } from '../../utils/logController';
import { showMessage } from '../ui/toast';
import { SyncUI } from './ui';
import { SyncManagerFactory } from './syncers';
import type { SyncType } from './types';
import type { SyncMode } from '../config/syncConfig';
import { SyncCancelledError } from './types';
import { userService } from '../services/userService';
import { emit, on } from '../services/eventBus';
import { requireAuthIfRestricted } from '../../features/privacy';

// 全局初始化标志
let isDataSyncInitialized = false;
let areEventsInitialized = false;

// 正在跑的这一趟的心跳定时器与「补记中断」巡检定时器
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let interruptionWatcherTimer: ReturnType<typeof setInterval> | null = null;
// 正在跑的这一趟断点归谁，供取消/退出时收尾
let activeProgressFlow: { flowType: FlowSyncType; userEmail: string } | null = null;
const INTERRUPTION_WATCH_INTERVAL_MS = 15_000;

/** 哪些流程会把断点落盘、需要心跳与中断补记 */
function isProgressTrackedType(type: SyncType): type is 'want' | 'viewed' | 'all' {
    return type === 'want' || type === 'viewed' || type === 'all';
}

/** 开始给这一趟写心跳；页面关掉后心跳停下，下次打开就能识别出没收尾的一趟 */
function startHeartbeat(flowType: SyncType, userEmail: string): void {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
        void touchSyncHeartbeat(flowType, userEmail);
    }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat(): void {
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
}

/** 定时巡检：别的页面/上一次打开时被关掉的那一趟，心跳停了就补记一条中断 */
function startInterruptionWatcher(): void {
    if (interruptionWatcherTimer) return;
    interruptionWatcherTimer = setInterval(() => {
        void reconcileInterruptedSync().then((count) => {
            if (count > 0) emit('data-sync-completed', { result: { siteId: 'javdb' } });
        });
    }, INTERRUPTION_WATCH_INTERVAL_MS);
}

// 导出公共接口
export { SyncStatus } from './types';
export type { SyncType, SyncProgress, SyncResult } from './types';
export { SyncManagerFactory } from './syncers';
export { getApiClient } from './api';

/**
 * 初始化数据同步功能
 */
export async function initDataSyncSection(): Promise<void> {
    if (isDataSyncInitialized) {
        // logAsync('DEBUG', '数据同步功能已初始化，跳过重复初始化');
        return;
    }

    try {
        // logAsync('INFO', '初始化数据同步功能');

        // 初始化UI
        const ui = SyncUI.getInstance();
        await ui.init();

        // 绑定同步事件
        bindSyncEvents();

        // 绑定事件总线监听器
        bindEventBusListeners();

        // 先补记上一次没来得及收尾的中断，再定时巡检
        await reconcileInterruptedSync();
        startInterruptionWatcher();

        isDataSyncInitialized = true;
        // logAsync('INFO', '数据同步功能初始化完成');
    } catch (error: any) {
        logAsync('ERROR', '数据同步功能初始化失败', { error: error.message });
    }
}

/**
 * 绑定同步事件
 */
function bindSyncEvents(): void {
    if (areEventsInitialized) {
        return; // 防止重复绑定事件
    }

    // 监听同步请求事件
    document.addEventListener('sync-requested', handleSyncRequest as EventListener);

    // 监听取消同步事件
    document.addEventListener('sync-cancel-requested', handleCancelSyncRequest as EventListener);

    // 监听页面卸载事件，清理资源
    window.addEventListener('beforeunload', cleanup);

    areEventsInitialized = true;
}

/**
 * 绑定事件总线监听器
 */
function bindEventBusListeners(): void {
    // 这里不再订阅"刷新数据同步区域"与登录状态变化：12-01 这一页改成按站点画卡之后，
    // 每站能不能取数由这一站自己的登录态决定，不再按账号登录与否整块隐藏；
    // 登录状态变化后的重新取数与重画由数据同步标签页自己做（见 dashboard/tabs/sync.ts）。

    // 监听用户退出登录
    on('user-logout', () => {
        // logAsync('DEBUG', '用户退出登录，重置同步状态');
        resetSyncState();
    });
}

// handleActorGenderSyncRequest 函数已移除，性别信息现在直接从分类页面获取

/**
 * 一次同步跑完就落一条记录，且只落一条。
 *
 * 三个结束点（完成回调、错误回调、外层 catch）都可能调到同一个函数，
 * 用这里的 written 标志保证一次运行只记一条，不叠账。
 */
function makeRunRecorder(input: {
    type: SyncType;
    label: string;
    siteId?: string | null;
    startedAt: number;
    /** 这一趟若把断点落盘，收尾时把断点标成已停下并写明中断已记过 */
    progressFlow?: { flowType: SyncType; userEmail: string } | null;
}) {
    let written = false;
    let latestPercent: number | null = null;
    let latestPage: number | null = null;
    let latestTotalPages: number | null = null;
    let latestStageName: string | null = null;
    return {
        progress: (value: {
            percentage?: number;
            current?: number;
            total?: number;
            stage?: string;
            phaseInfo?: { phaseName?: string };
        }) => {
            if (typeof value?.percentage === 'number' && Number.isFinite(value.percentage)) {
                latestPercent = value.percentage;
            }
            if (value?.phaseInfo?.phaseName) {
                latestStageName = value.phaseInfo.phaseName;
            }
            if (value?.stage === 'pages' && typeof value?.current === 'number' && value.current > 0) {
                latestPage = value.current;
                if (typeof value?.total === 'number' && value.total > 0) {
                    latestTotalPages = value.total;
                }
            }
        },
        finish: (outcome: SyncRunOutcome, message: string, counts: { syncedCount?: number; skippedCount?: number; errorCount?: number } = {}) => {
            if (written) return;
            written = true;
            if (input.progressFlow && outcome !== 'ok') {
                void markSyncSessionStopped(input.progressFlow.flowType, input.progressFlow.userEmail);
            }
            void recordSyncRun({
                kind: 'records',
                siteId: input.siteId ?? null,
                label: input.label,
                startedAt: input.startedAt,
                outcome,
                message,
                syncedCount: counts.syncedCount ?? 0,
                skippedCount: counts.skippedCount ?? 0,
                errorCount: counts.errorCount ?? 0,
                progressPercent: outcome === 'ok' ? 100 : latestPercent,
                lastPage: latestPage,
                totalPages: latestTotalPages,
                stageName: latestStageName ?? SyncManagerFactory.getSyncTypeDisplayName(input.type),
            });
        },
    };
}

/**
 * 处理同步请求
 */
async function handleSyncRequest(event: Event): Promise<void> {
    const customEvent = event as CustomEvent;
    const { type, mode } = customEvent.detail as { type: SyncType; mode?: SyncMode };

    if (!type) {
        showMessage('同步类型无效', 'error');
        return;
    }

    const ui = SyncUI.getInstance();
    // 受限拦截：actors → 'actor-sync'；其他 → 'data-sync'
    const feature: any = (type === 'actors') ? 'actor-sync' : 'data-sync';
    await requireAuthIfRestricted(feature, async () => {
        // 上层 catch 也要能落账（抛出来的取消/失败），所以记录器在 try 之外声明
        let activeRun: ReturnType<typeof makeRunRecorder> | null = null;
        try {
            // 检查是否已在同步中
            if (SyncManagerFactory.isSyncing(type)) {
                showMessage(`${SyncManagerFactory.getSyncTypeDisplayName(type)}同步正在进行中，请稍候...`, 'warn');
                return;
            }

            // 这一趟归属的流程（want / viewed / all 会把断点落盘）
            const progressTracked = isProgressTrackedType(type);
            const userProfileForProgress = progressTracked ? await userService.getUserProfile() : null;
            const userEmailForProgress = userProfileForProgress?.email ?? null;

            // 先把上一次没来得及收尾、心跳已经停了的那一趟补记进同步记录（重复调用不会叠条）
            await reconcileInterruptedSync();

            // 检查是否有未完成的同步（want、viewed、all 类型）
            if (progressTracked && userEmailForProgress && mode !== 'force') {
                logAsync('INFO', '检查是否有未完成的同步', {
                    type,
                    userEmail: userEmailForProgress,
                    mode
                });

                const savedProgress = type === 'all'
                    ? await getAllFlowProgress(userEmailForProgress)
                    : await getSavedSyncProgress(type, userEmailForProgress);

                if (savedProgress) {
                    logAsync('INFO', '发现未完成的同步', {
                        flowType: savedProgress.flowType ?? savedProgress.type,
                        stage: savedProgress.stage,
                        page: savedProgress.currentPage,
                        totalPages: savedProgress.totalPages,
                    });

                    const shouldResume = await showResumeConfirmDialog(type, savedProgress);
                    logAsync('INFO', '用户选择', { shouldResume });

                    if (shouldResume === null) {
                        // 用户取消
                        logAsync('INFO', '用户取消了恢复对话框');
                        return;
                    }

                    if (shouldResume) {
                        // 继续上次同步
                        logAsync('INFO', '用户选择继续上次同步', {
                            type,
                            stage: savedProgress.stage,
                            page: savedProgress.currentPage,
                        });
                        await executeSyncWithResume(type, mode, savedProgress, ui, userEmailForProgress);
                        return;
                    }

                    // 重新开始：只清这一条流程自己的断点，另一类型的断点保留
                    await clearSyncProgress(type, userEmailForProgress);
                    logAsync('INFO', '用户选择重新开始同步，已清除本流程断点', { type });
                } else {
                    logAsync('INFO', '没有发现未完成的同步', { type, userEmail: userEmailForProgress });
                }
            }

            // 跑起来的界面反馈只有这一处：进度条。
            // 这里原先还去按同步类型禁用一枚按钮，可这一页 12-01 起改成按站点画卡之后，
            // 界面上根本没有那种按钮，那次禁用从来没落到任何东西上（12-08 定案：连调用点一起清掉）。
            // 重复点由上面的"正在进行中"拦截挡住，跑完的账落在结果条与同步记录，不靠按钮变灰。
            ui.showSyncProgress(true);

            // 特殊处理演员强制更新
            const modeStr = String(mode || '');
            if (type === 'actors' && modeStr === 'force') {
                // 演员强制更新，使用专门的强制更新方法
                const actorManager = SyncManagerFactory.getSyncManager('actors') as any;
                const forceRun = makeRunRecorder({
                    type,
                    label: SyncManagerFactory.getSyncTypeDisplayName(type),
                    startedAt: Date.now(),
                });
                activeRun = forceRun;
                await actorManager.forceUpdate({
                    // 进度回调
                    onProgress: (progress: any) => {
                        ui.updateProgress(progress);
                        forceRun.progress(progress || {});
                    },
                    // 完成回调
                    onComplete: (result: any) => {
                        ui.showSyncProgress(false);
                        forceRun.finish(result.success ? 'ok' : 'failed', result.message, result);
                        if (result.success) {
                            ui.showSuccess(result.message, result.details, result);
                            showMessage(result.message, 'success');
                        } else {
                            ui.showError(result.message);
                            showMessage(result.message, 'error');
                        }
                    },
                    // 错误回调
                    onError: (error: Error) => {
                        ui.showSyncProgress(false);
                        forceRun.finish('failed', error.message);
                        ui.showError(error.message);
                        showMessage(error.message, 'error');
                    }
                });
                return;
            }

            // 执行标准同步
            let runStartedAt = Date.now();
            const progressFlow = progressTracked && userEmailForProgress
                ? { flowType: type as FlowSyncType, userEmail: userEmailForProgress }
                : null;
            if (progressTracked && userEmailForProgress) {
                // 先立下「正在跑」的标记与这一趟的编号，再开始心跳
                const session = await beginSyncProgressSession({
                    flowType: type,
                    userEmail: userEmailForProgress,
                    stage: type === 'all' ? 'viewed' : undefined,
                    mode: mode || 'full',
                });
                runStartedAt = session.runStartedAt ?? runStartedAt;
                activeProgressFlow = { flowType: type, userEmail: userEmailForProgress };
                startHeartbeat(type, userEmailForProgress);
            }
            const run = makeRunRecorder({
                type,
                label: `JavDB · ${SyncManagerFactory.getSyncTypeDisplayName(type)}`,
                siteId: type === 'viewed' || type === 'want' || type === 'all' ? 'javdb' : null,
                startedAt: runStartedAt,
                progressFlow,
            });
            activeRun = run;
            await SyncManagerFactory.executeSync(type, {
                mode,
                flowType: type,
                runStartedAt,
                // 进度回调
                onProgress: (progress) => {
                    ui.updateProgress(progress);
                    run.progress(progress || {});
                },
                // 完成回调
                onComplete: (result) => {
                    stopHeartbeat();
                    activeProgressFlow = null;
                    ui.showSyncProgress(false);
                    run.finish(result.success ? 'ok' : 'failed', result.message, result);
                    if (result.success) {
                        ui.showSuccess(result.message, result.details, result);
                        showMessage(result.message, 'success');
                    } else {
                        ui.showError(result.message);
                        showMessage(result.message, 'error');
                    }
                },
                // 错误回调
                onError: (error) => {
                    stopHeartbeat();
                    activeProgressFlow = null;
                    ui.showSyncProgress(false);
                    run.finish('failed', error.message);
                    ui.showError(error.message);
                    showMessage(error.message, 'error');
                }
            });

        } catch (error: any) {
            stopHeartbeat();
            if (error instanceof SyncCancelledError) {
                // 用户取消同步，显示信息而不是错误
                logAsync('INFO', '同步被用户取消', { type, reason: error.message });
                activeRun?.finish('cancelled', '同步已取消');
                ui.showSyncProgress(false);
                showMessage('同步已取消', 'info');
            } else {
                // 真正的错误
                logAsync('ERROR', '同步请求处理失败', { type, error: error.message });
                activeRun?.finish('failed', error.message);
                ui.showSyncProgress(false);
                ui.showError(error.message);
                showMessage(error.message, 'error');
            }
        }
    }, { title: '需要密码验证', message: '执行数据同步前需要完成密码验证。' });
}

/**
 * 处理取消同步请求
 */
async function handleCancelSyncRequest(): Promise<void> {
    try {
        logAsync('INFO', '收到取消同步请求');
        const success = await cancelCurrentSync();

        if (success) {
            showMessage('同步已取消', 'info');
        } else {
            showMessage('取消同步失败', 'error');
        }
    } catch (error: any) {
        logAsync('ERROR', '处理取消同步请求失败', { error: error.message });
        showMessage('取消同步失败', 'error');
    }
}

/**
 * 取消当前同步操作
 */
export async function cancelCurrentSync(): Promise<boolean> {
    try {
        // 取消所有正在进行的同步
        SyncManagerFactory.cancelAllSync();
        stopHeartbeat();
        if (activeProgressFlow) {
            void markSyncSessionStopped(activeProgressFlow.flowType, activeProgressFlow.userEmail);
            activeProgressFlow = null;
        }

        // 重置UI状态
        const ui = SyncUI.getInstance();
        ui.reset();

        return true;
    } catch (error: any) {
        logAsync('ERROR', '取消同步失败', { error: error.message });
        return false;
    }
}

/**
 * 获取同步状态
 */
export function getSyncStatus() {
    return {
        isAnySyncing: SyncManagerFactory.isAnySyncing(),
        syncingTypes: {
            viewed: SyncManagerFactory.isSyncing('viewed'),
            want: SyncManagerFactory.isSyncing('want'),
            actors: SyncManagerFactory.isSyncing('actors'),
            all: SyncManagerFactory.isSyncing('all')
        }
    };
}

/**
 * 重置同步状态
 */
export function resetSyncState(options: { keepProgressForResume?: boolean } = {}): void {
    try {
        const ui = SyncUI.getInstance();

        // 取消所有同步
        SyncManagerFactory.cancelAllSync();
        stopHeartbeat();
        if (activeProgressFlow) {
            // 页面关闭/刷新时来不及写中断记录：保留运行标记，让下次打开按停掉的心跳补记一条，
            // 不能在这里写「已记过中断」，否则下次打开会把这一趟的中断吞掉。
            if (!options.keepProgressForResume) {
                void markSyncSessionStopped(activeProgressFlow.flowType, activeProgressFlow.userEmail);
            }
            activeProgressFlow = null;
        }

        // 重置UI
        ui.reset();

        log.verbose('同步状态已重置');
    } catch (error: any) {
        logAsync('ERROR', '重置同步状态失败', { error: error.message });
    }
}

/**
 * 获取同步统计信息
 */
export async function getSyncStatistics() {
    try {
        // 这里可以添加统计信息的获取逻辑
        // 暂时返回基本状态
        return getSyncStatus();
    } catch (error: any) {
        logAsync('ERROR', '获取同步统计失败', { error: error.message });
        return null;
    }
}

/**
 * 检查同步功能可用性
 */
export async function checkSyncAvailability(): Promise<{
    available: boolean;
    reason?: string;
}> {
    try {
        // 检查用户登录状态
        const userProfile = await userService.getUserProfile();

        if (!userProfile || !userProfile.isLoggedIn) {
            return {
                available: false,
                reason: '用户未登录'
            };
        }

        // 检查网络连接
        if (!navigator.onLine) {
            return {
                available: false,
                reason: '网络连接不可用'
            };
        }

        return {
            available: true
        };
    } catch (error: any) {
        return {
            available: false,
            reason: error.message
        };
    }
}

/**
 * 清理资源
 */
function cleanup(): void {
    try {
        // 移除事件监听器
        document.removeEventListener('sync-requested', handleSyncRequest as EventListener);
        // handleActorGenderSyncRequest 函数已移除，性别信息现在直接从分类页面获取
        window.removeEventListener('beforeunload', cleanup);

        // 重置状态：页面卸载时断点留给下次打开补记中断
        resetSyncState({ keepProgressForResume: true });

        logAsync('INFO', '数据同步模块资源已清理');
    } catch (error: any) {
        logAsync('ERROR', '清理数据同步模块资源失败', { error: error.message });
    }
}

/**
 * 模块信息
 */
export const MODULE_INFO = {
    name: 'DataSync',
    version: '1.0.0',
    description: 'JavDB数据同步模块',
    author: 'JavDB Extension Team'
};

// 默认导出主要功能
export default {
    init: initDataSyncSection,
    cancel: cancelCurrentSync,
    getStatus: getSyncStatus,
    reset: resetSyncState,
    getStats: getSyncStatistics,
    checkAvailability: checkSyncAvailability
};

/**
 * 显示恢复同步确认对话框
 */
async function showResumeConfirmDialog(type: SyncType, progress: SavedSyncProgress): Promise<boolean | null> {
    const { stageLabel } = describeSyncFlow(progress);
    const flowLabel = describeSyncFlow(progress).flowLabel || SyncManagerFactory.getSyncTypeDisplayName(type);
    const flowText = stageLabel ? `${flowLabel} · ${stageLabel}阶段` : flowLabel;
    const reasonRow = progress.reason
        ? `<div class="resume-progress-row"><span class="resume-label">上次中断</span><span class="resume-value">${escapeText(progress.reason)}</span></div>`
        : '';
    const pageIndexRow = progress.currentVideoIndex > 0
        ? `<div class="resume-progress-row"><span class="resume-label">页内进度</span><span class="resume-value">第 ${progress.currentVideoIndex} 条之后</span></div>`
        : '';
    return new Promise((resolve) => {
        const currentPage = Number(progress.currentPage) || 0;
        const totalPages = Number(progress.totalPages) || 0;
        const syncedCount = Number(progress.syncedCount) || 0;
        const newRecords = Number(progress.newRecords) || 0;
        const updatedRecords = Number(progress.updatedRecords) || 0;
        const progressPercent = totalPages > 0
            ? Math.max(0, Math.min(100, Math.round((currentPage / totalPages) * 100)))
            : 0;
        const modal = document.createElement('div');
        modal.className = 'cloudflare-verification-modal';
        modal.innerHTML = `
            <div class="verification-overlay"></div>
            <div class="verification-content resume-sync-content">
                <div class="verification-header">
                    <h3><i class="fas fa-history"></i> 发现未完成的同步</h3>
                </div>
                <div class="verification-body">
                    <div class="verification-info">
                        <p class="verification-sub-text verification-resume-lead">检测到上次同步未完成，可从上次中断的位置继续。</p>
                        <div class="resume-progress-card">
                            <div class="resume-progress-row"><span class="resume-label">站点 / 阶段</span><span class="resume-value">JavDB · ${escapeText(flowText)}</span></div>
                            <div class="resume-progress-row">
                                <span class="resume-label">进度</span>
                                <span class="resume-progress-wrap">
                                    <span class="resume-value">第 ${currentPage} / ${totalPages} 页</span>
                                    <span class="resume-progress-track"><span class="resume-progress-fill" style="width: ${progressPercent}%"></span></span>
                                </span>
                            </div>
                            <div class="resume-progress-row"><span class="resume-label">已同步</span><span class="resume-value">${syncedCount} 个视频</span></div>
                            <div class="resume-progress-row"><span class="resume-label">新增 / 更新</span><span class="resume-value">${newRecords} 个 / ${updatedRecords} 个</span></div>
                            <div class="resume-progress-row"><span class="resume-label">同步时间</span><span class="resume-value">${formatTimestamp(progress.timestamp)}</span></div>
                            ${pageIndexRow}
                            ${reasonRow}
                        </div>
                        <p class="verification-sub-text verification-resume-note">
                            继续同步将从上次中断位置继续，已同步的 ${syncedCount} 个视频不会重复处理。
                        </p>
                    </div>
                </div>
                <div class="verification-footer">
                    <button class="verification-cancel-btn">重新开始</button>
                    <button class="verification-complete-btn">继续同步</button>
                </div>
            </div>
        `;

        const cancelBtn = modal.querySelector('.verification-cancel-btn') as HTMLButtonElement;
        const continueBtn = modal.querySelector('.verification-complete-btn') as HTMLButtonElement;

        const cleanup = () => {
            modal.remove();
        };

        cancelBtn.addEventListener('click', () => {
            cleanup();
            resolve(false); // 重新开始
        });

        continueBtn.addEventListener('click', () => {
            cleanup();
            resolve(true); // 继续同步
        });

        // ESC键取消
        const handleKeydown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                cleanup();
                document.removeEventListener('keydown', handleKeydown);
                resolve(null); // 取消
            }
        };
        document.addEventListener('keydown', handleKeydown);

        document.body.appendChild(modal);
    });
}

/** 对话框里只接收文字：把用户数据里的尖括号转义掉 */
function escapeText(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 格式化时间戳
 */
function formatTimestamp(timestamp: number): string {
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) {
        return '未知';
    }
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 执行带恢复的同步
 */
async function executeSyncWithResume(
    type: SyncType,
    mode: SyncMode | undefined,
    savedProgress: SavedSyncProgress,
    ui: SyncUI,
    userEmail: string
): Promise<void> {
    // 设置UI状态：接着上次跑的这一趟同样只靠进度条说话（理由见 handleSyncRequest）
    ui.showSyncProgress(true);

    const flowType: FlowSyncType = type;
    // 已观看+想看续传：断点停在哪一段就从哪一段接；其余类型按自身流程续
    const stage = type === 'all'
        ? (savedProgress.stage ?? (savedProgress.type === 'want' ? 'want' : 'viewed'))
        : undefined;
    const session = await beginSyncProgressSession({
        flowType,
        userEmail,
        stage,
        mode: mode || 'full',
    });
    const runStartedAt = session.runStartedAt ?? Date.now();
    activeProgressFlow = { flowType, userEmail };
    startHeartbeat(flowType, userEmail);

    // 执行同步，传入 resumeFromProgress 标志
    const run = makeRunRecorder({
        type,
        label: `JavDB · ${SyncManagerFactory.getSyncTypeDisplayName(type)}（接着上次）`,
        siteId: type === 'viewed' || type === 'want' || type === 'lists' || type === 'all' ? 'javdb' : null,
        startedAt: runStartedAt,
        progressFlow: { flowType, userEmail },
    });
    try {
        await SyncManagerFactory.executeSync(type, {
            mode,
            resumeFromProgress: true, // 标记为恢复模式
            flowType,
            runStartedAt,
            // 进度回调
            onProgress: (progress) => {
                ui.updateProgress(progress);
                run.progress(progress || {});
            },
            // 完成回调
            onComplete: (result) => {
                stopHeartbeat();
                activeProgressFlow = null;
                ui.showSyncProgress(false);
                run.finish(result.success ? 'ok' : 'failed', result.message, result);
                if (result.success) {
                    ui.showSuccess(result.message, result.details, result);
                    showMessage(result.message, 'success');
                } else {
                    ui.showError(result.message);
                    showMessage(result.message, 'error');
                }
            },
            // 错误回调
            onError: (error) => {
                stopHeartbeat();
                activeProgressFlow = null;
                ui.showSyncProgress(false);
                run.finish('failed', error.message);
                ui.showError(error.message);
                showMessage(error.message, 'error');
            }
        });
    } catch (error: any) {
        stopHeartbeat();
        activeProgressFlow = null;
        run.finish(error instanceof SyncCancelledError ? 'cancelled' : 'failed', error?.message || '同步中断');
        throw error;
    }
}
