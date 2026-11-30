/**
 * @file dataKinds.ts
 * @description 站点数据种类：声明的唯一事实源 + 按种类判断的工具函数
 * @module features/siteSupport
 */
import type { SiteAdapter, SiteDataKind, SiteId } from './types';

/** 没有任何数据种类可声明时的空集（未知站点、未声明的适配器都用它）。 */
export const NO_DATA_KINDS: readonly SiteDataKind[] = [];

/**
 * 影片类站点（JavDB / JavBus / MissAV）共有的数据种类。
 * 适配器从这里取值声明，避免同一个判断抄三遍。
 */
export const VIDEO_SITE_DATA_KINDS: readonly SiteDataKind[] = ['video', 'newWork'];

/**
 * 只有主播身份的站点（直播平台）声明的数据种类：有当前用户名与平台承认的历史用户名，
 * 没有影片、没有新作品、没有增强信息。
 */
export const STREAMER_SITE_DATA_KINDS: readonly SiteDataKind[] = ['streamer'];

/** 直播平台站点的已知标识；接入哪个平台就往这里加一条，界面与隔离判断都读它。 */
export const STREAMER_SITE_IDS: readonly SiteId[] = ['stripchat'];

/**
 * 取适配器声明的数据种类。缺省 = 空集：没声明就当没有，不拿站点名去猜。
 */
export function adapterDataKinds(adapter: Pick<SiteAdapter, 'dataKinds'> | undefined): readonly SiteDataKind[] {
  return adapter?.dataKinds ?? NO_DATA_KINDS;
}

/** 这一组种类里是否有某类数据。入参允许缺省（老记录、未声明的适配器）。 */
export function hasDataKind(kinds: readonly SiteDataKind[] | undefined, kind: SiteDataKind): boolean {
  return Array.isArray(kinds) && kinds.includes(kind);
}

/**
 * 按站点标识查数据种类：手上只有一条记录的来源、没有适配器实例时用。
 *
 * 已知直播平台按 `STREAMER_SITE_DATA_KINDS` 回答；其余站点未登记时返回空集，
 * 按"没有这类数据"处理——不做站点名猜测，也不默认当影片站。
 */
export function siteDataKinds(siteId: SiteId | undefined): readonly SiteDataKind[] {
  if (!siteId) return NO_DATA_KINDS;
  return STREAMER_SITE_IDS.includes(siteId) ? STREAMER_SITE_DATA_KINDS : NO_DATA_KINDS;
}

/**
 * 该来源是否是"只有主播身份"的站点：声明了 streamer 且没有影片。
 * 记录层用它决定"这条记录要不要走 JavDB 那套影片流程"。
 */
export function isStreamerSource(siteId: SiteId | undefined): boolean {
  const kinds = siteDataKinds(siteId);
  return hasDataKind(kinds, 'streamer') && !hasDataKind(kinds, 'video');
}

/**
 * 由适配器列表建查询表：注册了哪些站点、各自有哪些数据种类，界面按这份表列平台。
 * 与 `siteDataKinds` 互补——注册表知道的以注册表为准，没注册的落到站点标识表。
 */
export function createDataKindLookup(
  entries: ReadonlyArray<{ siteId: SiteId; dataKinds?: readonly SiteDataKind[] }>,
): (siteId: SiteId | undefined) => readonly SiteDataKind[] {
  const bySiteId = new Map<SiteId, readonly SiteDataKind[]>();
  for (const entry of entries) {
    if (!entry?.siteId) continue;
    bySiteId.set(entry.siteId, entry.dataKinds ?? NO_DATA_KINDS);
  }
  return (siteId: SiteId | undefined): readonly SiteDataKind[] => {
    if (!siteId) return NO_DATA_KINDS;
    return bySiteId.get(siteId) ?? siteDataKinds(siteId);
  };
}
