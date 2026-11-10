import { isDashboardSenderAllowed } from '../../../platform/browser/dashboardSender';
import { parseFullBackupJson } from '../application/sourceLibrarySection';
/**
 * @file router.ts
 * @description router
 * @module features/webdavSync
 */
export interface WebDAVRouterHandlers {
  listFiles: () => Promise<any>;
  previewBackup: (filename: string) => Promise<any>;
  performRestoreUnified: (filename: string, options?: any, restoreTaskId?: string) => Promise<any>;
  testWebDAVConnection: () => Promise<any>;
  testWebDAVConnectionWithConfig: (config: any) => Promise<any>;
  diagnoseWebDAVConnection: () => Promise<any>;
  performUpload: () => Promise<any>;
  performUploadToConfig: (configId: string) => Promise<any>;
  performUploadToAllConfigs: () => Promise<any>;
  getCurrentWebDAVClientProfile: () => Promise<any>;
  listWebDAVClients: () => Promise<any>;
  updateCurrentWebDAVDeviceLabel: (deviceLabel: string) => Promise<any>;
  updateWebDAVClientDeviceLabel: (clientId: string, deviceLabel: string) => Promise<any>;
  collectBackupData: () => Promise<any>;
  downloadBackupFileAsBase64: (filename: string) => Promise<any>;
  applyImportDataDirect: (importData: any, options?: any) => Promise<any>;
}

function buildUnifiedOptionsFromLegacyRestore(options: any = {}): any {
  const unifiedOptions: any = {
    categories: {
      settings: options.restoreSettings !== false,
      viewed: options.restoreRecords !== false,
      userProfile: options.restoreUserProfile !== false,
      actors: options.restoreActorRecords !== false,
      logs: options.restoreLogs === true,
      magnetPushLogs: options.restoreMagnetPushLogs === true,
      importStats: options.restoreImportStats !== false,
      newWorks: options.restoreNewWorks === true,
      lists: options.restoreLists !== false,
      sourceLibrary: options.restoreSourceLibrary ?? options.restoreRecords !== false,
    },
    autoBackupBeforeRestore: options.autoBackupBeforeRestore !== false,
  };
  if (options.categoryModes) unifiedOptions.categoryModes = options.categoryModes;
  return unifiedOptions;
}

export function registerWebDAVRouterListener(handlers: WebDAVRouterHandlers): void {
  try {
    chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse): boolean | void => {
      if (!message || typeof message !== 'object') return false;
      if (['collect-backup-data', 'restore-from-json', 'WEB_DAV:RESTORE_PREVIEW', 'WEB_DAV:RESTORE_UNIFIED', 'webdav-restore', 'webdav-download-file'].includes(message.type) && !isDashboardSenderAllowed(_sender)) {
        sendResponse({ success: false, error: '请在拓展的备份页面操作' }); return false;
      }
      switch (message.type) {
        case 'webdav-list-files':
          handlers.listFiles().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'WEB_DAV:RESTORE_PREVIEW': {
          const { filename } = message;
          handlers.previewBackup(filename).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        }
        case 'WEB_DAV:RESTORE_UNIFIED': {
          const { filename, options, restoreTaskId } = message;
          handlers.performRestoreUnified(filename, options, restoreTaskId).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        }
        case 'webdav-restore': {
          const { filename, options, preview } = message;
          if (preview) {
            handlers.previewBackup(filename).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
            return true;
          }
          handlers.performRestoreUnified(filename, buildUnifiedOptionsFromLegacyRestore(options))
            .then(sendResponse)
            .catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        }
        case 'webdav-test':
          handlers.testWebDAVConnection().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-test-temp':
          handlers.testWebDAVConnectionWithConfig(message.config).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-diagnose':
          handlers.diagnoseWebDAVConnection().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-upload':
          handlers.performUpload().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-upload-config':
          handlers.performUploadToConfig(message?.configId).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-upload-all':
          handlers.performUploadToAllConfigs().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-get-client-profile':
          handlers.getCurrentWebDAVClientProfile()
            .then(sendResponse)
            .catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-list-clients':
          handlers.listWebDAVClients().then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-update-device-label':
          handlers.updateCurrentWebDAVDeviceLabel(message?.deviceLabel).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-update-client-device-label':
          handlers.updateWebDAVClientDeviceLabel(message?.clientId, message?.deviceLabel).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'get-next-sync-time':
          chrome.alarms.get('webdav-auto-sync', (alarm) => {
            sendResponse({ scheduledTime: alarm?.scheduledTime ?? null });
          });
          return true;
        case 'collect-backup-data':
          handlers.collectBackupData()
            .then((data) => sendResponse({ success: true, data }))
            .catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        case 'webdav-download-file': {
          const { filename } = message;
          handlers.downloadBackupFileAsBase64(filename).then(sendResponse).catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        }
        case 'restore-from-json': {
          const { jsonData, categories, categoryModes } = message;
          let importData: any;
          try { importData = parseFullBackupJson(jsonData); } catch (e: any) {
            sendResponse({ success: false, error: `JSON 解析失败: ${e?.message}` });
            return false;
          }
          handlers.applyImportDataDirect(importData, { categories, categoryModes })
            .then(sendResponse)
            .catch((e) => sendResponse({ success: false, error: e?.message }));
          return true;
        }
        default:
          return false;
      }
    });
  } catch {}
}
