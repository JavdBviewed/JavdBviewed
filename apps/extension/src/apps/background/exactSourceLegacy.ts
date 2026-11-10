/** 已注册准确原站引用与旧库读写的装配；站点知识不进入platform存储。 */
import { exactLegacySourceRef } from '../../features/workMetadata/exactSourceReference';
import type { SourceLegacyMutation } from '../../features/workMetadata/localMovieService';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import { readViewedSourceMatches } from '../../platform/storage/viewedSourceLookup';
import { viewedPatchStatus, viewedPatchFavorite, viewedPatchListIds } from '../../platform/storage/indexedDb';
import { siteMovieKey, type SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { VideoRecord } from '../../types';
async function identifier() {
  const registry = createContentSiteRegistry(await getSettings());
  return (record: VideoRecord) => { const ref = exactLegacySourceRef(record.javdbUrl, registry);return ref ? siteMovieKey(ref) : undefined; };
}
export async function findSourceLegacy(refs: SiteMovieRef[]): Promise<Map<string, VideoRecord | null>> {
  return readViewedSourceMatches(refs.map(siteMovieKey), await identifier());
}
export async function patchSourceLegacy(ref: SiteMovieRef, id: string, request: SourceLegacyMutation, guardRefs: SiteMovieRef[] = [ref]): Promise<VideoRecord> {
  const sourceGuard = { key: siteMovieKey(ref), additionalKeys: guardRefs.map(siteMovieKey), identify: await identifier() };
  if (request.type === 'SITE_MOVIE:SET_STATUS') return viewedPatchStatus(id, request.status, sourceGuard);
  if (request.type === 'SITE_MOVIE:SET_FAVORITE') return viewedPatchFavorite(id, request.isFavorite, sourceGuard);
  const result = await viewedPatchListIds(id, request.listId, request.included ? 'add' : 'remove', { requireLocalList: true, sourceGuard });
  if (!result.record) throw new Error('原站对应记录已删除或不存在');
  return result.record;
}
