/** @file sourceBackupHandler.ts @description 仅Dashboard可访问的来源资料本地备份入口 @module apps/background */
import { isSourceLibrarySenderAllowed } from './sourceMovieReadHandler';
import { parseSourceLibraryBackup } from '../../features/workMetadata/sourceLibraryBackup';
import { isBackupShapeError } from '../../features/workMetadata/backupViolation';
import { readSourceLibraryBackup, importSourceLibraryBackup } from '../../platform/storage/sourceBackupStore';
import type { SourceBackupResponse } from '../../shared/protocols/sourceLibraryBackup';
/** 校验定位 → 对外人话：带上「哪一段、第几行、哪个键、哪条规则」，绝不带字段值。 */
function locate(error: unknown, action: string): string {
  if (!isBackupShapeError(error)) return `${action}失败：资料备份内容没有通过检查；现有资料未被覆盖`;
  return `${action}失败：本机资料里有备份不接受的内容 —— ${error.message}。现有资料未被覆盖`;
}
export async function handleSourceBackup(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceBackupResponse> {
  if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '来源资料备份只能在扩展自己的界面里操作' };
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
  } catch (error) {
    const exporting = !!message && typeof message === 'object' && (message as { type?: unknown }).type === 'SOURCE_BACKUP:EXPORT';
    return { success: false, error: locate(error, exporting ? '导出资料备份' : '导入资料备份') };
  }
}
