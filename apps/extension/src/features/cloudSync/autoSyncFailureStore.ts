/**
 * @file autoSyncFailureStore.ts
 * @description 自动同步最近失败的落盘留痕：失败才写、成功清除，供同步面板展示
 * @module features/cloudSync
 *
 * 背景：SW 里 console.warn 无常驻 DevTools 不可见，自动同步一旦停摆（如改密 403）
 * 用户在面板上看到的是「同步正常」。这里把最近一次失败压缩成 {at, code, message}
 * 写入 chrome.storage.local，并投递脱敏后的 ERROR 日志到日志中心。
 * 严禁落盘番号与服务端返回正文：message 必经 redactCodeTokens 且截断。
 */

import { redactCodeTokens } from '../../platform/logging/codeRedaction';
import { enqueuePersistentLog } from '../../platform/logging/persistentLogQueue';

export const CLOUD_AUTO_SYNC_LAST_FAILURE_KEY = 'cloud_auto_sync_last_failure_v1';

export interface CloudAutoSyncFailure {
  /** 失败时间戳（毫秒） */
  at: number;
  /** 归类码：HTTP 状态 / 错误 name / AUTH / AUTO_SYNC */
  code: string;
  /** 脱敏并截断后的失败摘要，不含番号与服务端正文 */
  message: string;
}

const MESSAGE_MAX_CHARS = 300;

function normalizeMessage(input: unknown): string {
  const raw = typeof input === 'string' ? input : String((input as Error)?.message ?? input ?? '');
  return redactCodeTokens(raw).replace(/\s+/g, ' ').trim().slice(0, MESSAGE_MAX_CHARS);
}

function classifyError(err: unknown): { code: string; message: string } {
  const status = (err as { status?: unknown })?.status;
  let code = 'AUTO_SYNC';
  if (typeof status === 'number') {
    code = String(status);
  } else {
    const name = (err as Error)?.name;
    if (typeof name === 'string' && name && name !== 'Error') code = name;
  }
  const message = normalizeMessage(
    (err as Error)?.message
      ? `${(err as Error).message}${typeof status === 'number' ? `（HTTP ${status}）` : ''}`
      : err,
  );
  return { code, message };
}

function readFromStorage(callback: (value: CloudAutoSyncFailure | null) => void): void {
  try {
    chrome.storage.local.get([CLOUD_AUTO_SYNC_LAST_FAILURE_KEY], (result) => {
      const record = (result?.[CLOUD_AUTO_SYNC_LAST_FAILURE_KEY] ?? null) as CloudAutoSyncFailure | null;
      if (
        record
        && typeof record.at === 'number'
        && typeof record.code === 'string'
        && typeof record.message === 'string'
      ) {
        callback(record);
        return;
      }
      callback(null);
    });
  } catch {
    callback(null);
  }
}

/** 记录一次自动同步失败（写存储 + 日志中心留痕，均脱敏） */
export async function recordCloudAutoSyncFailure(err: unknown): Promise<void> {
  const { code, message } = classifyError(err);
  const record: CloudAutoSyncFailure = { at: Date.now(), code, message };
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [CLOUD_AUTO_SYNC_LAST_FAILURE_KEY]: record }, () => resolve());
    });
  } catch {
    // 存储不可用不阻断告警链路
  }
  enqueuePersistentLog({
    timestamp: new Date().toISOString(),
    level: 'ERROR',
    message: `[CloudSync] auto sync failed: ${code} ${message}`.slice(0, 500),
  });
}

/** 直接写入归因后的失败记录（如 AUTH/IDENTITY/NETWORK：无异常对象可分类）
 *  opts.logToCenter=false 时只落盘不投日志中心：用于 network-error 这类瞬态退避，
 *  避免每 30 分钟闹钟往日志中心灌一条 ERROR 噪声；面板可见性不受影响。 */
export async function writeCloudAutoSyncFailure(
  input: { code: string; message: string; at?: number },
  opts: { logToCenter?: boolean } = {},
): Promise<void> {
  const record: CloudAutoSyncFailure = {
    at: typeof input.at === 'number' ? input.at : Date.now(),
    code: normalizeMessage(input.code) || 'AUTO_SYNC',
    message: normalizeMessage(input.message),
  };
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [CLOUD_AUTO_SYNC_LAST_FAILURE_KEY]: record }, () => resolve());
    });
  } catch {
    // ignore
  }
  if (opts.logToCenter === false) return;
  enqueuePersistentLog({
    timestamp: new Date(record.at).toISOString(),
    level: 'ERROR',
    message: `[CloudSync] auto sync failed: ${record.code} ${record.message}`.slice(0, 500),
  });
}

/** 清除最近失败记录（同步成功时调用） */
export async function clearCloudAutoSyncFailure(): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.remove([CLOUD_AUTO_SYNC_LAST_FAILURE_KEY], () => resolve());
    });
  } catch {
    // ignore
  }
}

/** 读取最近失败记录；无记录或形状异常返回 null */
export async function loadCloudAutoSyncFailure(): Promise<CloudAutoSyncFailure | null> {
  return new Promise((resolve) => {
    readFromStorage(resolve);
  });
}
