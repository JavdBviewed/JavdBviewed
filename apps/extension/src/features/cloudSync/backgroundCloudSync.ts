/**
 * @file backgroundCloudSync.ts
 * @description Background：定时 Cloud 同步闹钟 + 消息触发同步
 * @module features/cloudSync
 */
import { loadCloudAutoSyncSettings } from './autoSyncSettings';
import { recoverCloudAuthSession } from './cloudAuthRecovery';
import {
  clearCloudAutoSyncFailure,
  recordCloudAutoSyncFailure,
  writeCloudAutoSyncFailure,
} from './autoSyncFailureStore';
import {
  enqueueStorageItemChange,
  enqueueStorageItemDeletion,
  scheduleEnqueue,
} from './enqueueLocalChange';
import { shouldSuppressCloudStorageChange } from './storageChangeGate';
import { runCloudSyncExclusive, scheduleCloudSyncAfterLocalChange } from './localChangeDebounce';
import { isStarving, loadStarvationSnapshot } from './syncStarvationWatch';
import { pushSiteSessionsIfEnabled, restoreSiteSessionsIfEnabled } from './siteSessionVault';
import { shouldSyncStorageItemKey } from './storageItemPolicy';
import { replaySettingsSnapshotIfNeeded } from './settingsSnapshotReplay';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';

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
    recordLogCenter('WARN', '[SYNC] 云同步定时任务创建失败', { error: describeLogError(e) });
  }
}

export async function handleCloudAutoSyncAlarm(name: string): Promise<boolean> {
  if (name !== CLOUD_AUTO_SYNC_ALARM) return false;
  try {
    const session = await recoverCloudAuthSession('ensure-session');
    if (session.outcome === 'credentials-invalid') {
      // 403/改密类断链：落盘留痕（成功前不会清除），面板警示「密码可能已变更」
      await writeCloudAutoSyncFailure({
        code: 'AUTH',
        message: '云凭据无效或密码已变更，自动同步已停止，请重新登录',
      });
      return true;
    }
    if (session.outcome === 'identity-changed') {
      // vault 身份变更会无限期挡住自动同步，必须落盘留痕（固定文案，不带 detail/番号）
      await writeCloudAutoSyncFailure({
        code: 'IDENTITY',
        message: '云会话身份已变更，自动同步已停止，请重新登录',
      });
      return true;
    }
    if (session.outcome === 'network-error') {
      // 瞬态退避：面板可见（下次成功即清除），但不按闹钟节奏灌日志中心 ERROR
      await writeCloudAutoSyncFailure(
        { code: 'NETWORK', message: 'Cloud 服务暂不可达，本次自动同步跳过，稍后自动重试' },
        { logToCenter: false },
      );
      return true;
    }
    if (session.outcome !== 'already-authenticated' && session.outcome !== 'recovered') return true;
    const auto = await loadCloudAutoSyncSettings();
    if (!auto.enabled) return true;
    // openlist-bidir 增量A：settings 快照到期重播（初始回填缺口自愈，随既有闹钟链路捎带，失败仅 warn 不断同步）
    try {
      await replaySettingsSnapshotIfNeeded();
    } catch (e) {
      recordLogCenter('WARN', '[SYNC] 云端设置快照补种失败', { error: describeLogError(e) });
    }
    await runCloudSyncExclusive();
    // 闹钟成功链路自清最近失败留痕（runCloudSyncNow 内部收口另覆盖手动/排空链路，双保险幂等）
    await clearCloudAutoSyncFailure();
    // 停摆看护越线：链路无异常但已长时间零更新，落一条可见失败（不灌日志中心，避免闹钟噪声）
    const starving = await loadStarvationSnapshot();
    if (isStarving(starving)) {
      await writeCloudAutoSyncFailure(
        {
          code: 'STARVED',
          message: `已连续 ${starving.stalledRounds} 轮自动同步没有任何更新，本机可能缺少云端历史条目，可在云同步设置里手动归零游标重拉`,
        },
        { logToCenter: false },
      );
    }
    // site-cookie-sync：定时链路随既有自动同步做会话 vault 的随推与下行恢复（门控内零动作，失败仅 warn）
    void pushSiteSessionsIfEnabled('auto-sync');
    void restoreSiteSessionsIfEnabled('auto-sync');
  } catch (e) {
    // SW 内 console.warn 不可见且不入日志中心；失败必须落盘 + 投递持久日志，供面板与日志中心追溯
    await recordCloudAutoSyncFailure(e);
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
          .catch((e: unknown) => {
            recordLogCenter('ERROR', '[SYNC] 手动云同步失败', { error: describeLogError(e) });
            sendResponse({
              success: false,
              error: e instanceof Error ? e.message : String(e),
            });
          });
        return true;
      }
      if (message.type === 'CLOUD_SYNC_SETUP_ALARM') {
        setupCloudAutoSyncAlarm()
          .then(() => sendResponse({ success: true }))
          .catch((e: unknown) => {
            recordLogCenter('WARN', '[SYNC] 云同步定时任务设置失败', { error: describeLogError(e) });
            sendResponse({
              success: false,
              error: e instanceof Error ? e.message : String(e),
            });
          });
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
