/**
 * @file miscMessageRouter.ts
 * @description miscMessageRouter
 * @module apps/background
 */
﻿// src/apps/background/miscMessageRouter.ts
// 抽离杂项 handlers 与消息路由

import { handleMediaMetadataMessage } from '../../features/media/mediaMetadataRuntime';
import { refreshRecordById } from '../../features/records/refresh';
import { logsAdd as idbLogsAdd, logsQuery as idbLogsQuery } from '../../platform/storage/indexedDb';
import { handleNewWorksRuntimeMessage } from '../../features/newWorks/backgroundMessages';
import {
  handleCheckVideoUrl,
  handleFetchAVPreviewPreview,
  handleFetchJavDBPreview,
  handleFetchJavSpylPreview,
} from '../../features/previews/backgroundHandlers';
import { registerEmbyDynamicScripts } from './embyDynamicContentScripts';
import {
  handleClearTaskDetails,
  handleGetAggregatedMetrics,
  handleGetTaskDetails,
  handleSaveOrchestratorMetrics,
  handleSaveTaskDetail,
  handleStopAllTasks,
} from './orchestratorMetrics';
import {
  handleDrive115Push,
  handleDrive115Verify,
  handleCloseCurrentTab,
  handleOpenTabBackground,
} from './tabMessageHandlers';
import { enqueueWatchedForCleanup } from '../../features/drive115/v2/drive115CleanupActions';
import {
  handleEmbyLibraryCancelSync,
  handleEmbyLibraryCheckCodes,
  handleEmbyLibraryGetItemDetail,
  handleEmbyLibraryListFolders,
  handleEmbyLibraryReportProgress,
  handleEmbyLibraryResolveStream,
  handleEmbyLibrarySetPlayed,
  handleEmbyLibrarySync,
  handleEmbyUserLogin,
} from '../../features/embyLibrary/background/handlers';
import {
  clearInvalidSourceCopies,
  enqueueCompletedPlayback,
  retryFailedCleanupCopy,
} from '../../features/mediaCleanup/mediaCleanupStorage';
import { DEFAULT_DEPENDENCIES, handleMediaCleanupDeleteCopy } from '../../features/mediaCleanup/mediaCleanupBackground';
import {
  handleDrive115MediaLibraryCancelIndex,
  handleDrive115MediaLibraryGetState,
  handleDrive115MediaLibraryIndex,
  handleDrive115MediaLibraryResolveCoverUrl,
  handleDrive115MediaLibraryResolveNfo,
} from '../../features/drive115/mediaLibrary/handlers';
import {
  handleExternalDataFetch,
  handleFetchExternalCover,
  handleFetchJavbusAjaxViaTab,
} from './networkMessageHandlers';
import { fetchUserProfileFromJavDB } from './userProfileMessageHandler';
import {
  applySchedulerConfigFromSettings,
  handlePrivacyLock,
  handleUpdateWatchedStatus,
  setupWebDAVSyncAlarm,
} from './utilityMessageHandlers';
import { handleClearAllRecords } from './clearRecordsHandler';
import { getBackgroundAlarmDiagnosticsSnapshot } from './alarmRouter';
import { reportWatchProgress } from '../../features/media/mediaWatchEvidence';
import { displayServerUrl, entryCopyId } from '../../features/embyLibrary/domain/serverIdentity';
import { syncVideoRecordSourceForCode } from '../../features/media/videoRecordSource';
import { handleCrosslineSessionMessage } from './crosslineSessionMessageHandler';
import { handleCrosslinePromptMessage } from './crosslinePromptMessageHandler';
import { handleScoutDomains, handleScoutInject } from './scoutDomainRegister';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
import { toLogEntries } from './dbLogMessageHandlers';
import { handleDrive115GateMessage } from './drive115GateMessageHandler';

export { registerEmbyDynamicScripts };

const consoleMap: Record<'INFO' | 'WARN' | 'ERROR' | 'DEBUG', (message?: any, ...optionalParams: any[]) => void> = {
  INFO: console.info,
  WARN: console.warn,
  ERROR: console.error,
  DEBUG: console.debug,
};

