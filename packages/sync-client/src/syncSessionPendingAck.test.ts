import { describe, expect, it, vi } from 'vitest';
import type { SyncEntity } from '@javdb/sync-protocol';
import { createSyncEngine, createMemoryCursorStore, type LocalEntityStore } from './syncEngine';

const KEY = 'storage_item\0settings';

function keyOf(entity: SyncEntity): string {
  return `${entity.type}\0${entity.id}`;
}

function settingsEntity(updatedAt: number, url: string): SyncEntity {
  return {
    type: 'storage_item',
    id: 'settings',
    updatedAt,
    revision: 1,
    payload: { key: 'settings', value: { webdav: { url } } },
  };
}

describe('syncSession pending acknowledgement', () => {
  it('apply 期间新补入的同 key 设置修复实体，不被本轮旧版本的 merged 回执清掉', async () => {
    const sent = settingsEntity(100, 'https://old-pushed.example');
    const serverEcho = settingsEntity(100, 'https://old-merged.example');
    const newerRepair = settingsEntity(200, 'https://newer-local.example');
    let pending: SyncEntity[] = [sent];
    const cleared: Array<Array<{ type: string; id: string; sent?: SyncEntity }>> = [];
    const local: LocalEntityStore = {
      listAll: async () => [],
      listPending: async () => [...pending],
      applyRemote: async () => {
        // 模拟 applyOne 合并发现本机字段较新后 enqueueSettingsRepairFromPull：
        // 此时 syncEngine 还没执行 clearPending(done)。
        pending = [newerRepair];
      },
      clearPending: async (keys) => {
        cleared.push(keys);
        const acknowledged = new Map(keys.map((key) => [`${key.type}\0${key.id}`, key]));
        pending = pending.filter((entity) => {
          const ack = acknowledged.get(keyOf(entity));
          if (!ack) return true;
          if (!ack.sent) return false;
          return JSON.stringify(entity) !== JSON.stringify(ack.sent);
        });
      },
    };
    const session = vi.fn(async () => ({
      protocolVersion: 1 as const,
      apply: [serverEcho],
      results: [{ id: 'settings', type: 'storage_item', status: 'merged' as const, entity: serverEcho }],
      stats: {
        uploaded: 1, downloaded: 1, merged: 1, rejected: 0,
        byType: { storage_item: 1 }, uploadedByType: { storage_item: 1 },
        downloadedByType: { storage_item: 1 }, rejectedByType: {},
      },
      code: 'SYNC_OK' as const,
      message: 'ok',
      cursors: { storage_item: 9 },
    }));
    const engine = createSyncEngine({
      api: { session } as any,
      local,
      cursors: createMemoryCursorStore(),
    });

    await engine.syncSession('device-A');

    expect(cleared).toHaveLength(1);
    expect(cleared[0][0].sent).toBe(sent);
    expect(pending).toEqual([newerRepair]);
    expect(new Set(pending.map(keyOf))).toEqual(new Set([KEY]));
  });
});
