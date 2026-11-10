/** @file fullBackupSender.test.ts @description 完整备份不会绕过新域的Dashboard集合权限 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { registerWebDAVRouterListener, type WebDAVRouterHandlers } from '../../apps/extension/src/features/webdavSync/background/router';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
function handlers(): WebDAVRouterHandlers {
  return { listFiles: vi.fn(), previewBackup: vi.fn(), performRestoreUnified: vi.fn(), testWebDAVConnection: vi.fn(), testWebDAVConnectionWithConfig: vi.fn(), diagnoseWebDAVConnection: vi.fn(), performUpload: vi.fn(), performUploadToConfig: vi.fn(), performUploadToAllConfigs: vi.fn(), getCurrentWebDAVClientProfile: vi.fn(), listWebDAVClients: vi.fn(), updateCurrentWebDAVDeviceLabel: vi.fn(), updateWebDAVClientDeviceLabel: vi.fn(), collectBackupData: vi.fn(async () => ({ sourceLibrary: sourceBackupFixture() })), downloadBackupFileAsBase64: vi.fn(), applyImportDataDirect: vi.fn(async () => ({ success: true })) };
}
const own = () => ({ id: chrome.runtime.id, url: chrome.runtime.getURL('dashboard/dashboard.html'), frameId: 0 });
it.each(['collect-backup-data', 'restore-from-json', 'WEB_DAV:RESTORE_PREVIEW', 'WEB_DAV:RESTORE_UNIFIED', 'webdav-restore', 'webdav-download-file'])('refuses %s from content pages or nested extension frames before invoking storage/network', type => {
  const io = handlers(); registerWebDAVRouterListener(io);
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0]; if (!listener) throw new Error('listener missing');
  for (const sender of [{ ...own(), url: 'https://www.javbus.com/ABC-001' }, { ...own(), frameId: 1 }, { ...own(), id: 'other' }, { ...own(), url: chrome.runtime.getURL('dashboard/dashboard.html?unexpected') }]) {
    const reply = vi.fn(); listener({ type, jsonData: '{}' }, sender, reply); expect(reply).toHaveBeenCalledWith({ success: false, error: expect.any(String) });
  }
  for (const handler of Object.values(io)) expect(handler).not.toHaveBeenCalled();
});
it('allows a top-level dashboard backup and refuses duplicate root/source fields before apply', async () => {
  const io = handlers(); registerWebDAVRouterListener(io);
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0]; if (!listener) throw new Error('listener missing');
  const response = await new Promise(resolve => listener({ type: 'collect-backup-data' }, own(), resolve));
  expect(response).toMatchObject({ success: true, data: { sourceLibrary: { format: 'javdb-source-library' } } });
  for (const jsonData of ['{"sourceLibrary":null,"sourceLibrary":{}}', JSON.stringify({ sourceLibrary: sourceBackupFixture() }).replace('"status":"want"', '"status":"viewed","status":"want"')]) {
    const reply = vi.fn(); listener({ type: 'restore-from-json', jsonData }, own(), reply); expect(reply).toHaveBeenCalledWith({ success: false, error: expect.any(String) });
  }
  expect(io.applyImportDataDirect).not.toHaveBeenCalled();
});
