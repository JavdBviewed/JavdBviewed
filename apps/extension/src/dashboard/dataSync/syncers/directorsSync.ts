import { logAsync } from '../../logger';
import { userService } from '../../services/userService';
import { log } from '../../../utils/logController';
import { getApiClient } from '../api';
import { getSyncConfig } from '../../config/syncConfig';
import type { SyncProgress, SyncResult } from '../types';

export interface DirectorsSyncOptions {
    onProgress?: (progress: SyncProgress) => void;
    onComplete?: (result: SyncResult) => void;
    onError?: (error: Error) => void;
    abortSignal?: AbortSignal;
}

export class DirectorsSyncManager {
    private isRunning = false;
    private abortController: AbortController | null = null;

    public isSyncing(): boolean { return this.isRunning; }

    public async sync(options: DirectorsSyncOptions = {}): Promise<SyncResult> {
        if (this.isRunning) throw new Error('導演同步正在进行中，请等待完成');

        this.isRunning = true;
        this.abortController = new AbortController();
        const startTime = Date.now();
        let result: SyncResult = { success: false, message: '同步失败', syncedCount: 0, skippedCount: 0, errorCount: 0 };

        try {
            logAsync('INFO', '开始同步收藏導演');
            const userProfile = await userService.getUserProfile();
            if (!userProfile?.isLoggedIn) throw new Error('用户未登录，请先登录 JavDB 账号');

            options.onProgress?.({ percentage: 0, message: '准备同步收藏導演...', stage: 'preparing' });

            const apiClient = getApiClient();
            const syncResponse = await apiClient.syncData(
                'directors', [], userProfile,
                getSyncConfig({ mode: 'full' }),
                (p) => options.onProgress?.({ percentage: p.percentage ?? 0, message: p.message || '同步導演中...', current: p.current, total: p.total, stage: p.stage }),
                this.abortController.signal
            );

            // 導演这一趟可能自己报「没跑成」：读到 0 条又拿不出空态证据时，本机已有的收藏会被原样留着。
            // 成没成照它说的算——不许在这里一律记成功，更不许没成的时候还喊「同步完成」。
            const completed = syncResponse.success !== false;
            result = {
                success: completed,
                message: syncResponse.message || (completed
                    ? `導演同步完成：${syncResponse.syncedCount} 个`
                    : `導演同步没有完成，本机已有的收藏没有改动`),
                syncedCount: syncResponse.syncedCount,
                skippedCount: syncResponse.skippedCount,
                errorCount: syncResponse.errorCount,
            };
            options.onProgress?.({
                percentage: 100,
                message: completed ? `導演同步完成` : `導演同步没有完成`,
                stage: completed ? 'complete' : 'error',
            });
            logAsync(completed ? 'INFO' : 'WARN', completed ? `導演同步完成` : `導演同步没跑成`, result);
            options.onComplete?.(result);
        } catch (error: any) {
            const msg = error instanceof Error ? error.message : '未知错误';
            const isCancelled = msg.includes('取消') || msg.includes('abort');
            result = { success: false, message: isCancelled ? '導演同步已取消' : `導演同步失败：${msg}`, syncedCount: 0, skippedCount: 0, errorCount: isCancelled ? 0 : 1 };
            if (!isCancelled) logAsync('ERROR', '導演同步失败', { error: msg });
            options.onError?.(error instanceof Error ? error : new Error(msg));
        } finally {
            result.duration = Date.now() - startTime;
            this.isRunning = false;
            this.abortController = null;
        }
        return result;
    }

    public cancel(): void {
        if (this.abortController) {
            this.abortController.abort();
            log.verbose('導演同步取消请求已发送');
        }
    }
}

export const directorsSyncManager = new DirectorsSyncManager();
