import { projectAutomaticMovieViews, changeAutomaticMovie } from './automaticMovieState';
import { withSourceMovieRelationWrite } from '../../platform/storage/sourceMovieRelationLock';
import { findSourceLegacy, patchSourceLegacy } from './exactSourceLegacy';
import { evidenceFromDeletionHistory, mergeWatchEvidenceStates } from '../../features/media/watchHistory';
/**
 * @file siteMovieMessageRouter.ts
 * @description 根据真实发送页校验多站点本地状态操作
 * @module apps/background
 */
import { handleSiteListMessage, patchLocalLegacyList } from './siteListMessageHandler';
import { refreshSiteListLayout } from './siteListLayoutHandler';
import { handleSiteMovieFavorites } from './siteMovieFavoritesHandler';
import { createSiteMovieMediaReader } from '../../features/workMetadata/siteMovieMedia';
import { STORAGE_KEYS } from '../../utils/config';
import { createLocalMovieService } from '../../features/workMetadata';
import { readSiteMovie, readSiteMovies, updateSiteMovie } from '../../platform/storage/siteMovieStore';
import { viewedGet, viewedGetMany, viewedPatchStatus, viewedPatchFavorite, viewedQuery, listsGetAll } from '../../platform/storage/indexedDb';
import { parseSiteMovieRequest, type SiteMovieRef, type SiteMovieResponse } from '../../shared/protocols/siteMovie';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry, type ContentRuntimeSettings } from '../shared/siteRegistry';
const service = createLocalMovieService({
  projectAutomatic: projectAutomaticMovieViews, changeAutomatic: changeAutomaticMovie,
  findSourceLegacy, patchSourceLegacy, withRelationWrite: withSourceMovieRelationWrite,
  getLists: listsGetAll, setLegacyList: patchLocalLegacyList,
  readMedia: createSiteMovieMediaReader(async () => {
    const [stored, settings] = await Promise.all([
      chrome.storage.local.get([STORAGE_KEYS.EMBY_LIBRARY_STATE, STORAGE_KEYS.DRIVE115_LIBRARY_STATE, STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE, STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, STORAGE_KEYS.MEDIA_DELETION_HISTORY]),
      getSettings(),
    ]);
    return { embyIndex: stored[STORAGE_KEYS.EMBY_LIBRARY_STATE], drive115State: stored[STORAGE_KEYS.DRIVE115_LIBRARY_STATE],
      localState: stored[STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE], servers: settings.emby?.mediaServers,
      watchEvidence: mergeWatchEvidenceStates(stored[STORAGE_KEYS.MEDIA_WATCH_EVIDENCE], evidenceFromDeletionHistory(stored[STORAGE_KEYS.MEDIA_DELETION_HISTORY])) };
  }),
  readMany: readSiteMovies, getLegacyMany: viewedGetMany, read: readSiteMovie, update: updateSiteMovie, getLegacy: viewedGet, setLegacyStatus: viewedPatchStatus, setLegacyFavorite: viewedPatchFavorite,
  searchLegacy: async query => (await viewedQuery({ search: query, includeVideoCode: true, offset: 0, limit: 20 })).items,
});
export function isSiteMovieSenderAllowed(sender: chrome.runtime.MessageSender, ref: SiteMovieRef, settings: ContentRuntimeSettings, currentTabUrl?: string): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    const extension = new URL(chrome.runtime.getURL('/'));
    if (url.protocol === extension.protocol && url.host === extension.host) return true;
    if (sender.frameId !== 0 || typeof sender.tab?.id !== 'number' || !currentTabUrl || (sender.origin !== undefined && sender.origin !== url.origin)) return false;
    const current = new URL(currentTabUrl);
    if (current.origin !== url.origin || current.pathname !== url.pathname || current.search !== url.search) return false;
    const match = createContentSiteRegistry(settings).resolve(sender.url);
    if ('snapshot' in match || match.adapter.siteId !== ref.siteId) return false;
    const route = match.adapter.classifyRoute(match.url);
    return route?.kind === 'detail' ? route.mainId === ref.externalId : !!route && ['list', 'actor', 'collection'].includes(route.kind);
  } catch { return false; }
}
export function notifyOtherMovieTabs(sender: chrome.runtime.MessageSender): void {
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) if (typeof tab.id === 'number' && tab.id !== sender.tab?.id) void chrome.tabs.sendMessage(tab.id, { type: 'SITE_MOVIE:CHANGED' }).catch(() => {});
  }).catch(() => {});
}
async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<SiteMovieResponse> {
  try {
    const request = parseSiteMovieRequest(message);
    const settings = await getSettings();
    const tab = typeof sender.tab?.id === 'number' ? await chrome.tabs.get(sender.tab.id) : undefined;
    const refs = request.type === 'SITE_MOVIE:GET_MANY' ? request.refs : [request.ref];
    if (!refs.every(ref => isSiteMovieSenderAllowed(sender, ref, settings, tab?.url))) return { success: false, error: '当前页面与影片不匹配，请刷新后重试' };
    const senderUrl = new URL(sender.url!);
    const ownUrl = new URL(chrome.runtime.getURL('/'));
    const target = createContentSiteRegistry(settings).resolve(senderUrl.href);
    const includeShared = senderUrl.protocol === ownUrl.protocol && senderUrl.host === ownUrl.host
      || !('snapshot' in target) && target.adapter.classifyRoute(senderUrl)?.kind === 'detail';
    const result = await service.execute(request, { includeShared });
    if (['SITE_MOVIE:SET_LIST', 'SITE_MOVIE:SET_STATUS', 'SITE_MOVIE:SET_FAVORITE', 'SITE_MOVIE:BIND', 'SITE_MOVIE:UNBIND'].includes(request.type)) {
      // 通知只携带失效信号，不在其他网页分发影片/账号内容。
      notifyOtherMovieTabs(sender);
    }
    return { success: true, ...result };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const publicErrors = ['影片状态版本超出范围', '作品来源版本无效', '作品来源或状态已变化，请刷新后重新选择', '清单参数无效', '本地清单已删除或不可用', '影片参数无效', '影片身份无效', '影片操作无效', '关联版本无效', '影片状态无效', '收藏状态无效', '影片标题无效', '请输入影片番号或标题', '关联记录无效', '关联已变化，请重新读取后操作', '关联记录已删除或不存在', '关联记录已删除或不存在，请先解除关联', '关联版本超出范围'];
    return { success: false, error: publicErrors.includes(message) ? message : '影片状态读取或保存失败，请重试' };
  }
}
export function registerSiteMovieMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'SITE_LIST:REFLOW') { void refreshSiteListLayout(message, sender).then(sendResponse); return true; }
    if (message && typeof message === 'object' && 'type' in message && typeof message.type === 'string' && message.type.startsWith('SITE_LIST:')) { void handleSiteListMessage(message, sender).then(response => { if (response.success && message.type === 'SITE_LIST:REMOVE_LEGACY') notifyOtherMovieTabs(sender);sendResponse(response); }); return true; }
    if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string' || !message.type.startsWith('SITE_MOVIE:')) return false;
    if (message.type === 'SITE_MOVIE:QUERY_FAVORITES') { void handleSiteMovieFavorites(message, sender).then(sendResponse); return true; }
    void handle(message, sender).then(sendResponse); return true;
  });
}
