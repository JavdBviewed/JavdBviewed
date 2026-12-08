/**
 * @file statsViewModel.ts
 * @description 演员库概览统计卡：按来源站点各一个数，属性数保持原样
 * @module dashboard/tabs/actors
 */
import { actorSiteGroupLabel, actorSiteGroupOf, actorSourceLabel } from '../../../features/actors';
import { orderActorSiteCounts } from '../../../shared/records/actorSource';

export interface ActorStatsSnapshot {
  total: number;
  /** 按来源站点分的记录数；缺省视为只有 JavDB 一个站点（老口径） */
  bySite?: Record<string, number>;
  byGender: Record<string, number>;
  byCategory: Record<string, number>;
  blacklisted: number;
  recentlyAdded: number;
}

export function buildActorStatsHtml(stats: ActorStatsSnapshot): string {
  // 站点顺序走 shared 那一份口径；没给分组数（老口径）时按 JavDB 一个站点显示总数
  const siteCards = orderActorSiteCounts(stats.bySite, stats.total ?? 0).map(({ site, count }) => `
                    <div class="stat-card new-works-stat clickable actor-site-stat-card" data-filter="${site}" title="${actorSourceLabel(site)} 有 ${count} 位；点下去看的是${actorSiteGroupLabel(actorSiteGroupOf(site))}这一档的全部演员">
                        <div class="stat-value">${count}</div>
                        <div class="stat-label">${actorSiteGroupLabel(actorSiteGroupOf(site))} 演员</div>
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
