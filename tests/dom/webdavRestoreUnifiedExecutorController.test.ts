/**
 * @file webdavRestoreUnifiedExecutorController.test.ts
 * @description WebDAV restore unified executor controller 测试
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebDAVRestoreUnifiedExecutorController } from '../../apps/extension/src/dashboard/webdavRestore/restoreUnifiedExecutorController';

function mountUnifiedRestoreDom(): void {
  document.body.innerHTML = `
    <div id="webdavRestoreModal">
      <input type="checkbox" id="webdavRestoreMagnetPushLogsSimple" checked>
      <input type="checkbox" id="webdavRestoreMagnets">
      <input type="checkbox" id="webdavAutoBackupBeforeRestore" checked>
      <select id="webdavRestoreRecordsMode"><option value="merge" selected>合并</option><option value="replace">覆盖</option></select>
      <select id="webdavRestoreActorRecordsMode"><option value="replace" selected>覆盖</option></select>
      <select id="webdavRestoreMagnetPushLogsModeSimple"><option value="merge" selected>合并</option></select>
    </div>
  `;
}

function createController(overrides: Partial<ConstructorParameters<typeof WebDAVRestoreUnifiedExecutorController>[0]> = {}) {
  const sendRuntimeMessage = vi.fn((message: any, callback: (response: any) => void) => {
    callback({
      success: true,
      summary: {
        categories: {
          viewed: { replaced: true, written: 2 },
        },
      },
    });
  });
  const options = {
    queryInModal: (selector: string) => document.querySelector(selector),
    getSelectedFile: () => ({ name: 'javdb-extension-backup-2026-06-01.zip', path: '/backup.zip' }),
    getCloudData: () => ({ data: { 'AAA-001': {} } }),
    requireAuthIfRestricted: vi.fn(async () => true),
    showConfirm: vi.fn(async () => true),
    showMessage: vi.fn(),
    showRestoreProgress: vi.fn(),
    bindRestoreProgressListener: vi.fn(() => () => undefined),
    updateRestoreProgress: vi.fn(),
    showRestoreResults: vi.fn(),
    clearProgressTimer: vi.fn(),
    sendRuntimeMessage,
    logInfo: vi.fn(),
    logError: vi.fn(),
    ...overrides,
  };

  return {
    controller: new WebDAVRestoreUnifiedExecutorController(options),
    options,
  };
}

describe('WebDAV restore unified executor controller', () => {
  beforeEach(() => {
    mountUnifiedRestoreDom();
    vi.restoreAllMocks();
  });

  it('authenticates, confirms, runs unified restore, and shows results', async () => {
    const { controller, options } = createController();

    await controller.executeRestore({
      strategy: 'smart',
      restoreSettings: true,
      restoreRecords: true,
      restoreUserProfile: false,
      restoreActorRecords: true,
      restoreLogs: false,
      restoreMagnetPushLogs: false,
      restoreImportStats: true,
      restoreNewWorks: true,
    });

    expect(options.requireAuthIfRestricted).toHaveBeenCalledWith('webdav-sync', expect.any(Function), {
      title: '需要密码验证',
      message: '恢复云端备份将修改本地数据，请先完成密码验证。',
    });
    expect(options.showConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '⚠️ 确认恢复策略',
      confirmText: '确定恢复',
      cancelText: '取消',
      type: 'danger',
      isHtml: true,
    }));
    expect(options.showConfirm.mock.calls[0][0].message).toContain('扩展设置');
    expect(options.showConfirm.mock.calls[0][0].message).toContain('观看记录');
    expect(options.showConfirm.mock.calls[0][0].message).toContain('清单 / 系列 / 番号');
    expect(options.showConfirm.mock.calls[0][0].message).toContain('磁力推送日志');
    expect(options.showConfirm.mock.calls[0][0].message).toContain('合并');
    expect(options.showConfirm.mock.calls[0][0].message).toContain('覆盖');
    expect(options.showRestoreProgress).toHaveBeenCalledTimes(1);
    const restoreTaskId = options.showRestoreProgress.mock.calls[0][0];
    expect(restoreTaskId).toMatch(/^webdav-restore-/);
    expect(options.bindRestoreProgressListener).toHaveBeenCalledWith(restoreTaskId);
    expect(options.sendRuntimeMessage).toHaveBeenCalledWith({
      type: 'WEB_DAV:RESTORE_UNIFIED',
      filename: '/backup.zip',
      restoreTaskId,
      options: {
        categories: {
          settings: true,
          userProfile: false,
          viewed: true,
          actors: true,
          newWorks: true,
          lists: true,
          sourceLibrary: true,
          siteDataLibrary: true,
          logs: false,
          magnetPushLogs: true,
          importStats: true,
          magnets: false,
        },
        categoryModes: {
          settings: 'replace',
          userProfile: 'skip',
          viewed: 'merge',
          actors: 'replace',
          newWorks: 'merge',
          lists: 'merge',
          sourceLibrary: 'merge',
          siteDataLibrary: 'merge',
          logs: 'skip',
          magnetPushLogs: 'merge',
          importStats: 'replace',
          magnets: 'skip',
        },
        autoBackupBeforeRestore: true,
      },
    }, expect.any(Function));
    expect(options.clearProgressTimer).toHaveBeenCalledTimes(1);
    expect(options.showRestoreResults).toHaveBeenCalledWith(
      { categories: { viewed: { replaced: true, written: 2 } } },
      { data: { 'AAA-001': {} } },
    );
  });

  it('stops when authentication is cancelled', async () => {
    const { controller, options } = createController({
      requireAuthIfRestricted: vi.fn(async () => false),
    });

    await controller.executeRestore({
      strategy: 'smart',
      restoreSettings: true,
      restoreRecords: true,
      restoreUserProfile: true,
      restoreActorRecords: true,
      restoreLogs: false,
      restoreImportStats: false,
    });

    expect(options.showMessage).toHaveBeenCalledWith('已取消：未通过密码验证', 'warn');
    expect(options.showConfirm).not.toHaveBeenCalled();
    expect(options.sendRuntimeMessage).not.toHaveBeenCalled();
  });

  it('clears progress and reports error when unified restore fails', async () => {
    const unbind = vi.fn();
    const { controller, options } = createController({
      bindRestoreProgressListener: vi.fn(() => unbind),
      sendRuntimeMessage: vi.fn((_message, callback) => {
        callback({ success: false, error: 'restore failed' });
      }),
    });

    await controller.executeRestore({
      strategy: 'smart',
      restoreSettings: true,
      restoreRecords: true,
      restoreUserProfile: true,
      restoreActorRecords: true,
      restoreLogs: false,
      restoreImportStats: false,
    });

    expect(options.clearProgressTimer).toHaveBeenCalledTimes(1);
    expect(unbind).toHaveBeenCalledTimes(1);
    expect(options.logError).toHaveBeenCalledWith('恢复操作失败', { error: 'restore failed' });
    expect(options.showMessage).toHaveBeenCalledWith('恢复失败: restore failed', 'error');
  });
  it('shows completed categories when source import fails after old records were restored', async () => {
    const summary = { categories: { viewed: { written: 1, mode: 'merge' }, sourceLibrary: { reason: 'error', error: '来源资料导入失败' } } };
    const { controller, options } = createController({ sendRuntimeMessage: vi.fn((_message, callback) => callback({ success: false, error: '来源资料导入失败', summary })) });
    await controller.executeRestore({ strategy: 'smart', restoreSettings: false, restoreRecords: true, restoreUserProfile: false, restoreActorRecords: false, restoreLogs: false, restoreImportStats: false });
    expect(options.showRestoreResults).toHaveBeenCalledWith(summary, { data: { 'AAA-001': {} } });
    expect(options.showMessage).toHaveBeenCalledWith('恢复失败: 来源资料导入失败', 'error');
  });

});
