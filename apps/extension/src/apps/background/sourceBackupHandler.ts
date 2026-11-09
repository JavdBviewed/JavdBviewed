/** @file sourceBackupHandler.ts @description 仅Dashboard可访问的来源资料本地备份入口 @module apps/background */
import { isSourceLibrarySenderAllowed } from './sourceMovieReadHandler';
import { parseSourceLibraryBackup } from '../../features/workMetadata/sourceLibraryBackup';
import { readSourceLibraryBackup, importSourceLibraryBackup } from '../../platform/storage/sourceBackupStore';
import type { SourceBackupResponse } from '../../shared/protocols/sourceLibraryBackup';
export async function handleSourceBackup(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceBackupResponse> {
  if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '请在拓展的来源资料页操作备份' };
  try {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('invalid');
    const request = message as Record<string, unknown>;
    if (request.type === 'SOURCE_BACKUP:EXPORT' && Object.keys(request).length === 1) {
      const text = JSON.stringify(await readSourceLibraryBackup());
      parseSourceLibraryBackup(text);
      return { success: true, text };
    }
    if (request.type !== 'SOURCE_BACKUP:IMPORT' || Object.keys(request).some(key => !['type', 'text'].includes(key)) || typeof request.text !== 'string') throw new Error('invalid');
    const summary = await importSourceLibraryBackup(parseSourceLibraryBackup(request.text));
    if (summary.addedStates) {
      void chrome.tabs.query({}).then(tabs => {
        for (const tab of tabs) if (typeof tab.id === 'number') void chrome.tabs.sendMessage(tab.id, { type: 'SITE_MOVIE:CHANGED' }).catch(() => {});
      }).catch(() => {});
    }
    return { success: true, summary };
  } catch { return { success: false, error: '资料备份读取或导入失败，请检查文件后重试；现有资料未被覆盖' }; }
}
