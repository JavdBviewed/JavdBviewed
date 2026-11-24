/**
 * @file viewedStatusSiteMerge.ts
 * @description 逻辑合并第 2 批（BUG3）：列表徽标状态读路径的新旧双库合并（只读，background 侧）。
 *   DB:VIEWED_STATUS_GET_MANY / _FOLDED 在返回 content 前，把新库 movieStates 的状态字段
 *   （status / isFavorite）并入旧库 viewedRecords 摘要——消除「JavDB 列表徽标看不见新域标记、
 *   与同页 workMetadata 详情面板/favicon（SITE_MOVIE:* 读）互相矛盾」的注入面读分裂。
 *   合并口径与第 1 批（unifiedReadGateway + siteRecordsModel）一致：
 *    - 同 code 命中判定 = normSiteCode(ref.externalId) 相等（trim+大写折叠），或站点行 legacyRecordId
 *      显式绑定该旧库 id（同 buildSiteMergeIndex / isSiteRowMergedIntoLegacy 语义）；
 *    - 双库都有 → updatedAt 新者胜，平手旧库在前；
 *    - 仅新库有 → 新库状态生效；仅旧库有 → 原样返回；
 *    - 多站点同号候选行 → updatedAt 新者胜，平手按 key 字典序（第 1 批 pickInformativeSiteRow
 *      平手链的状态字段级简化：完整性打分与 status/favorite 无关，不适用，其余规则同）。
 *   mediaStateOverrides 属旧库媒体覆盖态，新域无此概念：站点行胜出时仍透传旧库值（字段级合并，
 *   不影响状态口径）。
 *   批量约束：新库一次事务一次 getAll（movieStates，keyPath='key'，见 multisiteDatabase.ts:19；
 *   SITE_MOVIE 读侧 siteMovieStore.readSiteMovies 同形单事务模式）；旧库 updatedAt 对照读仅覆盖
 *   双库冲突集，一次事务 multiGet，禁逐号 N+1。
 *   kill-switch（与第 1 批同一 key 'jdb.unifiedReadDisabled'，关闭 = 两消息回纯旧库）：
 *    a) 编译期：本文件 VIEWED_STATUS_SITE_MERGE_ENABLED 置 false；
 *    b) 运行时：MV3 background SW 无 localStorage，故本批阀门在 background 侧走
 *       chrome.storage.local 同名键（置 '1' 即回退）；localStorage 同名键仍被 background 顺带检查
 *       （测试环境 / 页面化运行形态），与第 1 批仪表盘侧阀门互不冲突——任一置 '1' 均关断对应链路。
 *    c) 降级：新库读失败 / 旧库对照读失败 → 本批不改写结果，回纯旧库口径（徽标不可因新库挂而挂）。
 *   副作用说明：首次 GET_MANY 会触发空 javdb_multisite_v1 库的创建（纯旧库用户），无害且与
 *   dashboard 侧 SITE_MOVIE:SCAN 的打开行为同形。
 *   本文件禁止出现任何写调用；写路径（recordCache 回写、SITE_MOVIE 写、旧库写）零改动。
 * @module platform/storage
 */
import type { ViewedStatusSummary, VideoRecord } from '../../types';
import type { SiteMovieRecord } from '../../shared/protocols/siteMovie';
import { openMultisiteDatabase } from './multisiteDatabase';
import { initDB } from './indexedDbConnection';

/** 编译期 kill-switch：false = DB:VIEWED_STATUS_* 完全走旧链原路径。 */
export const VIEWED_STATUS_SITE_MERGE_ENABLED = true;
/** 与第 1 批（unifiedReadGateway.UNIFIED_READ_DISABLE_STORAGE_KEY）同一逃生阀键名。 */
export const VIEWED_STATUS_SITE_MERGE_DISABLE_STORAGE_KEY = 'jdb.unifiedReadDisabled';

