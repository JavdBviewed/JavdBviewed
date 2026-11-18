/**
 * @file backgroundCloudSync.ts
 * @description Background：定时 Cloud 同步闹钟 + 消息触发同步
 * @module features/cloudSync
 */
import { loadCloudAutoSyncSettings } from './autoSyncSettings';
import { recoverCloudAuthSession } from './cloudAuthRecovery';
import {
  enqueueStorageItemChange,
  enqueueStorageItemDeletion,
  scheduleEnqueue,
} from './enqueueLocalChange';
import { shouldSuppressCloudStorageChange } from './storageChangeGate';
import { runCloudSyncExclusive, scheduleCloudSyncAfterLocalChange } from './localChangeDebounce';
import { pushSiteSessionsIfEnabled, restoreSiteSessionsIfEnabled } from './siteSessionVault';
import { shouldSyncStorageItemKey } from './storageItemPolicy';
import { replaySettingsSnapshotIfNeeded } from './settingsSnapshotReplay';

export const CLOUD_AUTO_SYNC_ALARM = 'cloud-auto-sync';

// 本地改动防抖触发与互斥同步执行已迁至 localChangeDebounce.ts（1s 内存定时器 +
// 持久 drain 闹钟兜底）；此处 re-export 保持既有调用点/测试的导入路径不变。
export {
  CLOUD_PENDING_DRAIN_ALARM,
  handleCloudPendingDrainAlarm,
  runCloudSyncExclusive,
  scheduleCloudSyncAfterLocalChange,
} from './localChangeDebounce';

/**
 * 会话丢失时用已保存的账号密码恢复；失败不清除配置，等待用户修正后再试。
 * 统一走 recoverCloudAuthSession：带跨上下文锁、退避与失效提示（见 cloudAuthRecovery.ts）。
 */
async function ensureCloudSessionFromSavedCredentials(): Promise<boolean> {
  const result = await recoverCloudAuthSession('ensure-session');
  return result.outcome === 'already-authenticated' || result.outcome === 'recovered';
}

export async function setupCloudAutoSyncAlarm(): Promise<void> {
  try {
    const auto = await loadCloudAutoSyncSettings();
    const loggedIn = await ensureCloudSessionFromSavedCredentials();
    if (!auto.enabled || !loggedIn) {
      try {
        chrome.alarms?.clear?.(CLOUD_AUTO_SYNC_ALARM);
      } catch {
        // ignore
      }
      return;
    }
    const period = Math.max(5, auto.intervalMinutes);
    chrome.alarms.create(CLOUD_AUTO_SYNC_ALARM, {
      delayInMinutes: Math.min(period, 5),
      periodInMinutes: period,
    });
  } catch (e) {
    console.warn('[CloudSync] setup alarm failed', e);
  }
}

export async function handleCloudAutoSyncAlarm(name: string): Promise<boolean> {
  if (name !== CLOUD_AUTO_SYNC_ALARM) return false;
  try {
    if (!await ensureCloudSessionFromSavedCredentials()) return true;
    const auto = await loadCloudAutoSyncSettings();
    if (!auto.enabled) return true;
    // openlist-bidir 增量A：settings 快照到期重播（初始回填缺口自愈，随既有闹钟链路捎带，失败仅 warn 不断同步）
    try {
      await replaySettingsSnapshotIfNeeded();
    } catch (e) {
      console.warn('[CloudSync] settings replay seed failed', e);
    }
    await runCloudSyncExclusive();
    // site-cookie-sync：定时链路随既有自动同步做会话 vault 的随推与下行恢复（门控内零动作，失败仅 warn）
    void pushSiteSessionsIfEnabled('auto-sync');
    void restoreSiteSessionsIfEnabled('auto-sync');
  } catch (e) {
    console.warn('[CloudSync] auto sync failed', e);
  }
  return true;
}

export function registerCloudSyncMessageHandler(): void {
  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse): boolean | void => {
      if (!message || typeof message !== 'object') return false;
      if (message.type === 'CLOUD_SYNC_NOW') {
        runCloudSyncExclusive()
          .then((result) => sendResponse({ success: true, result }))
          .catch((e: unknown) =>
            sendResponse({
              success: false,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        return true;
      }
      if (message.type === 'CLOUD_SYNC_SETUP_ALARM') {
        setupCloudAutoSyncAlarm()
          .then(() => sendResponse({ success: true }))
          .catch((e: unknown) =>
            sendResponse({
              success: false,
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        return true;
      }
      return false;
    });
  } catch {
    // ignore
  }
}

/** storage 变更时刷新闹钟（登录态 / 自动同步开关） */
export function registerCloudSyncStorageListener(): void {
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (
        changes.cloud_sync_session_v1 ||
        changes.cloud_auto_sync_settings_v1 ||
        changes.cloud_sync_settings_v1
      ) {
        void setupCloudAutoSyncAlarm();
      }
      const storageChanges = Object.entries(changes).filter(
        ([key, change]) =>
          shouldSyncStorageItemKey(key) &&
          !shouldSuppressCloudStorageChange(key, change),
      );
      if (storageChanges.length) {
        scheduleEnqueue(async () => {
          for (const [key, change] of storageChanges) {
            if (Object.prototype.hasOwnProperty.call(change, 'newValue')) {
              await enqueueStorageItemChange(key, change.newValue);
            } else {
              await enqueueStorageItemDeletion(key);
            }
          }
          scheduleCloudSyncAfterLocalChange();
        });
      }
    });
  } catch {
    // ignore
  }
}
