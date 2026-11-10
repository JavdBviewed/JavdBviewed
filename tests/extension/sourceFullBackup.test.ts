/** @file sourceFullBackup.test.ts @description 完整备份的新域保护与旧入口兼容 @module tests/extension */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { setChromeStorage } from '../setup/chrome';
const io = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), init: vi.fn() }));
vi.mock('../../apps/extension/src/platform/storage/sourceBackupStore', () => ({ readSourceLibraryBackup: io.read, importSourceLibraryBackup: io.write }));
vi.mock('../../apps/extension/src/platform/storage/indexedDb', () => ({ initDB: io.init, logsGetAll: async () => [], magnetPushLogsGetAll: async () => [] }));
vi.mock('../../apps/extension/src/features/webdavSync/application/clientIdentity', () => ({ ensureWebDAVClientIdentity: async () => ({}) }));
import { collectBackupData, filterBackupSnapshotByRange, resolveBackupRange } from '../../apps/extension/src/features/webdavSync/application/backupCollector';
import { applyImportDataDirect } from '../../apps/extension/src/features/webdavSync/application/restoreService';
import { parseBackupFromUrl, buildBackupPreview } from '../../apps/extension/src/features/webdavSync/application/restorePreview';
afterEach(() => vi.unstubAllGlobals());
const onlySources = { categories: { settings: false, userProfile: false, viewed: false, actors: false, newWorks: false, lists: false, magnets: false, logs: false, magnetPushLogs: false, importStats: false, sourceLibrary: true } };
beforeEach(() => {
  io.read.mockReset().mockResolvedValue(sourceBackupFixture()); io.write.mockReset().mockResolvedValue({ addedStates: 1, keptStates: 0, addedSources: 1, keptSources: 0, addedObservations: 2 });
  io.init.mockReset().mockResolvedValue({ getAll: async () => [], objectStoreNames: { contains: () => false } });
  setChromeStorage({ settings: { webdav: { backupRange: {} } } });
});
it('includes validated source history and state in complete snapshots and derived counts', async () => {
  const backup = await collectBackupData();
  expect(backup.sourceLibrary).toEqual(sourceBackupFixture());
  expect(buildBackupPreview(backup).counts.sourceLibrary).toBe(1);
});
it('omits the source domain without opening it when core backup is disabled', async () => {
  setChromeStorage({ settings: { webdav: { backupRange: { coreData: false } } } });
  const backup = await collectBackupData(); expect(backup).not.toHaveProperty('sourceLibrary'); expect(io.read).not.toHaveBeenCalled();
  expect(filterBackupSnapshotByRange({ sourceLibrary: sourceBackupFixture() }, resolveBackupRange({ coreData: false }))).not.toHaveProperty('sourceLibrary');
});
it('does not publish an apparently complete backup after source reads fail or history is corrupt', async () => {
  io.read.mockRejectedValueOnce(new Error('synthetic IO failure')); await expect(collectBackupData()).rejects.toThrow();
  io.read.mockResolvedValueOnce({ ...sourceBackupFixture(), sourceObservations: [] }); await expect(collectBackupData()).rejects.toThrow();
});
it('restores source data through the selected category and reports actual additive counts', async () => {
  const result = await applyImportDataDirect({ sourceLibrary: sourceBackupFixture() }, onlySources);
  expect(result).toMatchObject({ success: true, summary: { categories: { sourceLibrary: { mode: 'merge', addedStates: 1, addedSources: 1, addedObservations: 2 } } } });
  expect(io.write).toHaveBeenCalledWith(sourceBackupFixture());
});
it('rejects invalid source history before opening old storage or applying any category', async () => {
  const result = await applyImportDataDirect({ settings: { theme: 'dark' }, sourceLibrary: { ...sourceBackupFixture(), sourceObservations: [] } });
  expect(result.success).toBe(false); expect(io.init).not.toHaveBeenCalled(); expect(io.write).not.toHaveBeenCalled();
});
it('never treats an old backup or an explicitly skipped category as empty replacement', async () => {
  const missing = await applyImportDataDirect({}, onlySources);
  expect(missing).toMatchObject({ success: true, summary: { categories: { sourceLibrary: { reason: 'missing' } } } });
  await applyImportDataDirect({ sourceLibrary: sourceBackupFixture() }, { categories: { ...onlySources.categories, sourceLibrary: false } });
  expect(io.write).not.toHaveBeenCalled();
});
it('refuses destructive source replacement rather than silently translating the requested strategy', async () => {
  const result = await applyImportDataDirect({ sourceLibrary: sourceBackupFixture() }, { ...onlySources, categoryModes: { sourceLibrary: 'replace' } });
  expect(result.success).toBe(false); expect(io.init).not.toHaveBeenCalled(); expect(io.write).not.toHaveBeenCalled();
});
it('reports source write failure and permits a later retry', async () => {
  io.write.mockRejectedValueOnce(new Error('synthetic transaction failure'));
  expect((await applyImportDataDirect({ sourceLibrary: sourceBackupFixture() }, onlySources)).success).toBe(false);
  expect((await applyImportDataDirect({ sourceLibrary: sourceBackupFixture() }, onlySources)).success).toBe(true);
});
it('keeps source duplicate fields and rounded integer spellings from disappearing in download parsing', async () => {
  const original = JSON.stringify({ version: '2.1', sourceLibrary: sourceBackupFixture() });
  for (const text of [original.replace('"status":"want"', '"status":"viewed","status":"want"'), original.replace('"bindingRevision":1', '"bindingRevision":1.00000000000000001')]) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(text).buffer, text: async () => text })));
    await expect(parseBackupFromUrl('https://backup.example/data.json', { username: '', password: '' })).rejects.toThrow();
  }
  vi.unstubAllGlobals();
});
it('accepts old full backups with decimal versions and arbitrary legacy numeric key fields', async () => {
  const text = '{"version":2.1,"idb":{"logs":[{"key":1.5,"revision":2.5}]}}';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode(text).buffer, text: async () => text })));
  expect(await parseBackupFromUrl('https://backup.example/data.json', { username: '', password: '' })).toEqual(JSON.parse(text));
  vi.unstubAllGlobals();
});

it('reads valid empty source data as a successful no-op, not an overwrite', async () => {
  const empty = { format: 'javdb-source-library', version: 1, exportedAt: 0, movieStates: [], sourceHeads: [], sourceObservations: [] };
  io.write.mockResolvedValueOnce({ addedStates: 0, keptStates: 0, addedSources: 0, keptSources: 0, addedObservations: 0 });
  expect(await applyImportDataDirect({ sourceLibrary: empty }, onlySources)).toMatchObject({ success: true, summary: { categories: { sourceLibrary: { written: 0 } } } });
  expect(io.write).toHaveBeenCalledWith(empty);
});
