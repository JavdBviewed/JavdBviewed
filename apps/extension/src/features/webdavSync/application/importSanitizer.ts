/**
 * @file importSanitizer.ts
 * @description importSanitizer
 * @module features/webdavSync
 */
import type { WebDAVClientProfile, WebDAVKnownDevice } from '../domain/types';
import { mergeKnownDevices } from './deviceRegistry';
import { SETTINGS_FIELD_STAMPS_KEY } from '../../../shared/settingsFieldSync';

export function sanitizeImportedSettings(importedSettings: any, currentSettings: any): any {
  if (!importedSettings || typeof importedSettings !== 'object') return importedSettings;
  const next = { ...importedSettings, webdav: { ...(importedSettings.webdav || {}) } };
  // 备份里的字段时间戳来自导出设备；恢复是用户明确覆盖，不能拿旧时间戳挡住本机当前值。
  // 去掉后保存路径会把导入值统一按本次恢复时间重新打戳。
  delete next[SETTINGS_FIELD_STAMPS_KEY];
  const currentWebdav = currentSettings?.webdav || {};
  next.webdav.clientId = currentWebdav.clientId || next.webdav.clientId || '';
  next.webdav.deviceLabel = currentWebdav.deviceLabel || next.webdav.deviceLabel || '';
  next.webdav.browserName = currentWebdav.browserName || next.webdav.browserName || '';
  next.webdav.clientInstalledAt = currentWebdav.clientInstalledAt || next.webdav.clientInstalledAt || '';
  const now = Date.now();
  next.webdav.knownDevices = mergeKnownDevices(
    [
      ...readKnownDevices(currentWebdav.knownDevices),
      ...readKnownDevices(importedSettings.webdav?.knownDevices),
    ],
    [],
    {
      currentProfile: buildCurrentProfile(next.webdav),
      now,
    },
  );
  return next;
}

function readKnownDevices(value: unknown): WebDAVKnownDevice[] {
  return Array.isArray(value) ? value as WebDAVKnownDevice[] : [];
}

function buildCurrentProfile(webdav: any): WebDAVClientProfile | undefined {
  const clientId = String(webdav?.clientId || '').trim();
  if (!clientId) return undefined;

  return {
    clientId,
    deviceLabel: String(webdav?.deviceLabel || clientId).trim() || clientId,
    browserName: String(webdav?.browserName || 'Unknown Chromium').trim() || 'Unknown Chromium',
    installedAt: String(webdav?.clientInstalledAt || '').trim() || undefined,
    lastSeenAt: String(webdav?.clientLastSeenAt || '').trim() || undefined,
    lastSyncAt: String(webdav?.clientLastSyncAt || '').trim() || undefined,
    lastSyncStatus: webdav?.clientLastSyncStatus || undefined,
    lastUploadId: String(webdav?.clientLastUploadId || '').trim() || undefined,
  };
}
