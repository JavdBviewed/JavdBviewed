/**
 * @file dataKinds.ts
 * @description 站点数据种类：按站点名登记，适配器引用同一份表
 * @module features/siteSupport
 *
 * 值只有"有没有这类数据"，不含任何内容类别：站点名本身就是判断依据。
 * 未登记的站点（含以后新加的直播平台）回答空集，即"没有影片、没有新作品、没有增强信息"，
 * 于是影片类流程自动不会去碰它——不需要为此新增一个类别取值。
 */
import type { SiteAdapter, SiteDataKind, SiteId } from './types';

/** 没有任何数据种类可声明时的空集（未登记站点、未声明的适配器都用它）。 */
export const NO_DATA_KINDS: readonly SiteDataKind[] = [];

/**
 * 按站点名登记的数据种类表。这是唯一的表：适配器从这里取自己的声明，
 * 只有站点名、拿不到适配器实例的地方（例如一条演员记录的来源）也查这张表。
 */
export const SITE_DATA_KINDS: Readonly<Record<SiteId, readonly SiteDataKind[]>> = {
  javdb: ['video', 'newWork', 'enhancedData'],
  javbus: ['video', 'newWork'],
  missav: ['video', 'newWork'],
  avmoo: ['video', 'newWork'],
  javlibrary: ['video', 'newWork'],
  // StripChat 只有主播账号（当前 ID / 历史 ID / 头像）：三类影片数据都没有，登记为空集，
  // 三条 JavDB 资料流程按"没有这类数据"自然绕开；演员库筛选项与统计会自动多出这一站。
  stripchat: [],
};

/**
 * 已登记的站点名单（就是上面这张表的键）。
 * 新站点接入时在这张表里登记一行——哪怕它没有影片类数据（值为空集），
 * 演员库的筛选项与统计就会自动多出一项，不需要在界面里加站点名。
 */
export const REGISTERED_SITE_IDS: readonly SiteId[] = Object.keys(SITE_DATA_KINDS);

/**
 * 名册里「带影片数据」的站点（从种类表派生，不手抄）：影片类流程——站点内容增强装配、
 * 站点数据同步消费、来源资料页站点名单——的适用面都读这里。新站点在 `SITE_DATA_KINDS`
 * 登记了 `video` 就自动进入，不再需要在别处往名单数组里补一遍。
 */
export const VIDEO_SITE_IDS: readonly SiteId[] = REGISTERED_SITE_IDS.filter((siteId) =>
  siteHasDataKind(siteId, 'video'),
);

/** 取某个站点的数据种类；未登记返回空集。 */
export function siteDataKinds(siteId: SiteId | undefined): readonly SiteDataKind[] {
  if (!siteId) return NO_DATA_KINDS;
  return SITE_DATA_KINDS[siteId] ?? NO_DATA_KINDS;
}

/**
 * 取适配器声明的数据种类。适配器没写就按站点名查表，两者必须一致（用例钉住）。
 */
export function adapterDataKinds(adapter: Pick<SiteAdapter, 'siteId' | 'dataKinds'> | undefined): readonly SiteDataKind[] {
  if (!adapter) return NO_DATA_KINDS;
  return adapter.dataKinds ?? siteDataKinds(adapter.siteId);
}

/** 这一组种类里是否有某类数据。入参允许缺省（老记录、未登记的站点）。 */
export function hasDataKind(kinds: readonly SiteDataKind[] | undefined, kind: SiteDataKind): boolean {
  return Array.isArray(kinds) && kinds.includes(kind);
}

/** 某个站点的来源是否携带某类数据。记录层用它决定跳过什么、显示什么。 */
export function siteHasDataKind(siteId: SiteId | undefined, kind: SiteDataKind): boolean {
  return hasDataKind(siteDataKinds(siteId), kind);
}

/**
 * 由适配器列表建查询表（注册了哪些站点、各自有哪些数据种类）。
 * 没登记的站点落回 `siteDataKinds`，保持一处口径。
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
