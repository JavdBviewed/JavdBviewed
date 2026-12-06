/** @file siteListNavigation.ts @description 本地清单成员视图的可恢复Dashboard路由 @module shared/utils */
import { validateSiteMovieListIds } from '../protocols/siteMovie';
/**
 * 「按站点看清单」这一段的落点：收藏中心（信息库 → 收藏中心）内的一个分类。
 * 12-06 从「来源资料」页搬过来；12-07 那页整页删除后，旧地址 #tab-sources/lists/<清单>
 * 由 dashboard/tabs/navModel.ts 显式转到这里，不再静默落回首页。
 */
export function siteListBrowserHash(listId?: string): string { return '#tab-lists/sites' + (listId ? '/' + encodeURIComponent(listId) : ''); }
export function parseSiteListBrowserHash(hash: string): { listId?: string } | undefined {
 const match = /^#tab-lists\/sites(?:\/([^/]+))?$/.exec(hash);
 if (!match) return;
 if (!match[1]) return {};
 try { const listId = decodeURIComponent(match[1]);validateSiteMovieListIds([listId]);return { listId }; } catch { return; }
}
