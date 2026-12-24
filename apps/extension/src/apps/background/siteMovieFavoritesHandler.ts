import { projectAutomaticMovieRecords } from './automaticMovieState';
import { findSourceLegacy } from './exactSourceLegacy';
/** @file siteMovieFavoritesHandler.ts @description 收藏汇总只允许Dashboard顶层查询 @module apps/background */
import { isSourceLibrarySenderAllowed } from './sourceMovieReadHandler';
import { parseSiteFavoriteQuery, type SiteFavoriteResponse } from '../../shared/protocols/siteMovieFavorites';
import { querySiteMovieFavorites } from '../../features/workMetadata/siteMovieFavorites';
import { scanSiteMovieRecords } from '../../platform/storage/siteMovieStore';
import { viewedGetMany } from '../../platform/storage/indexedDb';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
export async function handleSiteMovieFavorites(message: unknown, sender: chrome.runtime.MessageSender): Promise<SiteFavoriteResponse> {
  if (!isSourceLibrarySenderAllowed(sender)) return { success: false, error: '扩展收藏只能在扩展自己的界面里查看' };
  try {
    const page = await querySiteMovieFavorites(parseSiteFavoriteQuery(message), { projectAutomatic: projectAutomaticMovieRecords, findSourceLegacy, scan: scanSiteMovieRecords, getLegacyMany: viewedGetMany });
    return { success: true, page };
  } catch (error) {
    recordLogCenter('WARN', '[BG] 收藏汇总读取失败', { error: describeLogError(error) });
    return { success: false, error: '收藏读取失败，请重试' };
  }
}
