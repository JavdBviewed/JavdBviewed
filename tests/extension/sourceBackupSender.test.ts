/** @file sourceBackupSender.test.ts @description 备份入口授权与错误不泄漏正文 @module tests/extension */
import { beforeEach, expect, it, vi } from 'vitest';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
const store = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../apps/extension/src/platform/storage/sourceBackupStore', () => ({ readSourceLibraryBackup: store.read, importSourceLibraryBackup: store.write }));
import { handleSourceBackup } from '../../apps/extension/src/apps/background/sourceBackupHandler';
const own = () => ({ id: chrome.runtime.id, frameId: 0, url: chrome.runtime.getURL('dashboard/dashboard.html') });
beforeEach(() => { store.read.mockResolvedValue(sourceBackupFixture()); store.write.mockResolvedValue({ addedStates: 1, keptStates: 0, addedSources: 1, keptSources: 0, addedObservations: 2 }); });
it.each([{ frameId: 1 }, { id: 'other-extension' }, { url: 'https://www.javbus.com/ABC-001' }, { url: 'https://invalid.example' }, { origin: 'https://invalid.example' }])('refuses another caller before touching storage: %o', async change => {
  expect((await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT' }, { ...own(), ...change })).success).toBe(false);
  expect(store.read).not.toHaveBeenCalled();
});
it('exports and imports only complete validated snapshots', async () => {
  const exported = await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT' }, own());
  expect(exported).toMatchObject({ success: true }); if (!exported.success || !('text' in exported)) throw new Error('missing text');
  expect(JSON.parse(exported.text)).toEqual(sourceBackupFixture());
  expect((await handleSourceBackup({ type: 'SOURCE_BACKUP:IMPORT', text: exported.text }, own())).success).toBe(true);
  expect(store.write).toHaveBeenCalledWith(sourceBackupFixture());
});
it('rejects extra request fields and corrupt histories without reading or writing', async () => {
  expect((await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT', secret: 'synthetic' }, own())).success).toBe(false);
  const bad = sourceBackupFixture(); bad.sourceObservations = [];
  expect((await handleSourceBackup({ type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(bad) }, own())).success).toBe(false);
  expect(store.read).not.toHaveBeenCalled(); expect(store.write).not.toHaveBeenCalled();
});
it('does not return a false empty backup or expose database exception content', async () => {
  store.read.mockRejectedValue(new Error('synthetic-private-record'));
  const result = await handleSourceBackup({ type: 'SOURCE_BACKUP:EXPORT' }, own());
  expect(result.success).toBe(false); expect(JSON.stringify(result)).not.toContain('synthetic-private-record');
});
