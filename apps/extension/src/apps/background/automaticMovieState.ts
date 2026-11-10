/** 共享状态装配；身份事务内只运行已装配的纯解析，不等待设置或WebCrypto。 */
import { readAutomaticMovieSnapshots, writeAutomaticMovieSnapshot } from '../../platform/storage/automaticMovieStateStore';
import { readProvenSourceMembers } from '../../features/workMetadata/provenSourceMembers';
import { createAutomaticMovieService } from '../../features/workMetadata/automaticMovieService';
import { createSourceIdentityProfile } from '../shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import { findSourceLegacy, patchSourceLegacy } from './exactSourceLegacy';
import { readSiteMovieMedia } from './siteMovieMediaReader';
import { listsGetAll } from '../../platform/storage/indexedDb';
import type { SourceAutomaticMemberReader } from '../../shared/protocols/sourceMovieProjection';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieSingleRequest, type SiteMovieView } from '../../shared/protocols/siteMovie';
function service() {
  let resolvePromise: Promise<SourceAutomaticMemberReader> | undefined;
  const resolver = () => resolvePromise ??= getSettings().then(settings => {
    const profile = createSourceIdentityProfile(createContentSiteRegistry(settings));
    return (head: Parameters<typeof readProvenSourceMembers>[0], reader: Parameters<typeof readProvenSourceMembers>[1]) => readProvenSourceMembers(head, reader, profile);
  });
  return createAutomaticMovieService({
    readSnapshots: async refs => readAutomaticMovieSnapshots(refs, await resolver()),
    writeSnapshot: async (ref, mutate) => writeAutomaticMovieSnapshot(ref, await resolver(), mutate),
    findLegacy: findSourceLegacy, patchLegacy: patchSourceLegacy, getLists: () => listsGetAll(), readMedia: readSiteMovieMedia,
  });
}
export async function projectAutomaticMovieViews(views: SiteMovieView[], includeDetails = true): Promise<SiteMovieView[]> {
  return service().projectViews(views, includeDetails);
}
export async function changeAutomaticMovie(request: SiteMovieSingleRequest, current: SiteMovieRecord, includeDetails = true) {
  return service().change(request, current, includeDetails);
}
/** 在收藏/清单筛选之前读取共享选择，目录批读不传用户备注。 */
export async function projectAutomaticMovieRecords(rows: SiteMovieRecord[]): Promise<Map<string, SiteMovieView>> {
  const views = await projectAutomaticMovieViews(rows.filter(row => !row.legacyRecordId).map(row => ({ ref: row.ref, status: row.status, updatedAt: row.updatedAt, bindingRevision: row.bindingRevision, authority: { kind: 'local' } })), false);
  return new Map(views.filter(value => value.group).map(value => [siteMovieKey(value.ref), value]));
}
