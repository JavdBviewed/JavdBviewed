/**
 * @file homeActorSites.ts
 * @description 首页演员数的口径：按**类别**（JP-AV / AV-LIVE）分开写，不合成一个"总演员数"
 * @module dashboard/home
 *
 * 口径变更（12-13 用户报）：演员库只分 JP-AV 与 AV-LIVE 两档，首页摘要以前还写着站点名
 * （JavDB 演员 / StripChat 演员），与演员库的筛选口径对不上。这里改成按 `ACTOR_SITE_GROUP_REGISTRY`
 * 把站点折成类别，显示名统一取 `ACTOR_SITE_GROUP_LABELS`。
 */
import { actorSiteGroupOf, ACTOR_SITE_GROUP_LABELS, ACTOR_SITE_GROUPS, type ActorSiteGroup } from '../../shared/records/actorSiteGroup';
import { orderActorSiteCounts } from '../../shared/records/actorSource';

/** 按类别汇总演员数（顺序走 shared 那份类别顺序，0 的不显示）。 */
export function homeActorGroupCounts(bySite: Record<string, number> | undefined): Array<{ group: ActorSiteGroup; count: number }> {
  const totals = new Map<ActorSiteGroup, number>();
  for (const { site, count } of orderActorSiteCounts(bySite)) {
    const group = actorSiteGroupOf(site);
    totals.set(group, (totals.get(group) ?? 0) + count);
  }
  return ACTOR_SITE_GROUPS.map(group => ({ group, count: totals.get(group) ?? 0 })).filter(item => item.count > 0);
}

/** 首页顶部一行摘要：只有一个类别时不啰嗦，多个类别按类别名列出。 */
export function homeActorSiteSummary(bySite: Record<string, number> | undefined): string {
  const groups = homeActorGroupCounts(bySite);
  if (groups.length === 0) return '演员 0';
  if (groups.length === 1 && groups[0].group === 'jp-av') return `演员 ${groups[0].count}`;
  return groups.map(item => `${ACTOR_SITE_GROUP_LABELS[item.group]} 演员 ${item.count}`).join(' · ');
}

/** 首页演员概览的逐类别条目。 */
export function homeActorSiteItems(bySite: Record<string, number> | undefined): string {
  return homeActorGroupCounts(bySite)
    .map(item => `<div class="stat-item" data-stat="site-${item.group}"><span class="stat-value">${item.count}</span><span class="stat-label">${ACTOR_SITE_GROUP_LABELS[item.group]} 演员</span></div>`)
    .join('\n                    ');
}
