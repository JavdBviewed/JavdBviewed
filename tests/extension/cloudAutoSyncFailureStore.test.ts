/**
 * @file cloudAutoSyncFailureStore.test.ts
 * @description 自动同步失败落盘留痕（A）：记录/脱敏/清除/读取，且禁止写入云响应正文
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, resetChromeMock } from '../setup/chrome';

const persistentLogQueue = vi.hoisted(() => ({
  enqueuePersistentLog: vi.fn(),
}));

vi.mock('../../apps/extension/src/platform/logging/persistentLogQueue', () => persistentLogQueue);

const KEY = 'cloud_auto_sync_last_failure_v1';

async function loadStore() {
  return import('../../apps/extension/src/features/cloudSync/autoSyncFailureStore');
}

describe('cloudAutoSyncFailureStore', () => {
  beforeEach(() => {
    resetChromeMock();
    vi.clearAllMocks();
  });

  it('records last auto-sync failure with redacted message', async () => {
    const store = await loadStore();
    const err = Object.assign(new Error('sync failed for ABP-123 at 番号 storage_item'), {
      name: 'SyncHttpError',
      status: 403,
      body: { leaked: 'must-not-be-persisted' },
    });
    await store.recordCloudAutoSyncFailure(err);

    const snapshot = getChromeStorageSnapshot();
    const record = snapshot[KEY] as { at: number; code: string; message: string };
    expect(record).toBeTruthy();
    expect(typeof record.at).toBe('number');
    expect(record.code).toContain('403');
    expect(record.message).not.toContain('ABP-123');
    expect(JSON.stringify(record)).not.toContain('must-not-be-persisted');
    expect(record.message.length).toBeLessThanOrEqual(300);
  });

  it('falls back to AUTO_SYNC code without status', async () => {
    const store = await loadStore();
    await store.recordCloudAutoSyncFailure(new Error('boom'));
    const record = getChromeStorageSnapshot()[KEY];
    expect(record.code).toBe('AUTO_SYNC');
  });

  it('writes persistent log entry with redacted message', async () => {
    const store = await loadStore();
    await store.recordCloudAutoSyncFailure(new Error('pull failed for ABP-999'));
    expect(persistentLogQueue.enqueuePersistentLog).toHaveBeenCalledTimes(1);
    const entry = persistentLogQueue.enqueuePersistentLog.mock.calls[0][0];
    expect(entry.level).toBe('ERROR');
    expect(entry.message).not.toContain('ABP-999');
  });

  it('clear removes the record; load returns null after clear', async () => {
    const store = await loadStore();
    await store.writeCloudAutoSyncFailure({ code: 'AUTH', message: '凭据已失效' });
    expect(getChromeStorageSnapshot()[KEY]).toBeTruthy();
    await store.clearCloudAutoSyncFailure();
    expect(getChromeStorageSnapshot()[KEY]).toBeUndefined();
    expect(await store.loadCloudAutoSyncFailure()).toBeNull();
  });

  it('load returns null for garbage payload', async () => {
    const store = await loadStore();
    const { setChromeStorage } = await import('../setup/chrome');
    setChromeStorage({ [KEY]: 'not-an-object' });
    expect(await store.loadCloudAutoSyncFailure()).toBeNull();
    setChromeStorage({ [KEY]: { at: 'x', code: 'HTTP 500' } });
    expect(await store.loadCloudAutoSyncFailure()).toBeNull();
  });
});
