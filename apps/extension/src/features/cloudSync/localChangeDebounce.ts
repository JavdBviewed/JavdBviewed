/**
 * @file localChangeDebounce.ts
 * @description 本地改动入队后的同步触发：1s 内存防抖 + 持久 drain 闹钟兜底（MV3 SW 休眠不丢触发）
 * @module features/cloudSync
 *
 * 背景（11-17 incremental-sync 审计）：
 * - 原实现只有模块内存 setTimeout：SW 在 1s 窗口内被终止时，pending 队列虽已持久化
 *   （chrome.storage.local），但「立即上行」的触发随 SW 一起丢失，改动要等下一个周期闹钟。
 * - 现在每次入队触发都同时创建一个同名一次性闹钟（chrome.alarms 持久化、同名自动合并）：
 *   内存定时器丢失时最迟 1 分钟后补发；若正常链路已清空 pending，则零请求收尾（不放大请求）。
 * - 依赖面刻意保持最小（防抖模块被 enqueueLocalChange 动态引入，避免与
 *   backgroundCloudSync → enqueueLocalChange 形成静态环）。
 */
import { loadCloudAutoSyncSettings } from './autoSyncSettings';
import { recoverCloudAuthSession } from './cloudAuthRecovery';
import { listCloudPending } from './chromePendingStore';
import { runCloudSyncNow } from './runCloudSyncNow';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';

/** 入队持久兜底补发闹钟名（一次性、同名合并，最迟 1 分钟后触发） */
export const CLOUD_PENDING_DRAIN_ALARM = 'cloud-pending-drain';

/** 本地改动合并窗口：窗口内的多次入队只触发一次同步 */
const LOCAL_CHANGE_SYNC_DEBOUNCE_MS = 1_000;

let syncInFlight: Promise<unknown> | null = null;
let localChangeSyncTimer: ReturnType<typeof setTimeout> | null = null;

/** 会话丢失时用已保存的账号密码恢复；失败不清除配置，等待用户修正后再试。 */
async function ensureCloudSessionFromSavedCredentials(): Promise<boolean> {
  const result = await recoverCloudAuthSession('ensure-session');
  return result.outcome === 'already-authenticated' || result.outcome === 'recovered';
}

/** 门控执行一次同步：自动同步关闭或会话不可恢复时静默跳过（与迁移前行为一致）。 */
async function runSyncIfEnabled(): Promise<void> {
  const auto = await loadCloudAutoSyncSettings();
  if (!auto.enabled || !await ensureCloudSessionFromSavedCredentials()) return;
  await runCloudSyncExclusive();
}

/**
 * 合并短时间内的本地改动；入队完成后立即同步，不必等待下一个周期闹钟。
 * 同时创建持久 drain 闹钟兜底（SW 被终止、内存定时器丢失时由 alarmRouter 补发）。
 */
export function scheduleCloudSyncAfterLocalChange(): void {
  try {
    chrome.alarms?.create?.(CLOUD_PENDING_DRAIN_ALARM, { delayInMinutes: 1 });
  } catch {
    // alarms 不可用（异常环境/单测桩缺失）不影响内存定时器主路径。
  }
  if (localChangeSyncTimer) clearTimeout(localChangeSyncTimer);
  localChangeSyncTimer = setTimeout(() => {
    localChangeSyncTimer = null;
    void runSyncIfEnabled().catch((e) => {
      recordLogCenter('ERROR', '[SYNC] 本地改动触发云同步失败', { error: describeLogError(e) });
    });
  }, LOCAL_CHANGE_SYNC_DEBOUNCE_MS);
}

/**
 * drain 闹钟回调（alarmRouter 路由）：SW 从休眠中醒来后补发内存定时器丢掉的同步。
 * - 内存定时器仍在排程 → 正常链路即将执行，直接消费闹钟避免重复触发。
 * - pending 队列已空 → 正常链路已完成上行，零请求收尾（不放大请求）。
 */
export async function handleCloudPendingDrainAlarm(name: string): Promise<boolean> {
  if (name !== CLOUD_PENDING_DRAIN_ALARM) return false;
  if (localChangeSyncTimer) return true;
  try {
    const pending = await listCloudPending();
    if (!pending.length) return true;
    await runSyncIfEnabled();
  } catch (e) {
    recordLogCenter('ERROR', '[SYNC] 待上行队列补发云同步失败', { error: describeLogError(e) });
  }
  return true;
}

/** 仅测试复位用：清掉内存防抖定时器。 */
export function __resetLocalChangeSyncTimerForTests(): void {
  if (localChangeSyncTimer) clearTimeout(localChangeSyncTimer);
  localChangeSyncTimer = null;
}

/** 同一时刻只跑一个同步会话；正在运行时等待其结束再启动下一次。 */
export async function runCloudSyncExclusive(): Promise<Awaited<ReturnType<typeof runCloudSyncNow>>> {
  if (syncInFlight) {
    await syncInFlight.catch(() => {});
  }
  const run = runCloudSyncNow();
  // 失败由调用方（run 本体）接收；这里同时挂上兜底 catch，避免 finally 派生出的
  // rejected promise 无人处理而在 SW 里变成 unhandledrejection。
  syncInFlight = run
    .finally(() => {
      syncInFlight = null;
    })
    .catch(() => undefined);
  return run as Promise<Awaited<ReturnType<typeof runCloudSyncNow>>>;
}
