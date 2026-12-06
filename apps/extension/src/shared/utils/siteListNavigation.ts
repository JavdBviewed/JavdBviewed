/** @file siteListNavigation.ts @description 本地清单成员视图的可恢复Dashboard路由 @module shared/utils */
import { validateSiteMovieListIds } from '../protocols/siteMovie';
export function sourceListHash(listId?: string): string { return '#tab-sources/lists' + (listId ? '/' + encodeURIComponent(listId) : ''); }
export function parseSourceListHash(hash: string): { listId?: string } | undefined {
 const match = /^#tab-sources\/lists(?:\/([^/]+))?$/.exec(hash);
 if (!match) return;
 if (!match[1]) return {};
 try { const listId = decodeURIComponent(match[1]);validateSiteMovieListIds([listId]);return { listId }; } catch { return; }
}
/**
 * 「按站点看清单」这一段的落点：收藏中心（信息库 → 收藏中心）内的一个分类。
 * 12-06 从已撤下入口的「来源资料」页搬过来，路由跟着改落点，刷新后仍停在同一份清单上。
 */
export function siteListBrowserHash(listId?: string): string { return '#tab-lists/sites' + (listId ? '/' + encodeURIComponent(listId) : ''); }
export function parseSiteListBrowserHash(hash: string): { listId?: string } | undefined {
 const match = /^#tab-lists\/sites(?:\/([^/]+))?$/.exec(hash);
 if (!match) return;
 if (!match[1]) return {};
 try { const listId = decodeURIComponent(match[1]);validateSiteMovieListIds([listId]);return { listId }; } catch { return; }
}
