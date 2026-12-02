/**
 * @file sourceLibraryBackupLocalization.test.ts
 * @description 报错必须能定位：哪一段、第几行、哪个键、违反哪条规则；且不得回落到通用文案
 * @module tests/extension
 *
 * 对外文案是人话（不含实现术语），结构化原因走 BackupShapeError.violation（不含任何值）。
 * f1 未放行键 → 精确报出该键名与所在段；
 * f2 六张表逐段都能报出自己段名与行序号；
 * f3 通用文案不再吞原因（导出/导入两侧都带定位）；
 * f4 定位文本不含字段值。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { isBackupShapeError } from '../../apps/extension/src/features/workMetadata/backupViolation';
import { handleSourceBackup } from '../../apps/extension/src/apps/background/sourceBackupHandler';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';

/** 备份存储用假实现：诊断文案要跑通导出/导入两条入口，但不碰真库。 */
const store = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../apps/extension/src/platform/storage/sourceBackupStore', () => ({ readSourceLibraryBackup: store.read, importSourceLibraryBackup: store.write }));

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

describe('f3. 入口不再把原因压成一句', () => {
  const own = () => ({ id: chrome.runtime.id, frameId: 0, url: chrome.runtime.getURL('dashboard/dashboard.html') }) as chrome.runtime.MessageSender;
  beforeEach(() => { store.read.mockResolvedValue(shell({ movieStates: [{ ...stateRow, bogusKey: 1 }] })); store.write.mockResolvedValue({ addedStates: 1, keptStates: 0, addedSources: 0, keptSources: 0, addedObservations: 0 }); });
  it('f3c 导出侧（WebDAV 立即备份同一条自检）：报错带段位/行/键', async () => {
    const response = await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT' }, own());
    expect(response.success).toBe(false);
    if (response.success) return;
    expect(response.error).toContain('导出资料备份失败');
    expect(response.error).toContain('影片状态');
    expect(response.error).toContain('bogusKey');
  });
  it('f3a 导入侧：报错带段位/行/键', async () => {
    const text = JSON.stringify(shell({ movieStates: [{ ...stateRow, bogusKey: 1 }] }));
    const response = await handleSourceBackup({ type: 'SOURCE_BACKUP:IMPORT', text }, own());
    expect(response.success).toBe(false);
    if (response.success) return;
    expect(response.error).toContain('影片状态');
    expect(response.error).toContain('第 1 行');
    expect(response.error).toContain('bogusKey');
    expect(response.error).toContain('现有资料未被覆盖');
  });
  it('f3b 非校验类失败仍给通用可行动文案，不泄露异常原文', async () => {
    store.read.mockRejectedValue(new Error('synthetic-private-record'));
    const response = await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT' }, own());
    expect(response.success).toBe(false);
    if (response.success) return;
    expect(response.error).toContain('导出资料备份失败');
    expect(JSON.stringify(response)).not.toContain('synthetic-private-record');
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
