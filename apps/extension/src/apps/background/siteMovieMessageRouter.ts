import { projectAutomaticMovieViews, changeAutomaticMovie } from './automaticMovieState';
import { withSourceMovieRelationWrite } from '../../platform/storage/sourceMovieRelationLock';
import { findSourceLegacy, patchSourceLegacy } from './exactSourceLegacy';
import { searchSourceTargets, sourceTargetExists } from './sourceTargetSearch';
import { readSiteMovieMedia } from './siteMovieMediaReader';
/**
 * @file siteMovieMessageRouter.ts
 * @description 根据真实发送页校验多站点本地状态操作
 * @module apps/background
 */
import { handleSiteListMessage, patchLocalLegacyList } from './siteListMessageHandler';
import { refreshSiteListLayout } from './siteListLayoutHandler';
import { runSiteStructureProbe, STRUCTURE_PROBE_MESSAGE_TYPE } from './siteStructureProbeHandler';
import { runStripchatFollowsCollect, STRIPCHAT_FOLLOWS_MESSAGE_TYPE } from './stripchatFollowsHandler';
import { handleSiteMovieFavorites } from './siteMovieFavoritesHandler';
import { isSourceLibrarySenderAllowed } from './sourceMovieReadHandler';
import { handleNativeWriteRequest, NATIVE_WRITE_PUBLIC_ERRORS } from './nativeWriteHandler';
import { createLocalMovieService } from '../../features/workMetadata';
import { readSiteMovie, readSiteMovies, updateSiteMovie, deleteSiteMovieRow, scanSiteMovieRecords } from '../../platform/storage/siteMovieStore';
import { countSiteMoviesBySourceSite } from '../../platform/storage/multisiteDatabase';
import { viewedGet, viewedGetMany, viewedPatchStatus, viewedPatchFavorite, viewedQuery, listsGetAll } from '../../platform/storage/indexedDb';
import { parseSiteMovieRequest, type SiteMovieRecord, type SiteMovieRef, type SiteMovieResponse , statusUpdatedEcho } from '../../shared/protocols/siteMovie';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry, type ContentRuntimeSettings } from '../shared/siteRegistry';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
const service = createLocalMovieService({
  searchSourceTargets, sourceExists: sourceTargetExists,
  projectAutomatic: projectAutomaticMovieViews, changeAutomatic: changeAutomaticMovie,
  findSourceLegacy, patchSourceLegacy, withRelationWrite: withSourceMovieRelationWrite,
  getLists: listsGetAll, setLegacyList: patchLocalLegacyList,
  readMedia: readSiteMovieMedia,
  readMany: readSiteMovies, getLegacyMany: viewedGetMany, read: readSiteMovie, update: updateSiteMovie, remove: deleteSiteMovieRow, getLegacy: viewedGet, setLegacyStatus: viewedPatchStatus, setLegacyFavorite: viewedPatchFavorite,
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
/**
 * W5b-WP1 读侧消息型：番号库合并展示用，游标循环全量扫描 movieStates 原始行。
 * 仅 dashboard 顶层可查（与收藏汇总同口径）；封顶 20000 行，超出置 truncated 由 UI 提示。
 */
const SITE_MOVIE_SCAN_LIMIT = 20000;

/**
 * 数据同步页用：番号库按站点计数（只读，不搬行、不建索引、不碰写入路径）。
 * 与 SCAN 同一道发送方校验，只回「站点名 → 条数」，一条记录内容都不出门。
 */
export async function handleSiteMovieCountBySite(sender: chrome.runtime.MessageSender): Promise<{ success: boolean; counts?: Record<string, number>; error?: string }> {
  if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '请在拓展的番号库查看站点记录' };
  try {
    return { success: true, counts: await countSiteMoviesBySourceSite() };
  } catch (error) {
    recordLogCenter('WARN', '[BG] 站点记录计数读取失败', { error: describeLogError(error) });
    return { success: false, error: '站点记录计数读取失败，请重试' };
  }
}
export async function handleSiteMovieScan(sender: chrome.runtime.MessageSender): Promise<{ success: boolean; records?: SiteMovieRecord[]; truncated?: boolean; error?: string }> {
  if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '请在拓展的番号库查看站点记录' };
  try {
    const records: SiteMovieRecord[] = [];
    let truncated = false;
    let after: string | undefined;
    for (;;) {
      const page = await scanSiteMovieRecords(after);
      records.push(...page.records);
      if (!page.hasMore) break;
      if (records.length >= SITE_MOVIE_SCAN_LIMIT) { truncated = true; break; }
      after = page.records[page.records.length - 1]?.key;
      if (!after) break;
    }
    return { success: true, records, truncated };
  } catch (error) {
    recordLogCenter('WARN', '[BG] 站点记录读取失败', { error: describeLogError(error) });
    return { success: false, error: '站点记录读取失败，请重试' };
  }
}
async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<SiteMovieResponse> {
  let requestType = 'unknown';
  try {
    const request = parseSiteMovieRequest(message);
    requestType = request.type;
    const settings = await getSettings();
    const tab = typeof sender.tab?.id === 'number' ? await chrome.tabs.get(sender.tab.id) : undefined;
    const refs = request.type === 'SITE_MOVIE:GET_MANY' ? request.refs : [request.ref];
    if (!refs.every(ref => isSiteMovieSenderAllowed(sender, ref, settings, tab?.url))) return { success: false, error: '当前页面与影片不匹配，请刷新后重试' };
    // 原站写与日志：请求由content按用户显式点击发出；后台只落日志，不代发、不自动重试。
    if (request.type === 'SITE_MOVIE:WRITE_NATIVE_FAVORITE' || request.type === 'SITE_MOVIE:READ_NATIVE_JOURNAL') {
      return await handleNativeWriteRequest(request, sender, tab?.url);
    }
    const senderUrl = new URL(sender.url!);
    const ownUrl = new URL(chrome.runtime.getURL('/'));
    const target = createContentSiteRegistry(settings).resolve(senderUrl.href);
    const includeShared = senderUrl.protocol === ownUrl.protocol && senderUrl.host === ownUrl.host
      || !('snapshot' in target) && target.adapter.classifyRoute(senderUrl)?.kind === 'detail';
    const result = await service.execute(request, { includeShared });
    if (['SITE_MOVIE:SET_LIST', 'SITE_MOVIE:SET_STATUS', 'SITE_MOVIE:SET_FAVORITE', 'SITE_MOVIE:BIND', 'SITE_MOVIE:BIND_SOURCE', 'SITE_MOVIE:UNBIND', 'SITE_MOVIE:DELETE'].includes(request.type)) {
      // 通知只携带失效信号，不在其他网页分发影片/账号内容。
      notifyOtherMovieTabs(sender);
    }
    return { success: true, ...statusUpdatedEcho(request.type), ...result };
  } catch (error) {
    recordLogCenter('ERROR', `[BG] 影片状态操作失败：${requestType}`, { error: describeLogError(error) });
    const message = error instanceof Error ? error.message : '';
    const publicErrors = ['目标来源不存在，请重新选择', '目标来源关联已变化，请重新选择', '影片状态版本超出范围', '作品来源版本无效', '作品来源或状态已变化，请刷新后重新选择', '清单参数无效', '本地清单已删除或不可用', '影片参数无效', '影片身份无效', '影片操作无效', '关联版本无效', '影片状态无效', '收藏状态无效', '影片标题无效', '请输入影片番号或标题', '关联记录无效', '关联已变化，请重新读取后操作', '关联记录已删除或不存在', '关联记录已删除或不存在，请先解除关联', '关联版本超出范围', ...NATIVE_WRITE_PUBLIC_ERRORS];
    return { success: false, error: publicErrors.includes(message) ? message : '影片状态读取或保存失败，请重试' };
  }
}
export function registerSiteMovieMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (message && typeof message === 'object' && 'type' in message && message.type === 'SITE_LIST:REFLOW') { void refreshSiteListLayout(message, sender).then(sendResponse); return true; }
    // 结构探针：只回结构，扩展自身页面发起（诊断用），不参与业务流程
    if (message && typeof message === 'object' && 'type' in message && message.type === STRUCTURE_PROBE_MESSAGE_TYPE) { void runSiteStructureProbe(message, sender).then(sendResponse); return true; }
    // StripChat 关注页采集：扩展自身页面发起、用户动作触发（无定时器），只回条目与计数
    if (message && typeof message === 'object' && 'type' in message && message.type === STRIPCHAT_FOLLOWS_MESSAGE_TYPE) { void runStripchatFollowsCollect(message, sender).then(sendResponse); return true; }
    if (message && typeof message === 'object' && 'type' in message && typeof message.type === 'string' && message.type.startsWith('SITE_LIST:')) { void handleSiteListMessage(message, sender).then(response => { if (response.success && message.type === 'SITE_LIST:REMOVE_LEGACY') notifyOtherMovieTabs(sender);sendResponse(response); }); return true; }
    if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string' || !message.type.startsWith('SITE_MOVIE:')) return false;
    if (message.type === 'SITE_MOVIE:QUERY_FAVORITES') { void handleSiteMovieFavorites(message, sender).then(sendResponse); return true; }
    if (message.type === 'SITE_MOVIE:SCAN') { void handleSiteMovieScan(sender).then(sendResponse); return true; }
    if (message.type === 'SITE_MOVIE:COUNT_BY_SITE') { void handleSiteMovieCountBySite(sender).then(sendResponse); return true; }
    void handle(message, sender).then(sendResponse); return true;
  });
}
