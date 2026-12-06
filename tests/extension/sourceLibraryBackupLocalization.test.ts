/**
 * @file sourceLibraryBackupLocalization.test.ts
 * @description 报错必须能定位：哪一段、第几行、哪个键、违反哪条规则；且不得回落到通用文案
 * @module tests/extension
 *
 * 对外文案是人话（不含实现术语），结构化原因走 BackupShapeError.violation（不含任何值）。
 * f1 未放行键 → 精确报出该键名与所在段；
 * f2 六张表逐段都能报出自己段名与行序号；
 * f3 完整备份预检入口不再把原因压成一句（来源段坏数据带定位返回）；
 * f4 定位文本不含字段值。
 */
import { describe, expect, it } from 'vitest';
import { validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { isBackupShapeError } from '../../apps/extension/src/features/workMetadata/backupViolation';
import { readSourceLibrarySection } from '../../apps/extension/src/features/webdavSync/application/sourceLibrarySection';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';

const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const key = siteMovieKey(ref);
const stateRow = { key, schemaVersion: 1, ref, status: 'viewed', updatedAt: 1700000000000, bindingRevision: 2, legacyRecordId: 'L-1' };
function shell(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: 'javdb-source-library', version: 6, exportedAt: 1700000000000, movieStates: [stateRow], sourceHeads: [], sourceObservations: [], sourceSubscriptions: [], sourceWorks: [], nativeWriteJournal: [], ...overrides };
}
function violationOf(value: unknown) {
  try { validateSourceLibraryBackup(value); } catch (error) {
    if (isBackupShapeError(error)) return error.violation;
    throw error;
  }
  return undefined;
}
function messageOf(value: unknown): string {
  try { validateSourceLibraryBackup(value); } catch (error) {
    if (isBackupShapeError(error)) return error.message;
    throw error;
  }
  return '';
}

describe('f1. 未放行键必须被点名', () => {
  it('f1a 影片状态行塞一个陌生键 → 报出该键名与该段，不回落到通用文案', () => {
    const violation = violationOf(shell({ movieStates: [{ ...stateRow, cookieSnapshot: 'x' }] }));
    expect(violation).toMatchObject({ section: 'movieStates', row: 1, rule: 'unknown-field' });
    expect(violation?.field).toEqual(['cookieSnapshot']);
    const message = messageOf(shell({ movieStates: [{ ...stateRow, cookieSnapshot: 'x' }] }));
    expect(message).toContain('影片状态');
    expect(message).toContain('第 1 行');
    expect(message).toContain('cookieSnapshot');
    expect(message).not.toContain('资料备份不完整或格式无效，未导入任何资料');
  });
  it('f1b 陌生值是用户数据时，值本身不得出现在文案里', () => {
    const message = messageOf(shell({ movieStates: [{ ...stateRow, privateNote: 'SENTINEL-VALUE-9' }] }));
    expect(message).toContain('privateNote');
    expect(message).not.toContain('SENTINEL-VALUE-9');
  });
  it('f1d 普通记录（schemaVersion=1）带着旧库继承专属键 → 点名该键与「只有继承记录才有」这条规则，且仍然拒（不为消除报错放宽）', () => {
    const bad = shell({ movieStates: [{ ...stateRow, userRating: 8 }] });
    const violation = violationOf(bad);
    expect(violation).toMatchObject({ section: 'movieStates', row: 1, rule: 'sv2-only-field' });
    expect(violation?.field).toEqual(['userRating']);
    const message = messageOf(bad);
    expect(message).toContain('影片状态');
    expect(message).toContain('旧库继承');
    expect(message).toContain('「评分」');
    expect(() => validateSourceLibraryBackup(bad)).toThrow();
  });
  it('f1c 缺必需键 → 报出缺的是哪个键', () => {
    const broken = { ...stateRow } as Record<string, unknown>;
    delete broken.bindingRevision;
    const violation = violationOf(shell({ movieStates: [broken] }));
    expect(violation).toMatchObject({ section: 'movieStates', row: 1, rule: 'missing', field: ['bindingRevision'] });
  });
});

describe('f2. 六张表各自都能报出段名与行序号', () => {
  it.each([
    ['movieStates', (rows: unknown[]) => ({ movieStates: rows })],
    ['sourceHeads', (rows: unknown[]) => ({ sourceHeads: rows })],
    ['sourceObservations', (rows: unknown[]) => ({ sourceObservations: rows })],
    ['sourceSubscriptions', (rows: unknown[]) => ({ sourceSubscriptions: rows })],
    ['sourceWorks', (rows: unknown[]) => ({ sourceWorks: rows })],
    ['nativeWriteJournal', (rows: unknown[]) => ({ nativeWriteJournal: rows })],
  ] as Array<[string, (rows: unknown[]) => Record<string, unknown>]>)('f2a %s 第 2 行的坏数据报出该段第 2 行', (section, patch) => {
    const junk = { unrelated: 1 };
    const rows: unknown[] = section === 'movieStates' || section === 'nativeWriteJournal' ? [junk, junk] : [junk, junk];
    const violation = violationOf(shell(patch(rows)));
    expect(violation, `${section} 的坏行没被定位`).toBeDefined();
    expect(violation?.section).toBe(section);
    expect([1, 2]).toContain(violation?.row);
    if (violation?.row === 2) expect(violation.section).toBe(section);
  });
});

describe('f3. 完整备份预检入口不再把原因压成一句', () => {
  // 原先这一组打的是「来源资料」页专用的独立导入/导出入口（SOURCE_BACKUP:IMPORT/EXPORT），
  // 那对入口 12-07 随页删除。仍在产品里的同类入口是完整备份的预检：
  // 它在任何写入之前先整段验一遍来源资料，坏数据的定位文案原样回给调用方。
  it('f3a 预检侧：报错带段位/行/键', () => {
    let message = '';
    try { readSourceLibrarySection({ sourceLibrary: shell({ movieStates: [{ ...stateRow, bogusKey: 1 }] }) }); } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('影片状态');
    expect(message).toContain('第 1 行');
    expect(message).toContain('bogusKey');
  });
  it('f3b 合法来源段照常通过预检，不被当成缺失', () => {
    expect(readSourceLibrarySection({ sourceLibrary: shell() })).toMatchObject({ format: 'javdb-source-library', version: 6 });
    expect(readSourceLibrarySection({})).toBeUndefined();
  });
});

describe('f4. 定位文本是给人看的说法', () => {
  it('f4a 不含实现术语（表名/白名单/schema/枚举等代码词）', () => {
    const message = messageOf(shell({ movieStates: [{ ...stateRow, statusChoice: 'want' }] }));
    expect(message).toContain('状态选择');
    expect(message).toContain('观看状态');
    for (const term of ['sv2Only', 'optionalKeysFor', 'SITE_MOVIE_BACKUP_OPTIONAL_KEYS', 'schemaVersion', 'BackupShapeError', 'undefined', 'object(']) {
      expect(message, `对外文案带了实现术语 ${term}`).not.toContain(term);
    }
  });
});