/** 第 1 批 normSiteCode 同口径（trim+大写折叠）；不跨层 import dashboard 模块，逻辑单行等价。 */
function normCode(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function siteRowPreferred(a: SiteMovieRecord, b: SiteMovieRecord): SiteMovieRecord {
  const au = Number(a.updatedAt) || 0;
  const bu = Number(b.updatedAt) || 0;
  if (bu !== au) return bu > au ? b : a;
  const ak = typeof a.key === 'string' ? a.key : '';
  const bk = typeof b.key === 'string' ? b.key : '';
  return bk < ak ? b : a; // 平手按 key 字典序在前（确定性）
}

async function isViewedStatusSiteMergeEnabled(): Promise<boolean> {
  if (!VIEWED_STATUS_SITE_MERGE_ENABLED) return false;
  try {
    if (globalThis.localStorage?.getItem?.(VIEWED_STATUS_SITE_MERGE_DISABLE_STORAGE_KEY) === '1') return false;
  } catch { /* 无 localStorage 环境按开（第 1 批同规则） */ }
  try {
    const items = await chrome.storage.local.get(VIEWED_STATUS_SITE_MERGE_DISABLE_STORAGE_KEY);
    return items[VIEWED_STATUS_SITE_MERGE_DISABLE_STORAGE_KEY] !== '1';
  } catch {
    return true; // storage 读失败按开：合并函数另有降级兜旧库口径
  }
}

/** 新库一次事务全量读（一次 getAll，禁逐号 get；上限与 SITE_MOVIE:SCAN 20000 封顶同量级，超出截断行不参与合并并告警）。 */
export const SITE_MOVIE_MERGE_SCAN_LIMIT = 20000;
async function readAllSiteMovieRecords(): Promise<SiteMovieRecord[]> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction('movieStates', 'readonly');
  try {
    const rows = await tx.store.getAll();
    await tx.done;
    if (rows.length > SITE_MOVIE_MERGE_SCAN_LIMIT) {
      console.warn(`[viewedStatusSiteMerge] movieStates 行数 ${rows.length} 超出合并扫描上限，截断尾部不参与徽标合并`);
      return rows.slice(0, SITE_MOVIE_MERGE_SCAN_LIMIT);
    }
    return rows;
  } catch (error) {
    try { await tx.done; } catch { /* 事务已异常结束 */ }
    throw error;
  }
}

/** 双库冲突集的旧库 updatedAt 对照读：一次事务 multiGet；折叠来源键（精确键 miss）以 getAllKeys 建
 *  小写→原键映射补查（viewedStatusGetManyFolded 同型兜底）；仍定位不到真实键（如 media: 别名）→
 *  不进对照表 = 保守保留旧库摘要（平手旧库在前口径的自然延伸）。 */
async function readLegacyUpdatedAtById(ids: readonly string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (ids.length === 0) return result;
  const db = await initDB();
  const tx = db.transaction('viewedRecords', 'readonly');
  try {
    const store = tx.objectStore('viewedRecords');
    const exact = await Promise.all(ids.map(async (id) => ({ id, record: await store.get(id) as VideoRecord | undefined })));
    const stillMissing: string[] = [];
    for (const { id, record } of exact) {
      if (record && !record.deletedAt) {
        result.set(id, Number(record.updatedAt) || 0);
      } else {
        stillMissing.push(id);
      }
    }
    if (stillMissing.length > 0) {
      const keys = await store.getAllKeys() as string[];
      const foldedToKey = new Map<string, string>();
      for (const key of keys) {
        const folded = String(key).toLowerCase();
        if (!foldedToKey.has(folded)) foldedToKey.set(folded, key);
      }
      for (const id of stillMissing) {
        const canonical = foldedToKey.get(id.toLowerCase());
        if (!canonical) continue;
        const record = await store.get(canonical) as VideoRecord | undefined;
        if (record && !record.deletedAt) result.set(id, Number(record.updatedAt) || 0);
      }
    }
    await tx.done;
  } catch (error) {
    try { await tx.done; } catch { /* 事务已异常结束 */ }
    throw error;
  }
  return result;
}

