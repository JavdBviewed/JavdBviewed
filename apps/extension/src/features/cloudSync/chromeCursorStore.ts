/**
 * @file chromeCursorStore.ts
 * @description Cloud 同步游标持久化（本机 local-only）
 * @module features/cloudSync
 */
import type { CursorStore } from '@javdb/sync-client';
import type { SyncCursorMap } from '@javdb/sync-protocol';

export const CLOUD_CURSORS_STORAGE_KEY = 'cloud_sync_cursors_v1';

export function createChromeCursorStore(): CursorStore {
  return {
    async get() {
      return new Promise((resolve) => {
        try {
          chrome.storage.local.get([CLOUD_CURSORS_STORAGE_KEY], (res) => {
            const v = res?.[CLOUD_CURSORS_STORAGE_KEY];
            resolve(v && typeof v === 'object' ? (v as SyncCursorMap) : {});
          });
        } catch {
          resolve({});
        }
      });
    },
    async set(cursors) {
      return new Promise((resolve) => {
        try {
          chrome.storage.local.set({ [CLOUD_CURSORS_STORAGE_KEY]: cursors }, () => resolve());
        } catch {
          resolve();
        }
      });
    },
  };
}

/**
 * 显式清空全部类型同步游标（配合全量重拉使用）。
 * 删除游标键后下一次同步按 0 处理游标，Cloud 将重新下发全部历史条目；
 * 仅限用户手动触发的恢复入口调用，严禁进入任何自动/定时链路。
 */
export async function clearCloudSyncCursors(): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.remove([CLOUD_CURSORS_STORAGE_KEY], () => resolve());
    });
  } catch {
    // ignore storage unavailability
  }
}
