/** @file siteListNavigation.ts @description 收藏中心内两类来源视图的可恢复Dashboard路由 @module shared/utils */
import { validateSiteMovieListIds } from '../protocols/siteMovie';
import { canonicalTabHash, toTabSlug } from './tabUrlSlugs';
/**
 * 「按站点看清单」这一段的落点：收藏中心（信息库 → 收藏中心）内的一个分类。
 * 12-06 从「来源资料」页搬过来；12-07 那页整页删除后，旧地址 #tab-sources/lists/<清单>
 * 由 dashboard/tabs/navModel.ts 显式转到这里，不再静默落回首页。
 *
 * 锚点只有一处定义：收藏中心的 tabId 是 tab-lists，地址栏写它的 slug（tabUrlSlugs.ts）。
 * 解析时先把旧锚点折成新锚点再比，改造前存的地址与比导航层重定向先到的 hashchange 监听者
 * 都还拿着 `#tab-lists/...`，不能因此认不出来。
 */
function listsHashBase(): string { return `#${toTabSlug('tab-lists')}`; }
export function siteListBrowserHash(listId?: string): string { return `${listsHashBase()}/sites` + (listId ? '/' + encodeURIComponent(listId) : ''); }
export function parseSiteListBrowserHash(hash: string): { listId?: string } | undefined {
 const canonical = canonicalTabHash(hash);
 const base = `${listsHashBase()}/sites`;
 if (canonical !== base && !canonical.startsWith(base + '/')) return;
 const rawListId = canonical.slice(base.length).replace(/^\//, '');
 if (!rawListId) return {};
 try { const listId = decodeURIComponent(rawListId);validateSiteMovieListIds([listId]);return { listId }; } catch { return; }
}
/** 收藏中心「各站的拓展收藏」这一类的子路径标识：地址、旧地址转发、页内接线都读这一处。 */
export const SITE_FAVORITES_SUB_PATH = 'favorites';
/**
 * 「各站的拓展收藏」这一类的落点：同样在收藏中心里，12-07 补回来（原先只在已删的「来源资料」页有）。
 * 旧地址 #tab-sources/favorites 由 dashboard/tabs/navModel.ts 转到这里，
 * 这样刷新与从别处贴地址回来都停在这一类，而不是被削成收藏中心的默认分类。
 */
export function siteFavoritesHash(): string { return `${listsHashBase()}/${SITE_FAVORITES_SUB_PATH}`; }
export function parseSiteFavoritesHash(hash: string): boolean { return canonicalTabHash(hash) === siteFavoritesHash(); }