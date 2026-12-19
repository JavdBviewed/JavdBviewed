/**
 * @file siteSyncSources.ts
 * @description 数据同步页的取数层：只读现成来源，拼出视图模型要的那份输入
 * @module apps/dashboard/pages/dataSync
 *
 * 这里刻意不新建存储键体系、不新增上报、不排任何定时器：
 * 每一项都指回一个已经存在的事实源，读不到就留 null，由视图如实说明"没记过"。
 */
import { REGISTERED_SITE_IDS, siteDataKinds } from '../../../../features/siteSupport/domain/dataKinds';
import { SITE_LINE_TYPE_META } from '../../../../shared/siteLines';
import { actorSourceLabel } from '../../../../features/actors';
import {
  readLocalSiteSessionPresence,
  resolveSiteSessionSpec,
  sessionSyncSiteIds,
} from '../../../../features/cloudSync/siteSessionVault';
import { loadCloudAutoSyncSettings } from '../../../../features/cloudSync/autoSyncSettings';
import { loadCloudAutoSyncFailure } from '../../../../features/cloudSync/autoSyncFailureStore';
import { readSiteLastSync } from '../../../../platform/storage/siteLastSync';
import { readSyncHistory, type SyncRunRecord } from '../../../../platform/storage/syncHistory';
import { dbActorsStats } from '../../../../dashboard/dbClient';
import { getUserProfile } from '../../../../dashboard/services/userService';
import { fetchSiteMovieCountsBySite } from '../../../../dashboard/tabs/records/siteRecordsClient';
import type { LocalSessionPresence, SiteSyncEntryInput, SiteSyncModelInput } from './siteSyncModel';

/** 取数结果：视图模型的输入 + 展示名查询表。 */
export interface SiteSyncSources {
  model: SiteSyncModelInput;
  /** 站点标识 → 给用户看的名字 */
  displayNameOf: (siteId: string) => string;
  /** 同步记录（新的在前）；读不到就是空数组，界面说"还没有同步记录" */
  history: SyncRunRecord[];
}

/** 线路表里的展示名（JavDB / JavBus / MissAV）；这一站没登记线路就返回空串。 */
function lineLabelOf(siteId: string): string {
  const meta = (SITE_LINE_TYPE_META as Record<string, { label?: string } | undefined>)[siteId];
  return typeof meta?.label === 'string' ? meta.label : '';
}

/** 演员来源表里的展示名；表里没登记时 `actorSourceLabel` 会原样返回站点名，据此判定"没有别名"。 */
function actorLabelOf(siteId: string): string {
  const label = actorSourceLabel(siteId);
  return label && label !== siteId ? label : '';
}

/** 会话能不能上传：站点名单里有它，且取用清单可直接用（待核实的站点不算）。 */
function hasUploadableSession(siteId: string, sessionSites: readonly string[]): boolean {
  if (!sessionSites.includes(siteId)) return false;
  return resolveSiteSessionSpec(siteId) !== undefined;
}

/** 探针读失败按"查不到"处理：界面回落到只说通道，不断言有没有登录态。 */
async function probeSession(siteId: string): Promise<LocalSessionPresence | null> {
  try {
    const found = await readLocalSiteSessionPresence(siteId);
    return { checkable: found.checkable, present: found.present, expiresAt: found.expiresAt };
  } catch {
    return null;
  }
}

/**
 * 收集数据同步页要用的全部事实。
 * 任何一路读取失败都不影响其它路：拿不到的一律 null，界面按"没记过"显示。
 */
export async function collectSiteSyncSources(): Promise<SiteSyncSources> {
  const now = Date.now();

  const [autoSync, lastFailure, lastSyncBySite, actors, movieCountsBySite, history, profile] = await Promise.all([
    loadCloudAutoSyncSettings().catch(() => ({ enabled: false, intervalMinutes: 0 })),
    loadCloudAutoSyncFailure().catch(() => null),
    readSiteLastSync().catch((): Record<string, number> => ({})),
    dbActorsStats().catch(() => null),
    fetchSiteMovieCountsBySite().catch(() => null),
    readSyncHistory().catch((): SyncRunRecord[] => []),
    getUserProfile().catch(() => null),
  ]);

  const bySite = actors ? actors.bySite : {};
  const sessionSites = sessionSyncSiteIds();
  const registeredIds = REGISTERED_SITE_IDS as readonly string[];

  // 站点清单：登记表里的每一站，加上演员数据里出现过但没登记的站点。
  // 加站点只改登记表，这里不写死站点名。
  const siteIds: string[] = [...registeredIds];
  for (const siteId of Object.keys(bySite)) {
    if (!siteIds.includes(siteId)) siteIds.push(siteId);
  }

  const displayNameOf = (siteId: string): string => {
    return lineLabelOf(siteId) || actorLabelOf(siteId) || siteId;
  };

  const sites: SiteSyncEntryInput[] = [];
  for (const siteId of siteIds) {
    const uploadable = hasUploadableSession(siteId, sessionSites);
    sites.push({
      siteId,
      registered: registeredIds.includes(siteId),
      dataKinds: siteDataKinds(siteId),
      hasUploadableSession: uploadable,
      // 这句话另有出处：这一站要不要把登录态传云端是**登记**决定的，
      // 不能拿"清单核实了没有"倒推——12-03 就是这么让胶囊和按钮各说一套。
      actorCount: typeof bySite[siteId] === 'number' ? bySite[siteId] : 0,
      movieCount: typeof movieCountsBySite?.[siteId] === 'number' ? movieCountsBySite[siteId] : null,
      lastSyncAt: lastSyncBySite[siteId] ?? null,
      // 只有登记了会话通道的站点才谈"本机有没有存登录态"
      sessionPresence: uploadable ? await probeSession(siteId) : null,
      lineLabel: lineLabelOf(siteId),
      actorSourceLabel: actorLabelOf(siteId),
      account: siteId === 'javdb' && profile?.isLoggedIn ? (profile.username?.trim() || null) : null,
      email: siteId === 'javdb' && profile?.isLoggedIn ? (profile.email?.trim() || null) : null,
    });
  }

  return {
    model: {
      sites,
      autoSync: { enabled: autoSync.enabled, intervalMinutes: autoSync.intervalMinutes },
      lastFailure: lastFailure ?? null,
      now,
    },
    displayNameOf,
    history,
  };
}
