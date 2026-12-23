/**
 * 同步已观看视频功能模块
 */

import { logAsync } from '../../logger';
import { userService } from '../../services/userService';
import { log } from '../../../utils/logController';
import { getApiClient } from '../api';
import { getSyncConfig } from '../../config/syncConfig';
import type { SyncProgress, SyncResult } from '../types';
import type { SyncMode, SyncType } from '../../config/syncConfig';
import { syncFailureText } from '../failureText';

export interface ViewedSyncOptions {
    mode?: SyncMode;
    resumeFromProgress?: boolean;
    flowType?: SyncType;
    runStartedAt?: number;
    onProgress?: (progress: SyncProgress) => void;
    onComplete?: (result: SyncResult) => void;
    onError?: (error: Error) => void;
    abortSignal?: AbortSignal;
}

export class ViewedSyncManager {
    private isRunning = false;
    private abortController: AbortController | null = null;

    /**
     * 检查是否正在同步
     */
    public isSyncing(): boolean {
        return this.isRunning;
    }

    /**
     * 开始同步已观看视频
     */
    public async sync(options: ViewedSyncOptions = {}): Promise<SyncResult> {
        if (this.isRunning) {
            throw new Error('已观看同步正在进行中，请等待完成');
        }

        this.isRunning = true;
        this.abortController = new AbortController();

        const startTime = Date.now();
        let result: SyncResult = {
            success: false,
            message: '同步失败',
            syncedCount: 0,
            skippedCount: 0,
            errorCount: 0
        };

        try {
            logAsync('INFO', '开始同步已观看视频', { mode: options.mode });

            // 检查用户登录状态
            const userProfile = await userService.getUserProfile();
            if (!userProfile || !userProfile.isLoggedIn) {
                throw new Error('用户未登录，请先登录 JavDB 账号');
            }

            // 更新进度：准备阶段
            options.onProgress?.({
                percentage: 0,
                message: '准备同步已观看列表...',
                stage: 'preparing'
            });

            // 调用API进行同步
            const apiClient = getApiClient();
            const syncResponse = await apiClient.syncData(
                'viewed',
                [], // 已观看同步不需要本地数据
                userProfile,
                getSyncConfig({
                    mode: options.mode || 'full',
                    resumeFromProgress: options.resumeFromProgress || false,
                    flowType: options.flowType,
                    runStartedAt: options.runStartedAt,
                }),
                (progress) => {
                    const { current, total, stage, percentage, message } = progress;

                    let displayMessage = message;
                    if (stage === 'pages') {
                        displayMessage = `获取已观看列表 (${current}/${total}页)...`;
                    } else if (stage === 'details') {
                        displayMessage = `同步已观看视频 (${current}/${total})...`;
                    }

                    options.onProgress?.({
                        percentage: percentage || Math.round((current / total) * 100),
                        message: displayMessage,
                        current,
                        total,
                        stage
                    });
                },
                this.abortController.signal
            );

            // 成没成照内核说的算，不在这里一律记成功（口径与 seriesSync.ts 那四个收藏管理器逐字对齐）。
            // 注意：`syncUserVideos` 今天把"用户取消确认框"走的是 throw SyncCancelledError（api.ts 384/430），
            // 不返回 success:false，所以这一处今天是「同形状的隐患」而不是在跑的谎：
            // 内核哪一天改用返回值报没跑成，这里就不会再把没跑成写成跑完。
            const completed = syncResponse.success !== false;
            result = {
                success: completed,
                message: completed
                    ? `已观看同步完成：同步 ${syncResponse.syncedCount} 个视频`
                    : (syncResponse.message || `已观看同步没有完成，本机已有的记录没有改动`),
                syncedCount: syncResponse.syncedCount,
                skippedCount: syncResponse.skippedCount,
                errorCount: syncResponse.errorCount,
                details: completed ? `新增: ${syncResponse.newRecords || 0}, 更新: ${syncResponse.updatedRecords || 0}` : ''
            };

            options.onProgress?.({
                percentage: 100,
                message: completed ? '已观看同步完成' : '已观看同步没有完成',
                current: syncResponse.syncedCount,
                total: syncResponse.syncedCount,
                stage: completed ? 'complete' : 'error'
            });

            logAsync(completed ? 'INFO' : 'WARN', completed ? '已观看同步完成' : '已观看同步没跑成', result);
            options.onComplete?.(result);

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : '未知错误';

            if (/cloudflare|人机验证/i.test(errorMessage)) {
                // 人机验证没完成：断点已经留在原地，下次接着跑；不要把这一趟说成普通失败或用户取消
                result = {
                    success: false,
                    message: `已观看同步已暂停：${errorMessage}。进度已保存，下次可继续`,
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 0
                };
                logAsync('WARN', '已观看同步因人机验证中断，进度已保存', { error: errorMessage });
            } else if (errorMessage.includes('取消') || errorMessage.includes('abort')) {
                result = {
                    success: false,
                    message: '已观看同步已取消',
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 0
                };
                logAsync('INFO', '已观看同步被用户取消');
            } else {
                result = {
                    success: false,
                    message: syncFailureText('已观看', errorMessage),
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 1
                };
                logAsync('ERROR', '已观看同步失败', { error: errorMessage });
            }

            // 把已经整理好的那句（含「进度已保存，下次可继续」）交给上层记录与提示
            options.onError?.(new Error(result.message));

        } finally {
            const duration = Date.now() - startTime;
            result.duration = duration;
            this.isRunning = false;
            this.abortController = null;
        }

        return result;
    }

    /**
     * 取消同步
     */
    public cancel(): void {
        if (this.abortController) {
            this.abortController.abort();
            log.verbose('已观看同步取消请求已发送');
        }
    }
}

// 单例实例
export const viewedSyncManager = new ViewedSyncManager();
