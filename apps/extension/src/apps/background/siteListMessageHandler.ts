import { projectAutomaticMovieRecords } from './automaticMovieState';
import { findSourceLegacy } from './exactSourceLegacy';
/** @file siteListMessageHandler.ts @description Dashboard本地清单成员读取与移除 @module apps/background */
import { isSourceLibrarySenderAllowed } from './sourceMovieReadHandler';
import { parseSiteListRequest, type SiteListResponse } from '../../shared/protocols/siteMovieLists';
import { isLocalMovieList } from '../../shared/protocols/siteMovie';
import { querySiteMovieList } from '../../features/workMetadata/siteMovieLists';
import { scanSiteMovieRecords } from '../../platform/storage/siteMovieStore';
import { listsGet, listsGetAll, viewedPatchListIds, viewedQuery } from '../../platform/storage/indexedDb';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
export async function patchLocalLegacyList(id: string, listId: string, included: boolean) {
 const result = await viewedPatchListIds(id, listId, included ? 'add' : 'remove', { requireLocalList: true });
 if (!result.record) throw new Error('关联记录已删除或不存在');
 return result.record;
}
export async function handleSiteListMessage(message: unknown, sender: chrome.runtime.MessageSender): Promise<SiteListResponse> {
 if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '请在拓展中管理清单' };
 try {
  const request = parseSiteListRequest(message);
  if (request.type === 'SITE_LIST:OPTIONS') return { success: true, lists: (await listsGetAll()).filter(isLocalMovieList).map(({ id, name }) => ({ id, name })) };
  if (request.type === 'SITE_LIST:REMOVE_LEGACY') { await patchLocalLegacyList(request.videoId, request.listId, false); return { success: true }; }
  const page = await querySiteMovieList(request, { projectAutomatic: projectAutomaticMovieRecords, findSourceLegacy, getList: listsGet, scan: scanSiteMovieRecords,
   legacyPage: async (listId, offset, limit) => { const result = await viewedQuery({ listIds: [listId], offset, limit }); return { items: result.items, hasMore: offset + result.items.length < result.total }; },
  });
  return { success: true, page };
 } catch (error) {
  recordLogCenter('WARN', '[BG] 清单读取或修改失败', { error: describeLogError(error) });
  return { success: false, error: error instanceof Error && error.message === '本地清单已删除或不可用' ? error.message : '清单读取或修改失败，请刷新后重试' };
 }
}
