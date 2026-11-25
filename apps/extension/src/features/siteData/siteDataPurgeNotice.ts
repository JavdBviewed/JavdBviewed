/**
 * @file siteDataPurgeNotice.ts
 * @description 站点数据「失效服务端身份状态被丢弃」的落盘留痕，供设置页展示
 * @module features/siteData
 *
 * 背景：换地址 / 换账号 / 换设备之后，旧服务端身份的待发队列既不会发送也不会被隔离，
 * 同步周期会就地丢弃它们（`siteDataDatabase.purgeSiteDataEndpointsExcept`）。
 * 只打 console.warn 用户看不见（SW 无常驻 DevTools），故同时落一条计数摘要。
 * 严禁落盘番号或任何业务标识：只保留主机名与条数，主机名再过一遍 redactCodeTokens。
 * 与自动同步失败留痕不同，本记录是历史事实（清理已经发生），不会被后续成功周期自动清除，
 * 由用户在设置页点「知道了」清除。
 */

import { redactCodeTokens } from '../../platform/logging/codeRedaction';

export const SITE_DATA_LAST_PURGE_KEY = 'site_data_last_purge_v1';

export interface SiteDataPurgeNotice {
  /** 清理时间戳（毫秒） */
  at: number;
  /** 被丢弃的服务端主机名（已脱敏、去重、限长），不含路径与业务标识 */
  hosts: string[];
  endpoints: number;
  partitions: number;
  actions: number;
  /** 其中处于待发的条数 */
  pending: number;
  records: number;
}

const HOST_MAX = 60;

function normalizeHosts(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const item of input) {
    const host = redactCodeTokens(String(item ?? '')).replace(/\s+/g, '').slice(0, HOST_MAX);
    if (host) seen.add(host);
  }
  return Array.from(seen).slice(0, 8);
}

function normalizeCount(input: unknown): number {
  const n = typeof input === 'number' ? input : Number(input);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** 写一条清理留痕（全零视为无清理，不写） */
export async function recordSiteDataPurgeNotice(input: {
  /** 清理函数返回的原字段名（runtime 直传 purged，两个名字都认） */
  staleHosts?: unknown;
  hosts?: unknown;
  removedEndpoints?: unknown;
  removedPartitions?: unknown;
  removedActions?: unknown;
  strandedPending?: unknown;
  removedRecords?: unknown;
  at?: number;
}): Promise<SiteDataPurgeNotice | null> {
  const endpoints = normalizeCount(input.removedEndpoints);
  const partitions = normalizeCount(input.removedPartitions);
  const actions = normalizeCount(input.removedActions);
  const pending = normalizeCount(input.strandedPending);
  const records = normalizeCount(input.removedRecords);
  if (endpoints + partitions + actions + records === 0) return null;
  const notice: SiteDataPurgeNotice = {
    at: typeof input.at === 'number' ? input.at : Date.now(),
    hosts: normalizeHosts(input.staleHosts ?? input.hosts),
    endpoints,
    partitions,
    actions,
    pending,
    records,
  };
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set({ [SITE_DATA_LAST_PURGE_KEY]: notice }, () => resolve());
    });
  } catch {
    // 存储不可用时界面上不显示，但清理本身已发生（WARN 仍在日志中心）
  }
  return notice;
}

/** 读取最近一次清理留痕；无记录或形状异常返回 null */
export async function loadSiteDataPurgeNotice(): Promise<SiteDataPurgeNotice | null> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([SITE_DATA_LAST_PURGE_KEY], (result) => {
        const raw = (result?.[SITE_DATA_LAST_PURGE_KEY] ?? null) as SiteDataPurgeNotice | null;
        if (
          raw
          && typeof raw.at === 'number'
          && Array.isArray(raw.hosts)
          && typeof raw.actions === 'number'
          && typeof raw.records === 'number'
        ) {
          resolve(raw);
          return;
        }
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

/** 用户确认已知晓，清除留痕 */
export async function clearSiteDataPurgeNotice(): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      chrome.storage.local.remove([SITE_DATA_LAST_PURGE_KEY], () => resolve());
    });
  } catch {
    // ignore
  }
}
