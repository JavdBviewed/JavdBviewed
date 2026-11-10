/** @file sourceFullBackupUi.test.ts @description 完整备份界面明确保留新域状态 @module tests/dom */
import { expect, it, vi } from 'vitest';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
import { showMessage } from '../../apps/extension/src/dashboard/ui/toast';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { buildImportRestoreRequest, showImportModal, applyImportedData } from '../../apps/extension/src/dashboard/import';
import { buildRestoreOptionViewModels } from '../../apps/extension/src/dashboard/webdavRestore/restoreOptionsModel';
import { buildRestoreCategorySelection, buildRestoreCategoryModes, buildRestoreExecuteConfirmHtml } from '../../apps/extension/src/dashboard/webdavRestore/restoreExecuteConfirmModel';
import { buildRestoreResultItems, buildRestoreResultsHtml } from '../../apps/extension/src/dashboard/webdavRestore/restoreResultsModel';
const confirmation = vi.hoisted(() => vi.fn(async () => false));
vi.mock('../../apps/extension/src/dashboard/components/confirmModal', () => ({ showConfirm: confirmation }));
vi.mock('../../apps/extension/src/dashboard/logger', () => ({ logAsync: vi.fn() }));
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: vi.fn() }));
vi.mock('../../apps/extension/src/dashboard/ui/toast', () => ({ showMessage: vi.fn() }));
it('selects source data for all/data imports but excludes settings-only and never requests source replacement', () => {
  expect(buildImportRestoreRequest({}, 'all', 'overwrite')).toMatchObject({ categories: { sourceLibrary: true }, categoryModes: { sourceLibrary: 'merge', viewed: 'replace' } });
  expect(buildImportRestoreRequest({}, 'data', 'merge').categories.sourceLibrary).toBe(true);
  expect(buildImportRestoreRequest({}, 'settings', 'merge').categories.sourceLibrary).toBe(false);
});
it('shows exact source counts and makes old missing backups unavailable', () => {
  expect(buildRestoreOptionViewModels({ sourceLibrary: sourceBackupFixture() }).find(v => v.dataKey === 'sourceLibrary')).toMatchObject({ checked: true, disabled: false, statsText: '状态 1 · 来源 1 · 历史 2 · 订阅 0 · 发现 0' });
  expect(buildRestoreOptionViewModels({}).find(v => v.dataKey === 'sourceLibrary')).toMatchObject({ checked: false, disabled: true });
});
it('honors the source checkbox and explains additive restore at confirmation', () => {
  const input = { mergeOptions: { restoreRecords: true, restoreSourceLibrary: false }, restoreMagnetPushLogs: false, restoreMagnets: false };
  expect(buildRestoreCategorySelection(input).sourceLibrary).toBe(false);
  const selected = { ...input, mergeOptions: { ...input.mergeOptions, restoreSourceLibrary: true } };
  const categories = buildRestoreCategorySelection(selected); const categoryModes = buildRestoreCategoryModes({ ...selected, explicitModes: { sourceLibrary: 'replace' } });
  expect(categoryModes.sourceLibrary).toBe('merge');
  const html = buildRestoreExecuteConfirmHtml({ categories, categoryModes, autoBackupBeforeRestore: false });
  expect(html).toContain('保留当前'); expect(html).toContain('来源资料、收藏与订阅发现：<strong>补充缺失</strong>');
});
it('does not open a local import confirmation for a duplicated source state field', () => {
  confirmation.mockClear();
  showImportModal(JSON.stringify({ sourceLibrary: sourceBackupFixture() }).replace('"status":"want"', '"status":"viewed","status":"want"'));
  expect(confirmation).not.toHaveBeenCalled();
});
it('reports source additions and retained decisions separately', () => {
  const item = buildRestoreResultItems({ categories: { sourceLibrary: { mode: 'merge', addedStates: 1, keptStates: 2, addedSources: 3, keptSources: 4, addedObservations: 5 } } }, {}).find(v => v.key === 'sourceLibrary');
  expect(item?.details.join(' ')).toContain('状态新增 1 / 保留 2');
  expect(item?.details.join(' ')).toContain('来源新增 3 / 保留 4');
});

it('does not label a partially failed restore as complete', () => {
  const rows = buildRestoreResultItems({ categories: { viewed: { written: 1, mode: 'merge' }, sourceLibrary: { reason: 'error', error: '来源资料写入失败' } } }, {});
  const html = buildRestoreResultsHtml(rows);
  expect(html).toContain('部分恢复失败'); expect(html).not.toContain('> 恢复完成<');
  expect(html).toContain('来源资料写入失败');
});

it('local import reports completed categories when the later source transaction fails', async () => {
  vi.mocked(sendRuntimeMessage).mockResolvedValueOnce({ success: false, error: '来源资料导入失败', summary: { categories: { viewed: { written: 1, mode: 'merge' }, sourceLibrary: { reason: 'error', error: '来源资料导入失败' } } } });
  await applyImportedData('{}');
  expect(vi.mocked(showMessage).mock.calls.at(-1)?.[0]).toContain('已完成：观看记录');
});