async function log(level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG', message: string, data?: any) {
  const logFunction = consoleMap[level] || console.log;
  if (data !== undefined) logFunction(message, data); else logFunction(message);
  try {
    // 兼容旧 'log-message' 消息：与 DB:LOGS_ADD/BULK 同一脱敏口径（消息里的番号先掩码再入日志中心）。
    const entries = toLogEntries([{ timestamp: new Date().toISOString(), level, message, data }]);
    const entry = entries[0];
    if (!entry) return;
    await idbLogsAdd(entry);
  } catch (e) {
    console.error('[Background] Failed to write log to IDB:', e);
  }
}

export function registerMiscRouter(): void {
  try {
    chrome.runtime.onMessage.addListener((message: any, sender, sendResponse): boolean | void => {
      if (!message || typeof message !== 'object') return false;
      // 115 账号级请求闸门：reserve/report/status/merge（参数校验与账号解析在 handler 内，后台单例串行处理）
      if (typeof message.type === 'string' && message.type.startsWith('DRIVE115_GATE_')) {
        void handleDrive115GateMessage(message, sender)
          .then(sendResponse)
          .catch(() => sendResponse({ success: false, error: '处理 115 请求闸门消息失败' }));
        return true;
      }
      if (typeof message.type === 'string' && message.type.startsWith('JAVDB_CROSSLINE_PAGE:')) {
        void handleCrosslinePromptMessage(message, sender).then(sendResponse);
        return true;
      }
      if (typeof message.type === 'string' && message.type.startsWith('MEDIA_METADATA:')) {
        void handleMediaMetadataMessage(message, sender).then(sendResponse);
        return true;
      }
      switch (message.type) {
        case 'JAVDB_CROSSLINE:STATUS':
        case 'JAVDB_CROSSLINE:REFRESH':
        case 'JAVDB_CROSSLINE:COPY':
        case 'JAVDB_CROSSLINE:SET_ENABLED': {
          void handleCrosslineSessionMessage(message, sender).then(sendResponse);
          return true;
        }
        // 全站侦察器：新域名零发版适配（scout → 后台注入/持久注册）
        case 'JAVDB_SCOUT:INJECT': {
          return handleScoutInject(message, sender, sendResponse);
        }
        case 'JAVDB_SCOUT:DOMAINS': {
          return handleScoutDomains(message, sendResponse);
        }
        case 'ping':
        case 'ping-background':
          sendResponse({ success: true, message: 'pong' });
          return false;
        case 'ALARM_DIAGNOSTICS_GET':
        case 'alarm-diagnostics:get': {
          getBackgroundAlarmDiagnosticsSnapshot()
            .then((data) => sendResponse({ success: true, ...data }))
            .catch((e: any) => sendResponse({ success: false, error: e?.message || 'alarm diagnostics failed' }));
          return true;
        }
        case 'fetch-user-profile': {
          // 从 JavDB 抓取用户资料与服务器统计，并写入本地缓存
          // 注意：异步处理需 return true 保持消息通道
          fetchUserProfileFromJavDB()
            .then((profile) => sendResponse({ success: true, profile }))
            .catch((error: any) => sendResponse({ success: false, error: error?.message || '获取账号信息失败' }));
          return true;
        }
        case 'get-logs': {
          const payload = message?.payload || {};
          idbLogsQuery({
            level: payload.level,
            minLevel: payload.minLevel,
            fromMs: payload.fromMs,
            toMs: payload.toMs,
            offset: payload.offset ?? 0,
            limit: payload.limit ?? 100,
            order: payload.order ?? 'desc',
            query: payload.query ?? '',
            hasDataOnly: payload.hasDataOnly ?? false,
            source: payload.source ?? 'ALL',
          }).then(({ items, total }) => {
            // 兼容旧调用：返回 logs 字段
            sendResponse({ success: true, items, total, logs: items });
          }).catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        case 'log-message': {
          const { payload } = message;
          if (payload && payload.level && payload.message) {
            log(payload.level, payload.message, payload.data)
              .then(() => sendResponse({ success: true }))
              .catch((error) => sendResponse({ success: false, error: error.message }));
          } else {
            sendResponse({ success: false, error: 'Invalid log message payload' });
          }
          return true;
        }
        case 'clear-all-records':
          void handleClearAllRecords(sendResponse);
          return true;
        case 'refresh-record': {
          const { videoId } = message;
          if (!videoId) { sendResponse({ success: false, error: 'No videoId provided' }); return false; }
          refreshRecordById(videoId)
            .then((updatedRecord) => sendResponse({ success: true, record: updatedRecord }))
            .catch((error) => {
              recordLogCenter('ERROR', '[BG] 刷新记录失败', { error: describeLogError(error) });
              sendResponse({ success: false, error: error.message });
            });
          return true;
        }
        case 'OPEN_TAB_BACKGROUND': {
          handleOpenTabBackground(message, sendResponse);
          return true;
        }
        case 'CLOSE_CURRENT_TAB': {
          handleCloseCurrentTab(sender, sendResponse);
          return true;
        }
        case 'fetch-external-data':
          handleExternalDataFetch(message, sendResponse);
          return true;
        case 'FETCH_JAVBUS_AJAX_VIA_TAB':
          handleFetchJavbusAjaxViaTab(message, sendResponse);
          return true;
        case 'CHECK_VIDEO_URL':
          handleCheckVideoUrl(message, sendResponse);
          return true;
        case 'FETCH_JAVDB_PREVIEW':
          handleFetchJavDBPreview(message, sendResponse);
          return true;
        case 'FETCH_JAVSPYL_PREVIEW':
          handleFetchJavSpylPreview(message, sendResponse);
          return true;
        case 'FETCH_AVPREVIEW_PREVIEW':
          handleFetchAVPreviewPreview(message, sendResponse);
          return true;
        case 'FETCH_EXTERNAL_COVER':
          handleFetchExternalCover(message, sendResponse);
          return true;
        case 'DRIVE115_PUSH':
          handleDrive115Push(message, sendResponse);
          return true;
        case 'DRIVE115_VERIFY':
          handleDrive115Verify(message, sendResponse);
          return true;
        case 'DRIVE115_HEARTBEAT':
          sendResponse({ type: 'DRIVE115_HEARTBEAT_RESPONSE', success: true });
          return false;
        case 'UPDATE_WATCHED_STATUS': {
          handleUpdateWatchedStatus(message, sendResponse);
          return true;
        }
        case 'DRIVE115_MEDIA_LIBRARY_INDEX': {
          return handleDrive115MediaLibraryIndex(message, sendResponse);
        }
        case 'DRIVE115_MEDIA_LIBRARY_CANCEL_INDEX': {
          return handleDrive115MediaLibraryCancelIndex(message, sendResponse);
        }
        case 'DRIVE115_MEDIA_LIBRARY_RESOLVE_NFO': {
          return handleDrive115MediaLibraryResolveNfo(message, sendResponse);
        }
        case 'DRIVE115_MEDIA_LIBRARY_RESOLVE_COVER_URL': {
          return handleDrive115MediaLibraryResolveCoverUrl(message, sendResponse);
        }
        case 'DRIVE115_MEDIA_LIBRARY_GET_STATE': {
          return handleDrive115MediaLibraryGetState(message, sendResponse);
        }
        case 'EMBY_LIBRARY_SYNC': {
          handleEmbyLibrarySync(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_CANCEL_SYNC': {
          return handleEmbyLibraryCancelSync(message, sendResponse);
        }
        case 'EMBY_LIBRARY_CHECK_CODES': {
          handleEmbyLibraryCheckCodes(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_SET_PLAYED': {
          handleEmbyLibrarySetPlayed(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_RESOLVE_STREAM': {
          handleEmbyLibraryResolveStream(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_REPORT_PROGRESS': {
          handleEmbyLibraryReportProgress(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_GET_ITEM_DETAIL': {
          handleEmbyLibraryGetItemDetail(message, sendResponse);
          return true;
        }
        case 'EMBY_LIBRARY_LIST_FOLDERS': {
          handleEmbyLibraryListFolders(message, sendResponse);
          return true;
        }
        case 'EMBY_USER_LOGIN': {
          handleEmbyUserLogin(message, sendResponse);
          return true;
        }
        case 'MEDIA_115_CLEANUP_ENQUEUE': {
          void (async () => {
            try {
              const ret = await enqueueWatchedForCleanup({
                code: String(message?.code || ''),
                title: String(message?.title || message?.code || ''),
                embyItemId: message?.embyItemId,
                embyServerUrl: message?.embyServerUrl,
                fileId: message?.fileId,
                pickCode: message?.pickCode,
                fileName: message?.fileName,
              });
              sendResponse({ success: true, ...ret });
            } catch (e: any) {
              sendResponse({ success: false, error: e?.message || String(e) });
            }
          })();
          return true;
        }
        case 'MEDIA_WATCH_EVIDENCE_REPORT': {
          void (async () => {
            try {
              const source = message?.source || 'drive115';
              const fileId = String(message?.fileId || '').trim();
              const pickCode = String(message?.pickCode || '').trim();
              const sourceItemId = String(message?.sourceItemId || pickCode || fileId || '').trim();
              // 播放器上报的副本身份也走唯一构造点（§3.1 第 3 条）：此前这里自己
              // 去空白去尾斜杠再拼一把，地址含大写时与索引侧的 copyId 落成两个证据桶，
              // 「取消已看」的撤销围栏只压得住其中一个。
              const serverUrl = displayServerUrl(message?.serverUrl);
              const copyId = String(message?.copyId || (
                source === 'drive115' && (fileId || pickCode)
                  ? `115:${fileId || pickCode}`
                  : serverUrl && sourceItemId
                    ? entryCopyId({ serverType: String(source), serverUrl, itemId: sourceItemId })
                    : ''
              )).trim();
              const evidence = await reportWatchProgress({
                code: String(message?.code || ''),
                source,
                sourceItemId: sourceItemId || undefined,
                copyId: copyId || undefined,
                percent: message?.percent,
                positionSec: message?.positionSec,
                durationSec: message?.durationSec,
                pickCode: message?.pickCode,
                fileId: message?.fileId,
                fileName: message?.fileName,
                forceWatched: message?.forceWatched === true,
              });
              try {
                await syncVideoRecordSourceForCode(String(message?.code || ''));
              } catch (error) {
                console.warn('[videoRecordSource] 媒体源字段写入失败（不影响证据写入）', error);
              }
              let cleanupAdded = false;
              if (evidence.watched && copyId) {
                try {
                  const cleanup = await enqueueCompletedPlayback({
                    code: String(message?.code || ''),
                    title: String(message?.title || message?.fileName || message?.code || ''),
                    source,
                    copyId,
                    serverName: message?.serverName,
                    serverUrl: serverUrl || undefined,
                    serverId: message?.serverId,
                    itemId: source === 'drive115' ? undefined : sourceItemId || undefined,
                    fileId: fileId || undefined,
                    pickCode: pickCode || undefined,
                    fileName: message?.fileName,
                    folderPath: message?.folderPath,
                    watchedAt: evidence.lastPlayedAt,
                  });
                  cleanupAdded = cleanup.added;
                } catch {
                  // 观看进度已经保存；清理队列失败不能反向伪装成播放上报失败。
                }
              }
              sendResponse({ success: true, evidence, cleanupAdded });
            } catch (e: any) {
              sendResponse({ success: false, error: e?.message || String(e) });
            }
          })();
          return true;
        }
        case 'MEDIA_CLEANUP_DELETE_COPY': {
          return handleMediaCleanupDeleteCopy(message, sendResponse);
        }
        case 'MEDIA_CLEANUP_RETRY_COPY': {
          void (async () => {
            try {
              const result = await retryFailedCleanupCopy({
                titleId: String(message?.titleId || '').trim(),
                copyId: String(message?.copyId || '').trim(),
                deleteCopy: DEFAULT_DEPENDENCIES.deleteCopy,
              });
              sendResponse({ success: true, ...result });
            } catch (e) {
              sendResponse({ success: false, error: e?.message || String(e) });
            }
          })();
          return true;
        }
        case 'MEDIA_CLEANUP_CLEAR_INVALID_COPIES': {
          // 清除来源已失效的副本：本地删索引条目 + 副本置 skipped（操作记录），不联网
          // 目标逐个校验后按批处理，保留旧版单目标请求的兼容路径。
          void (async () => {
            try {
              let targets: Array<{ titleId: string; copyId: string }>;
              if (Array.isArray(message?.targets)) {
                const rawTargets = message.targets as Array<Record<string, unknown>>;
                if (rawTargets.length === 0) {
                  sendResponse({ success: false, error: '清除目标为空，无可清除条目' });
                  return;
                }
                if (rawTargets.length > 1000) {
                  sendResponse({ success: false, error: '清除目标数量超过上限（1000）' });
                  return;
                }
                targets = rawTargets.map((t) => ({
                  titleId: String(t?.titleId || '').trim(),
                  copyId: String(t?.copyId || '').trim(),
                }));
                if (targets.some((target) => !target.titleId || !target.copyId)) {
                  sendResponse({ success: false, error: '清除目标包含无效影片或来源副本标识' });
                  return;
                }
              } else {
                // 单目标回退：与历史行为逐字等价，现有调用方零改动
                const titleId = String(message?.titleId || '').trim();
                const copyId = String(message?.copyId || '').trim();
                if (!titleId || !copyId) {
                  sendResponse({ success: false, error: '缺少影片或来源副本标识' });
                  return;
                }
                targets = [{ titleId, copyId }];
              }
              const CLEAR_INVALID_COPIES_BATCH_SIZE = 500;
              let clearedCount = 0;
              let removedEntryCount = 0;
              let skippedCount = 0;
              // 顺序处理各批，任一批抛错进入既有 catch；已累加计数不回滚也不上报
              for (let offset = 0; offset < targets.length; offset += CLEAR_INVALID_COPIES_BATCH_SIZE) {
                const batchTargets = targets.slice(offset, offset + CLEAR_INVALID_COPIES_BATCH_SIZE);
                const result = await clearInvalidSourceCopies({ targets: batchTargets });
                clearedCount += result.clearedCount;
                removedEntryCount += result.removedEntryCount;
                skippedCount += result.skippedCount;
              }
              sendResponse({
                success: true,
                clearedCount,
                removedEntryCount,
                skippedCount,
              });
            } catch (e) {
              sendResponse({ success: false, error: e?.message || String(e) });
            }
          })();
          return true;
        }
        case 'setup-alarms':
          setupWebDAVSyncAlarm().then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;

        case 'new-works-manual-check':
        case 'new-works-check-single-actor':
        case 'new-works-manual-cancel':
        case 'new-works-manual-commit':
        case 'new-works-manual-scan-status':
        case 'new-works-manual-scan-ack':
        case 'new-works-manual-pending-fetch':
        case 'new-works-manual-pending-consume':
        case 'new-works-scheduler-restart':
        case 'new-works-scheduler-status':
          return handleNewWorksRuntimeMessage(message, sendResponse);
        case 'privacy-lock':
          // 处理手动锁定请求
          handlePrivacyLock(sendResponse);
          return true;
        case 'orchestrator:saveMetrics': {
          sendResponse({ success: true, queued: true });
          void handleSaveOrchestratorMetrics(message.metrics)
            .catch((error) => {
              console.warn('[Background] Failed to save orchestrator metrics:', error);
            });
          return false;
        }
        case 'orchestrator:getAggregatedMetrics': {
          // 获取聚合的性能指标
          handleGetAggregatedMetrics()
            .then((metrics) => sendResponse({ success: true, metrics }))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        case 'orchestrator:saveTaskDetail': {
          // 保存任务详细信息
          handleSaveTaskDetail(message.taskDetail, sender)
            .then(() => sendResponse({ success: true }))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        case 'orchestrator:getTaskDetails': {
          // 获取任务详细信息
          handleGetTaskDetails(message.options)
            .then((details) => sendResponse({ success: true, details }))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        case 'orchestrator:clearTaskDetails': {
          // 清空任务详细信息
          handleClearTaskDetails()
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        case 'orchestrator:stopAllTasks': {
          handleStopAllTasks()
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error.message }));
          return true;
        }
        default:
          return false;
      }
    });
    // 初始化调度器配置，并监听 settings 变化
    applySchedulerConfigFromSettings().catch(() => {});
    setupWebDAVSyncAlarm().catch(() => {});
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes['settings']) {
          applySchedulerConfigFromSettings().catch(() => {});
          setupWebDAVSyncAlarm().catch(() => {});
          // 如果 Emby/Jellyfin 设置发生变化，重新注册动态内容脚本
          const newSettings = changes['settings'].newValue as any;
          const oldSettings = changes['settings'].oldValue as any;
          const embyChanged = JSON.stringify(newSettings?.emby) !== JSON.stringify(oldSettings?.emby);
          if (embyChanged) {
            registerEmbyDynamicScripts(newSettings?.emby).catch(() => {});
          }
        }
      });
    } catch {}
  } catch {}
}

// ============== Helpers copied from previous background ==============
