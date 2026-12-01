/**
 * @file homeActorSites.ts
 * @description 首页演员数的站点口径：按来源站点分开写，不合成一个"总演员数"
 * @module dashboard/home
 */
import { actorSourceLabel } from '../../features/actors';
import { JAVDB_ACTOR_SOURCE } from '../../shared/records/actorSource';

/** 站点顺序：JavDB 恒在第一位，其余按站点名排。 */
export function sortHomeActorSites(bySite: Record<string, number> | undefined): Array<{ site: string; count: number }> {
  const entries = Object.entries(bySite ?? {});
  const sites = new Set<string>(entries.map(([site]) => site));
  if (sites.size === 0) sites.add(JAVDB_ACTOR_SOURCE);
  const ordered = Array.from(sites).sort((a, b) => {
    if (a === JAVDB_ACTOR_SOURCE) return -1;
    if (b === JAVDB_ACTOR_SOURCE) return 1;
    return a.localeCompare(b);
  });
  return ordered.map(site => ({ site, count: entries.find(([key]) => key === site)?.[1] ?? 0 }));
}

/** 首页顶部一行摘要：只有一个站点时不啰嗦，多个站点按站点名列出。 */
export function homeActorSiteSummary(bySite: Record<string, number> | undefined): string {
  const sites = sortHomeActorSites(bySite).filter(item => item.count > 0);
  if (sites.length === 0) return '演员 0';
  if (sites.length === 1 && sites[0].site === JAVDB_ACTOR_SOURCE) return `演员 ${sites[0].count}`;
  return sites.map(item => `${actorSourceLabel(item.site)} 演员 ${item.count}`).join(' · ');
}

/** 首页演员概览的逐站点条目。 */
export function homeActorSiteItems(bySite: Record<string, number> | undefined): string {
  return sortHomeActorSites(bySite)
    .map(({ site, count }) => `<div class="stat-item" data-stat="site-${site}"><span class="stat-value">${count}</span><span class="stat-label">${actorSourceLabel(site)} 演员</span></div>`)
    .join('\n                    ');
}
