/**
 * @file siteSyncSources.ts
 * @description 数据同步页的取数层：只读现成来源，拼出视图模型要的那份输入
 * @module apps/dashboard/pages/dataSync
 *
 * 这里刻意不新建任何存储键、不新增上报、不排任何定时器：
 * 每一项都指回一个已经存在的事实源，读不到就留 null，由视图如实说明"没有来源"。
 */
import { REGISTERED_SITE_IDS, siteDataKinds } from '../../../../features/siteSupport/domain/dataKinds';
import { SITE_LINE_TYPE_META } from '../../../../shared/siteLines';
import { actorSourceLabel } from '../../../../features/actors';
import { resolveSiteSessionSpec, sessionSyncSiteIds } from '../../../../features/cloudSync/siteSessionVault';
import { loadCloudAutoSyncSettings } from '../../../../features/cloudSync/autoSyncSettings';
import { dbActorsStats, dbNewWorksStats } from '../../../../dashboard/dbClient';
import type { SiteSyncEntryInput, SiteSyncModelInput } from './siteSyncModel';

/** 取数结果：视图模型的输入 + 展示名查询表。 */
export interface SiteSyncSources {
  model: SiteSyncModelInput;
  /** 站点标识 → 给用户看的名字 */
  displayNameOf: (siteId: string) => string;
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

/**
 * 收集数据同步页要用的全部事实。
 * 任何一路读取失败都不影响其它路：拿不到的一律 null，界面按"没有来源"显示。
 */
export async function collectSiteSyncSources(): Promise<SiteSyncSources> {
  const now = Date.now();

  const [autoSync, actors, newWorks] = await Promise.all([
    loadCloudAutoSyncSettings().catch(() => ({ enabled: false, intervalMinutes: 0 })),
    dbActorsStats().catch(() => null),
    dbNewWorksStats().catch(() => null),
  ]);

  const bySite = actors ? actors.bySite : {};
  const sessionSites = sessionSyncSiteIds();
  const registeredIds = REGISTERED_SITE_IDS as readonly string[];

  // 站点清单：登记表里的每一站，加上演员数据里出现过但没登记的站点。
  // 加站点只改登记表，这里不写死任何站点名。
  const siteIds: string[] = [...registeredIds];
  for (const siteId of Object.keys(bySite)) {
    if (!siteIds.includes(siteId)) siteIds.push(siteId);
  }

  const displayNameOf = (siteId: string): string => {
    return lineLabelOf(siteId) || actorLabelOf(siteId) || siteId;
  };

  const sites: SiteSyncEntryInput[] = siteIds.map(siteId => ({
    siteId,
    registered: registeredIds.includes(siteId),
    dataKinds: siteDataKinds(siteId),
    hasUploadableSession: hasUploadableSession(siteId, sessionSites),
    actorCount: typeof bySite[siteId] === 'number' ? bySite[siteId] : 0,
    // 番号库按站点拆开还没有现成的只读来源，留空由界面说明
    movieCount: null,
    lineLabel: lineLabelOf(siteId),
    actorSourceLabel: actorLabelOf(siteId),
  }));

  return {
    model: {
      sites,
      autoSync: { enabled: autoSync.enabled, intervalMinutes: autoSync.intervalMinutes },
      newWorkTotal: newWorks && typeof newWorks.total === 'number' ? newWorks.total : null,
      now,
    },
    displayNameOf,
  };
}
