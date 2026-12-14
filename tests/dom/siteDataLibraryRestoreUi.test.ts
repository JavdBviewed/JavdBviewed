/**
 * @file siteDataLibraryRestoreUi.test.ts
 * @description 站点数据本地镜像恢复选项：节点、计数、固定合并与勾选传递
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebDAVRestoreOptionsController } from '../../apps/extension/src/dashboard/webdavRestore/restoreOptionsController';
import { WebDAVRestoreWizardController } from '../../apps/extension/src/dashboard/webdavRestore/restoreWizardController';
import { WebDAVRestoreUnifiedExecutorController } from '../../apps/extension/src/dashboard/webdavRestore/restoreUnifiedExecutorController';
import { buildRestoreCategorySelection } from '../../apps/extension/src/dashboard/webdavRestore/restoreExecuteConfirmModel';

const siteDataLibraryFixture = {
  format: 1,
  source: {
    canonicalCloudUrl: 'https://cloud.example.com',
    instanceId: '1',
    accountId: 'acct-1',
    schemaVersion: 1,
    deviceId: 'dev-1',
  },
  partitions: [
    {
      partitionId: 'partition-a',
      records: [{ id: 'r1' }, { id: 'r2' }],
      opaque: [{ id: 'o1' }],
      outbox: [{ status: 'pending' }, { status: 'isolated' }],
      observationSlots: [{ id: 'slot-1' }],
    },
    {
      partitionId: 'partition-b',
      records: [{ id: 'r3' }],
      opaque: [],
      outbox: [],
      observationSlots: [],
    },
  ],
};

function loadRestoreModalHtml(): void {
  document.body.innerHTML = readFileSync(
    resolve(process.cwd(), 'apps/extension/src/dashboard/partials/modals/dashboard-modals.html'),
    'utf8',
  );
}

describe('站点数据本地镜像恢复选项', () => {
  beforeEach(() => {
    loadRestoreModalHtml();
    vi.restoreAllMocks();
  });

  it('渲染弹窗节点、说明与计数，策略固定为合并且没有覆盖可选项', () => {
    const controller = new WebDAVRestoreOptionsController({ logInfo: vi.fn() });
    controller.configureRestoreOptions({ siteDataLibrary: siteDataLibraryFixture });

    const checkbox = document.getElementById('webdavRestoreSiteDataLibrary') as HTMLInputElement | null;
    const container = checkbox?.closest('.form-group-checkbox') as HTMLElement | null;
    const select = document.getElementById('webdavRestoreSiteDataLibraryMode') as HTMLSelectElement | null;
    const label = container?.querySelector('label[for="webdavRestoreSiteDataLibrary"]');
    const small = container?.querySelector('small');

    expect(checkbox).toBeTruthy();
    expect(select).toBeTruthy();
    expect(container).toBeTruthy();
    expect(label?.textContent).toContain('站点数据本地镜像');
    expect(small?.textContent).toContain('含未发送的变更、本地观察记录与回执');
    expect(small?.textContent).toContain('合并写入不覆盖本地已有数据');

    expect(checkbox?.disabled).toBe(false);
    expect(checkbox?.checked).toBe(true);
    expect(container?.classList.contains('available')).toBe(true);
    expect(small?.textContent).toContain('分区 2 · 记录 3 · 其他 1 · 待发 2（隔离 1） · 观察槽 1');

    expect(select?.value).toBe('merge');
    expect(select?.disabled).toBe(false);
    expect(Array.from(select?.options ?? []).map((option) => option.value)).toEqual(['merge']);

    const replaceOption = document.createElement('option');
    replaceOption.value = 'replace';
    replaceOption.textContent = '覆盖';
    select?.appendChild(replaceOption);
    controller.configureRestoreOptions({ siteDataLibrary: siteDataLibraryFixture });
    expect(Array.from(select?.options ?? []).map((option) => option.value)).toEqual(['merge']);
    expect(select?.value).toBe('merge');
  });

  it('旧备份缺段时禁用该段并取消勾选', () => {
    const controller = new WebDAVRestoreOptionsController({ logInfo: vi.fn() });
    controller.configureRestoreOptions({});

    const checkbox = document.getElementById('webdavRestoreSiteDataLibrary') as HTMLInputElement;
    const container = checkbox.closest('.form-group-checkbox') as HTMLElement;

    expect(checkbox.disabled).toBe(true);
    expect(checkbox.checked).toBe(false);
    expect(container.classList.contains('unavailable')).toBe(true);
    expect(container.textContent).toContain('站点数据本地镜像');
  });

  it('勾选状态从弹窗传入恢复选项，并以固定合并模式进入统一恢复请求', async () => {
    const executeRestore = vi.fn();
    const wizard = new WebDAVRestoreWizardController({
      getRestoreModal: () => document.getElementById('webdavRestoreModal') as HTMLElement | null,
      queryInModal: (selector) => document.querySelector(selector),
      updateElement: vi.fn(),
      showElement: vi.fn(),
      configureRestoreOptions: vi.fn(),
      executeRestore,
      showMessage: vi.fn(),
      showSmartRestoreModal: vi.fn(),
      showConfirm: vi.fn(),
      logInfo: vi.fn(),
      getRestoreContext: () => ({ diffResult: null, cloudData: {}, localData: {} }),
      defaultStrategy: 'smart',
    });

    const checkbox = document.getElementById('webdavRestoreSiteDataLibrary') as HTMLInputElement;
    checkbox.checked = false;
    wizard.startWizardRestore();
    expect(executeRestore).toHaveBeenLastCalledWith(expect.objectContaining({
      restoreSiteDataLibrary: false,
    }));

    checkbox.checked = true;
    wizard.startWizardRestore();
    const mergeOptions = executeRestore.mock.calls.at(-1)?.[0];
    expect(mergeOptions).toEqual(expect.objectContaining({
      restoreSiteDataLibrary: true,
      categoryModes: expect.objectContaining({ siteDataLibrary: 'merge' }),
    }));
    expect(buildRestoreCategorySelection({ mergeOptions, restoreMagnetPushLogs: false, restoreMagnets: false }).siteDataLibrary).toBe(true);

    const select = document.getElementById('webdavRestoreSiteDataLibraryMode') as HTMLSelectElement;
    const replaceOption = document.createElement('option');
    replaceOption.value = 'replace';
    replaceOption.textContent = '覆盖';
    select.appendChild(replaceOption);
    select.value = 'replace';

    const sendRuntimeMessage = vi.fn((_message: any, callback: (response: any) => void) => {
      callback({ success: true, summary: { categories: { siteDataLibrary: { mode: 'merge', written: 3 } } } });
    });
    const unified = new WebDAVRestoreUnifiedExecutorController({
      queryInModal: (selector) => document.querySelector(selector),
      getSelectedFile: () => ({ name: 'backup.zip', path: '/backup.zip' }),
      getCloudData: () => ({ siteDataLibrary: siteDataLibraryFixture }),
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
    });

    await unified.executeRestore(mergeOptions);

    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({
        categories: expect.objectContaining({ siteDataLibrary: true }),
        categoryModes: expect.objectContaining({ siteDataLibrary: 'merge' }),
      }),
    }), expect.any(Function));
  });
});
