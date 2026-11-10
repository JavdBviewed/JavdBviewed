/** @file siteListNavigation.ts @description 本地清单成员视图的可恢复Dashboard路由 @module shared/utils */
import { validateSiteMovieListIds } from '../protocols/siteMovie';
export function sourceListHash(listId?: string): string { return '#tab-sources/lists' + (listId ? '/' + encodeURIComponent(listId) : ''); }
export function parseSourceListHash(hash: string): { listId?: string } | undefined {
 const match = /^#tab-sources\/lists(?:\/([^/]+))?$/.exec(hash);
 if (!match) return;
 if (!match[1]) return {};
 try { const listId = decodeURIComponent(match[1]);validateSiteMovieListIds([listId]);return { listId }; } catch { return; }
}
