/**
 * @file index.ts
 * @description 115 网盘集成（磁力推送、文件管理）统一导出
 * @module features/drive115
 */
import { getDrive115V2Service } from '../v2';
import { searchFilesV2 } from '../v2/search';
import { getDrive115AppLogger } from './logger';
import { mapV2SearchItem } from './adapters';
import { getDrive115RuntimeState, isDrive115EnabledState } from './runtime';
import type {
  Drive115BatchOptionsUnified,
  Drive115BatchResultUnified,
  Drive115OfflineOptionsUnified,
  Drive115OfflineResultUnified,
  Drive115SearchResultUnified,
  NormalizedDrive115Settings,
  Drive115PushContext,
} from './types';

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 校验是否为支持的离线下载链接：磁力链接或 ed2k 文件链接。
 * 115 官方离线接口支持所有下载链接格式，这里只做前端基本格式防呆。
 * ed2k 最低要求 |file|文件名|大小|哈希| 四段（大小为数字，哈希为 32 位十六进制）。
 */
export function isSupportedOfflineUrl(url: string): boolean {
  const value = String(url || '').trim();
  if (!value) return false;
  if (/^magnet:\?xt=urn:btih:/i.test(value)) return true;
  return /^ed2k:\/\/\|file\|[^|]+\|\d+\|[a-fA-F0-9]{32}\|/i.test(value);
}

function isVideoLikeFile(name: string): boolean {
  return /\.(mp4|mkv|avi|mov|wmv|flv|ts|m4v|iso)$/i.test(name);
}

function normalizeCode(input: string): string {
  return String(input || '').trim().toUpperCase().replace(/[_\s]+/g, '-');
}

function matchesVideoCode(name: string, videoId: string): boolean {
  const code = normalizeCode(videoId);
  const target = normalizeCode(name);
  return !!code && target.includes(code);
}

function traceDrive115App(message: string, data?: any): void {
  try {
    if (data !== undefined) console.info(`[115Trace] ${message}`, data);
    else console.info(`[115Trace] ${message}`);
  } catch {}
}

export class Drive115AppService {
  async getRuntimeState(): Promise<NormalizedDrive115Settings> {
    return getDrive115RuntimeState();
  }

  async isEnabled(): Promise<boolean> {
    const state = await this.getRuntimeState();
    return isDrive115EnabledState(state);
  }

  async searchFiles(query: string): Promise<Drive115SearchResultUnified> {
    const enabled = await this.isEnabled();
    if (!enabled) {
      throw new Error('115功能未启用');
    }

    const ret = await searchFilesV2({
      search_value: query,
      limit: 50,
      offset: 0,
      type: 4,
      fc: 2,
    });

    if (!ret.success) {
      throw new Error(ret.message || '115搜索失败');
    }

    return Array.isArray(ret.data) ? ret.data.map(mapV2SearchItem) : [];
  }

