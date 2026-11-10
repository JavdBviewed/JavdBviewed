/** @file sourceBackupJson.ts @description 来源资料文件的大小和数字规则 @module features/workMetadata */
import { SOURCE_BACKUP_MAX_BYTES } from '../../shared/protocols/sourceLibraryBackup';
import { parseCheckedBackupJson } from '../../shared/backup/strictJson';
export function parseSourceBackupJson(text: string): unknown {
  if (text.length > SOURCE_BACKUP_MAX_BYTES || new TextEncoder().encode(text).byteLength > SOURCE_BACKUP_MAX_BYTES) throw new Error('资料备份文件不能超过32 MiB');
  return parseCheckedBackupJson(text, { maxDepth: 32, maxNodes: 2_000_000,
    integerFields: ['version', 'schemaVersion', 'revision', 'bindingRevision', 'key'] });
}
