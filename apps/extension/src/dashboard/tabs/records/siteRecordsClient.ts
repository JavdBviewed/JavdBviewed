/**
 * @file siteRecordsClient.ts
 * @description W5b-WP1 番号库站点记录的 dashboard 侧消息封装：两个只读消息型 +
 *              写侧直发既有 SITE_MOVIE:SET_STATUS / SET_FAVORITE（router 已放行扩展页 sender）。
 *              禁止在本文件出现任何旧库写消息（viewedPut/viewedBulkPut/viewedAddMissingMediaRecords 均无新调用方）。
 * @module dashboard/tabs/records
 */
import { ensureBackgroundReady } from '../../dbClient';
import type { SiteMovieRecord, SiteMovieRef, SiteMovieView } from '../../../shared/protocols/siteMovie';
import type { LegacyCodeEntry } from './siteRecordsModel';

function request<T extends { success?: boolean; error?: string }>(type: string, payload: Record<string, unknown>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${type} 请求超时`));
    }, timeoutMs);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    const done = (response: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!response || response.success !== true) fail(new Error(response?.error || `${type} 请求失败`));
      else resolve(response);
    };
    try {
      chrome.runtime.sendMessage({ type, payload }, (response: T | undefined) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) fail(new Error(lastError.message || `${type} 通信失败`));
        else done(response);
      });
    } catch (error) {
      fail(error);
    }
  });
}

export interface SiteMovieScanResult {
  success: boolean;
  records: SiteMovieRecord[];
  truncated: boolean;
}

/** 全量拉取站点新域原始行（background 游标循环，封顶 20000）。 */
export async function fetchSiteMovieRecords(): Promise<SiteMovieScanResult> {
  await ensureBackgroundReady();
  const response = await request<SiteMovieScanResult & { records?: SiteMovieRecord[]; truncated?: boolean }>('SITE_MOVIE:SCAN', {}, 20000);
  return { success: true, records: Array.isArray(response.records) ? response.records : [], truncated: response.truncated === true };
}

/** 旧库番号索引投影（同号合并匹配用，只读）。 */
export async function fetchLegacyCodeEntries(): Promise<LegacyCodeEntry[]> {
  await ensureBackgroundReady();
  const response = await request<{ success: boolean; entries?: LegacyCodeEntry[] }>('DB:VIEWED_CODE_INDEX', {}, 20000);
  return Array.isArray(response.entries) ? response.entries : [];
}

async function executeSiteMovieWrite(type: string, payload: Record<string, unknown>): Promise<SiteMovieView | undefined> {
  await ensureBackgroundReady();
  const response = await request<{ success: boolean; movie?: SiteMovieView }>(type, payload, 10000);
  return response.movie;
}

/** 站点行状态写回：与网页端状态面板同一条 SITE_MOVIE:SET_STATUS 链路。 */
export function setSiteMovieStatus(ref: SiteMovieRef, status: string, expectedBindingRevision: number): Promise<SiteMovieView | undefined> {
  return executeSiteMovieWrite('SITE_MOVIE:SET_STATUS', { ref, status, expectedBindingRevision });
}

/** 站点行收藏写回：SITE_MOVIE:SET_FAVORITE。 */
export function setSiteMovieFavorite(ref: SiteMovieRef, isFavorite: boolean, expectedBindingRevision: number): Promise<SiteMovieView | undefined> {
  return executeSiteMovieWrite('SITE_MOVIE:SET_FAVORITE', { ref, isFavorite, expectedBindingRevision });
}