export async function mergeSiteStatusIntoViewedSummaries(
  requestedIds: readonly string[],
  legacySummaries: readonly ViewedStatusSummary[],
): Promise<ViewedStatusSummary[]> {
  if (!(await isViewedStatusSiteMergeEnabled())) return [...legacySummaries];
  if (requestedIds.length === 0) return [...legacySummaries];

  // 1. 新库候选：一次事务批量读；按规范化番号与旧库 id 绑定各建「择优胜出」索引。
  let siteRows: SiteMovieRecord[];
  try {
    siteRows = await readAllSiteMovieRecords();
  } catch (error) {
    console.warn('[viewedStatusSiteMerge] 新库读取失败，徽标状态回纯旧库口径:', error);
    return [...legacySummaries];
  }
  if (siteRows.length === 0) return [...legacySummaries];

  const bestByNormCode = new Map<string, SiteMovieRecord>();
  const bestByLegacyId = new Map<string, SiteMovieRecord>();
  for (const row of siteRows) {
    if (!row || !row.ref) continue;
    const code = normCode(row.ref.externalId);
    if (code) {
      const existing = bestByNormCode.get(code);
      bestByNormCode.set(code, existing ? siteRowPreferred(existing, row) : row);
    }
    if (typeof row.legacyRecordId === 'string' && row.legacyRecordId) {
      const existing = bestByLegacyId.get(row.legacyRecordId);
      bestByLegacyId.set(row.legacyRecordId, existing ? siteRowPreferred(existing, row) : row);
    }
  }
  const siteHitFor = (id: string): SiteMovieRecord | undefined => {
    const byCode = bestByNormCode.get(normCode(id));
    const byBind = bestByLegacyId.get(id);
    if (byCode && byBind) return siteRowPreferred(byCode, byBind);
    return byCode ?? byBind;
  };

  // 2. 旧库摘要按请求键索引（_GET_MANY 摘要 id=精确键；_FOLDED 摘要 id=请求键，天然对齐）。
  const legacyById = new Map<string, ViewedStatusSummary>();
  for (const summary of legacySummaries) {
    if (summary && typeof summary.id === 'string') legacyById.set(summary.id, summary);
  }
  const uniqueIds = [...new Set(requestedIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];

  // 3. 冲突集（双库同号）才需要旧库 updatedAt 对照；其余分支免读。
  const conflictIds = uniqueIds.filter((id) => legacyById.has(id) && siteHitFor(id) !== undefined);
  let legacyUpdatedAtById = new Map<string, number>();
  if (conflictIds.length > 0) {
    try {
      legacyUpdatedAtById = await readLegacyUpdatedAtById(conflictIds);
    } catch (error) {
      console.warn('[viewedStatusSiteMerge] 旧库对照读失败，本批维持纯旧库口径:', error);
      return [...legacySummaries];
    }
  }

  // 4. 逐号合并输出（保持请求序；无状态号不产出，与旧链「缺席=未跟踪占位」一致）。
  const merged: ViewedStatusSummary[] = [];
  for (const id of uniqueIds) {
    const legacy = legacyById.get(id);
    const site = siteHitFor(id);
    if (site && !legacy) {
      merged.push({ id, status: site.status, isFavorite: site.isFavorite === true });
      continue;
    }
    if (legacy && !site) {
      merged.push(legacy);
      continue;
    }
    if (!legacy || !site) continue; // 双无 → 不产出（旧链「缺席=未跟踪占位」一致）
    // 双库都有：updatedAt 新者胜，平手旧库在前（第 1 批口径）。
    const legacyUpdatedAt = legacyUpdatedAtById.get(id);
    if (legacyUpdatedAt === undefined) {
      merged.push(legacy); // 对照失败 → 保守保留旧库
      continue;
    }
    if ((Number(site.updatedAt) || 0) > legacyUpdatedAt) {
      merged.push({
        id,
        status: site.status,
        isFavorite: site.isFavorite === true,
        ...(legacy.mediaStateOverrides ? { mediaStateOverrides: legacy.mediaStateOverrides } : {}),
      });
    } else {
      merged.push(legacy);
    }
  }
  return merged;
}
