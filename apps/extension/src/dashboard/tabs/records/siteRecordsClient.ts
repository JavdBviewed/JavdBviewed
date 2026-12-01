/**
 * @file siteRecordsClient.ts
 * @description W5b-WP1 番号库站点记录的 dashboard 侧消息封装：两个只读消息型 +
 *              写侧直发既有 SITE_MOVIE:SET_STATUS / SET_FAVORITE / DELETE（router 已放行扩展页 sender，
 *              三者一律平铺线形 { type, ref, … }，原因见 executeSiteMovieWrite 上方注释）。
 *              禁止在本文件出现任何旧库写消息（viewedPut/viewedBulkPut/viewedAddMissingMediaRecords 均无新调用方）。
 * @module dashboard/tabs/records
 */
import { ensureBackgroundReady } from '../../dbClient';
import type { SiteMovieRecord, SiteMovieRef, SiteMovieView } from '../../../shared/protocols/siteMovie';
import type { LegacyCodeEntry } from './siteRecordsModel';

function dispatch<T extends { success?: boolean; error?: string }>(message: Record<string, unknown>, label: string, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} 请求超时`));
    }, timeoutMs);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    // 失败路径必须交给 fail 去落 settled：先置 settled 会让 fail 的守卫直接 return，
    // 背景回 success:false 时这个 Promise 永不落定（调用方 await 挂住，界面既不报错也不更新）。
    const done = (response: T | undefined) => {
      if (settled) return;
      if (!response || response.success !== true) { fail(new Error(response?.error || `${label} 请求失败`)); return; }
      settled = true;
      clearTimeout(timer);
      resolve(response);
    };
    try {
      chrome.runtime.sendMessage(message, (response: T | undefined) => {
        const lastError = chrome.runtime.lastError;
        if (lastError) fail(new Error(lastError.message || `${label} 通信失败`));
        else done(response);
      });
    } catch (error) {
      fail(error);
    }
  });
}

function request<T extends { success?: boolean; error?: string }>(type: string, payload: Record<string, unknown>, timeoutMs: number): Promise<T> {
  return dispatch<T>({ type, payload }, type, timeoutMs);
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

/**
 * 番号库按站点计数（只读）。读不到就返回空表：界面按"没有这一站的计数"显示，
 * 不拿 0 冒充"这一站有 0 条"。
 */
export async function fetchSiteMovieCountsBySite(): Promise<Record<string, number> | null> {
  try {
    await ensureBackgroundReady();
    const response = await request<{ success?: boolean; counts?: Record<string, number> }>('SITE_MOVIE:COUNT_BY_SITE', {}, 20000);
    if (!response || response.success !== true || !response.counts || typeof response.counts !== 'object') return null;
    return response.counts;
  } catch {
    return null;
  }
}

/** 旧库番号索引投影（同号合并匹配用，只读）。 */
export async function fetchLegacyCodeEntries(): Promise<LegacyCodeEntry[]> {
  await ensureBackgroundReady();
  const response = await request<{ success: boolean; entries?: LegacyCodeEntry[] }>('DB:VIEWED_CODE_INDEX', {}, 20000);
  return Array.isArray(response.entries) ? response.entries : [];
}

// SITE_MOVIE 写侧只能平铺 { type, ref, … }：parseSiteMovieRequest 读的是顶层 type/ref，
// 并把未登记的键判「影片参数无效」，所以信封形 { type, payload } 一定被拒。
// 2026-11-25 真容器实测：信封线形让记录页行内状态与收藏写一直失败（只读消息型由各自处理器接，不受影响）。
async function executeSiteMovieWrite(message: Record<string, unknown>, label: string): Promise<SiteMovieView | undefined> {
  await ensureBackgroundReady();
  const response = await dispatch<{ success: boolean; movie?: SiteMovieView }>(message, label, 10000);
  return response.movie;
}

/** 站点行状态写回：与网页端状态面板同一条 SITE_MOVIE:SET_STATUS 链路。 */
export function setSiteMovieStatus(ref: SiteMovieRef, status: string, expectedBindingRevision: number): Promise<SiteMovieView | undefined> {
  return executeSiteMovieWrite({ type: 'SITE_MOVIE:SET_STATUS', ref, status, expectedBindingRevision }, 'SITE_MOVIE:SET_STATUS');
}

/** 站点行收藏写回：SITE_MOVIE:SET_FAVORITE。 */
export function setSiteMovieFavorite(ref: SiteMovieRef, isFavorite: boolean, expectedBindingRevision: number): Promise<SiteMovieView | undefined> {
  return executeSiteMovieWrite({ type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite, expectedBindingRevision }, 'SITE_MOVIE:SET_FAVORITE');
}

/**
 * 站点行删除（SITE_MOVIE:DELETE）。平铺线形 `{ type, ref }`——parseSiteMovieRequest 只认平铺消息
 * （顶层 type/ref，多传键即拒「影片参数无效」），信封形 `{ type, payload }` 会被路由拒绝，勿照抄。
 * 后台落 deleteSiteMovieRow 默认分支：删本机行并自动入队 site_movie 上行墓碑。
 */
export async function deleteSiteMovieRecord(ref: SiteMovieRef): Promise<void> {
  await ensureBackgroundReady();
  await dispatch<{ success: boolean }>({ type: 'SITE_MOVIE:DELETE', ref }, 'SITE_MOVIE:DELETE', 10000);
}
