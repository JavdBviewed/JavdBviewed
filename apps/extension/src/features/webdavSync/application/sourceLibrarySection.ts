/** @file sourceLibrarySection.ts @description 完整备份中的可选来源资料段 @module features/webdavSync */
import { parseCheckedBackupJson } from '../../../shared/backup/strictJson';
import { parseSourceLibraryBackup } from '../../workMetadata/backup';
import type { SourceLibraryBackup } from '../../../shared/protocols/sourceLibraryBackup';
import { validateSiteDataLibraryRaw } from './siteDataLibrarySection';
/** 旧文件缺段保持缺段；存在但损坏不能被降级为空。 */
export function readSourceLibrarySection(value: unknown): SourceLibraryBackup | undefined {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'sourceLibrary')) return undefined;
  const section = (value as { sourceLibrary: unknown }).sourceLibrary;
  if (section === undefined) throw new Error('来源资料备份无效');
  return parseSourceLibraryBackup(JSON.stringify(section));
}
/** 先核raw来源段，不能等JSON.parse把重复成员/非整数拼写覆盖后再验证。 */
export function parseFullBackupJson(text: string): unknown {
  return parseCheckedBackupJson(text, { maxDepth: 64, onRootValue(key, raw) {
    if (key === 'sourceLibrary') parseSourceLibraryBackup(raw);
    if (key === 'siteDataLibrary') validateSiteDataLibraryRaw(raw);
  } });
}