  async verifyDownload(videoId: string): Promise<Drive115SearchResultUnified> {
    const state = await this.getRuntimeState();
    const maxAttempts = Math.max(1, state.verifyCount || 5);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await delay(1000);
        const results = await this.searchFiles(videoId);
        const matched = results.filter(file => {
          const name = file.name || '';
          return (isVideoLikeFile(name) || !name.includes('.')) && matchesVideoCode(name, videoId);
        });
        if (matched.length > 0) return matched;
      } catch {
      }
    }

    return [];
  }

  async addTaskUrls(params: { urls: string; wp_path_id?: string; context?: Drive115PushContext }): Promise<{ success: boolean; message?: string; data?: any[]; raw?: any }> {
    const state = await this.getRuntimeState();
    if (!isDrive115EnabledState(state)) {
      throw new Error('115功能未启用');
    }

    const logger = getDrive115AppLogger();
    // 离线链接（磁力或 ed2k），字段名沿用 magnetUrl 以兼容日志结构
    const offlineUrl = String(params.urls || '').trim();
    const context: Drive115PushContext = {
      ...params.context,
      wpPathId: params.context?.wpPathId ?? params.wp_path_id,
    };
    const traceBase = {
      traceId: context.traceId || context.correlationId || '',
      correlationId: context.correlationId || '',
      taskId: context.taskId || '',
      videoId: context.videoId || '',
      magnetName: context.magnetName || '',
      source: context.source || '',
      wpPathId: context.wpPathId,
    };

    traceDrive115App('app:addTaskUrls:start', {
      ...traceBase,
      hasUrl: !!offlineUrl,
      isSupportedUrl: isSupportedOfflineUrl(offlineUrl),
    });

    if (!isSupportedOfflineUrl(offlineUrl)) {
      const errorMessage = '不支持的链接格式（当前支持磁力链接与 ed2k）';
      // 日志字段名保留 magnetUrl，值可为磁力或 ed2k 链接
      await logger.logPushFailed({ ...context, magnetUrl: offlineUrl, error: errorMessage });
      traceDrive115App('app:addTaskUrls:unsupported-url', { ...traceBase, error: errorMessage });
      throw new Error(errorMessage);
    }

    await logger.logPushStart({ ...context, magnetUrl: offlineUrl });
    traceDrive115App('app:addTaskUrls:log-start-written', traceBase);

    const svc = getDrive115V2Service();
    const vt = await svc.getValidAccessToken();
    if (!vt.success) {
      const errorMessage = (vt as any).message || '获取 access_token 失败';
      await logger.logPushFailed({ ...context, magnetUrl: offlineUrl, error: errorMessage, response: vt });
      traceDrive115App('app:addTaskUrls:token-error', { ...traceBase, error: errorMessage });
      throw new Error(errorMessage);
    }

    const res = await svc.addTaskUrls({
      accessToken: vt.accessToken,
      urls: offlineUrl,
      wp_path_id: params.wp_path_id,
    });

    if (res.success) {
      await logger.logPushSuccess({ ...context, magnetUrl: offlineUrl, response: res.raw ?? res });
      traceDrive115App('app:addTaskUrls:success-log-written', {
        ...traceBase,
        returned: Array.isArray(res.data) ? res.data.length : 0,
      });
    } else {
      await logger.logPushFailed({
        ...context,
        magnetUrl: offlineUrl,
        error: res.message || '添加离线任务失败',
        response: res.raw ?? res,
      });
      traceDrive115App('app:addTaskUrls:failed-log-written', {
        ...traceBase,
        error: res.message || '添加离线任务失败',
      });
    }

    return {
      success: res.success,
      message: res.message,
      data: (res as any).data,
      raw: res.raw,
    };
  }

  async downloadOffline(options: Drive115OfflineOptionsUnified): Promise<Drive115OfflineResultUnified> {
    const state = await this.getRuntimeState();
    if (!isDrive115EnabledState(state)) {
      throw new Error('115功能未启用');
    }

    const logger = getDrive115AppLogger();
    const { videoId, magnetUrl, downloadDir, autoVerify = true } = options;
    const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      if (!isSupportedOfflineUrl(magnetUrl)) {
        throw new Error('不支持的链接格式（当前支持磁力链接与 ed2k）');
      }

      await logger.logOfflineStart(videoId, magnetUrl);

      const wpPathId = String(downloadDir || state.downloadDir || '').trim() || undefined;
      const ret = await this.addTaskUrls({ urls: magnetUrl, wp_path_id: wpPathId, context: { source: 'downloadOffline', videoId, wpPathId } });
      if (!ret.success) {
        throw new Error(ret.message || '添加离线任务失败');
      }

      let verificationResult: Drive115OfflineResultUnified['verificationResult'] | undefined;
      if (autoVerify) {
        await logger.logVerifyStart(videoId);
        const foundFiles = await this.verifyDownload(videoId);
        verificationResult = {
          verified: foundFiles.length > 0,
          foundFiles: foundFiles as any,
        };
        if (foundFiles.length > 0) {
          await logger.logVerifySuccess(videoId, foundFiles.length);
        } else {
          await logger.logVerifyFailed(videoId, state.verifyCount || 5);
        }
      }

      await logger.logOfflineSuccess(videoId, Array.isArray(ret.data) ? ret.data.length : 1);
      return {
        success: true,
        taskId,
        verificationResult,
      };
    } catch (error: any) {
      const message = error?.message || '离线下载失败';
      await logger.logOfflineFailed(videoId, message);
      return {
        success: false,
        taskId,
        error: message,
      };
    }
  }

  async downloadBatch(options: Drive115BatchOptionsUnified): Promise<Drive115BatchResultUnified> {
    const logger = getDrive115AppLogger();
    const state = await this.getRuntimeState();
    const tasks = Array.isArray(options.tasks) ? options.tasks : [];
    const maxFailures = options.maxFailures ?? state.maxFailures ?? 5;
    const results: Drive115BatchResultUnified['results'] = [];
    let failureCount = 0;

    await logger.logBatchStart(tasks.length);

    for (const task of tasks) {
      if (maxFailures > 0 && failureCount >= maxFailures) break;

      const result = await this.downloadOffline({
        videoId: task.videoId,
        magnetUrl: task.magnetUrl,
        downloadDir: options.downloadDir,
        autoVerify: options.autoVerify,
      });

      results.push({ videoId: task.videoId, result });
      if (!result.success) failureCount += 1;
      await delay(2000);
    }

    const successCount = results.filter(item => item.result.success).length;
    const finalFailureCount = results.filter(item => !item.result.success).length;
    await logger.logBatchComplete(successCount, finalFailureCount);

    return {
      totalTasks: tasks.length,
      successCount,
      failureCount: finalFailureCount,
      results,
    };
  }

  async getLogs() {
    return getDrive115AppLogger().getLogs();
  }

  async getLogStats() {
    return getDrive115AppLogger().getLogStats();
  }

  async clearLogs() {
    return getDrive115AppLogger().clearLogs();
  }

  async exportLogs() {
    return getDrive115AppLogger().exportLogs();
  }

  getV2Service() {
    return getDrive115V2Service();
  }
}

let instance: Drive115AppService | null = null;

export function getDrive115AppService(): Drive115AppService {
  if (!instance) {
    instance = new Drive115AppService();
  }
  return instance;
}

export * from './types';
export * from './runtime';
export * from './adapters';
export { getDrive115AppLogger } from './logger';
