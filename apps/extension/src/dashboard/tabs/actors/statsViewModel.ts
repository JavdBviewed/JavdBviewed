/**
 * @file statsViewModel.ts
 * @description 演员库概览统计卡：按来源站点各一个数，属性数保持原样
 * @module dashboard/tabs/actors
 */
import { actorSourceLabel } from '../../../features/actors';
import { JAVDB_ACTOR_SOURCE } from '../../../shared/records/actorSource';

export interface ActorStatsSnapshot {
  total: number;
  /** 按来源站点分的记录数；缺省视为只有 JavDB 一个站点（老口径） */
  bySite?: Record<string, number>;
  byGender: Record<string, number>;
  byCategory: Record<string, number>;
  blacklisted: number;
  recentlyAdded: number;
}

/** 站点顺序：JavDB 恒在第一位（默认视图），其余按站点名排。 */
export function sortActorSiteCounts(
  bySite: Record<string, number> | undefined,
  fallbackTotal = 0,
): Array<{ site: string; count: number }> {
  const entries = Object.entries(bySite ?? {});
  // 调用方没给分组数（老口径）时按 JavDB 一个站点显示，数字不能凭空变 0
  if (entries.length === 0) return [{ site: JAVDB_ACTOR_SOURCE, count: fallbackTotal }];
  const ordered = Object.keys(bySite ?? {}).sort((a, b) => {
    if (a === JAVDB_ACTOR_SOURCE) return -1;
    if (b === JAVDB_ACTOR_SOURCE) return 1;
    return a.localeCompare(b);
  });
  return ordered.map(site => ({ site, count: bySite?.[site] ?? 0 }));
}

export function buildActorStatsHtml(stats: ActorStatsSnapshot): string {
  const siteCards = sortActorSiteCounts(stats.bySite, stats.total ?? 0).map(({ site, count }) => `
                    <div class="stat-card new-works-stat clickable actor-site-stat-card" data-filter="${site}" title="点击查看 ${actorSourceLabel(site)} 的演员">
                        <div class="stat-value">${count}</div>
                        <div class="stat-label">${actorSourceLabel(site)} 演员</div>
                    </div>`).join('');

  return `${siteCards}
                    <div class="stat-card new-works-stat clickable" data-filter="female" title="点击查看女演员">
                        <div class="stat-value">${stats.byGender.female || 0}</div>
                        <div class="stat-label">女演员</div>
                    </div>
                    <div class="stat-card new-works-stat clickable" data-filter="male" title="点击查看男演员">
                        <div class="stat-value">${stats.byGender.male || 0}</div>
                        <div class="stat-label">男演员</div>
                    </div>
                    <div class="stat-card new-works-stat clickable" data-filter="censored" title="点击查看有码演员">
                        <div class="stat-value">${stats.byCategory.censored || 0}</div>
                        <div class="stat-label">有码</div>
                    </div>
                    <div class="stat-card new-works-stat clickable" data-filter="uncensored" title="点击查看无码演员">
                        <div class="stat-value">${stats.byCategory.uncensored || 0}</div>
                        <div class="stat-label">无码</div>
                    </div>
                    <div class="stat-card new-works-stat clickable" data-filter="blacklisted" title="点击查看已拉黑演员">
                        <div class="stat-value">${stats.blacklisted || 0}</div>
                        <div class="stat-label">已拉黑</div>
                    </div>
                    <div class="stat-card new-works-stat clickable" data-filter="recentlyAdded" title="点击查看本周新增演员">
                        <div class="stat-value">${stats.recentlyAdded}</div>
                        <div class="stat-label">本周新增</div>
                    </div>
                `;
}
