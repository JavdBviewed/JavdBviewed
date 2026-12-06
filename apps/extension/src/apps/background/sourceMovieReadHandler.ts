import { readSourceWorkGroup } from '../../features/workMetadata/sourceWorkGroup';
import { createSourceIdentityProfile } from '../shared/sourceIdentityProfile';
import { resolveSourceIdentity } from '../../features/workMetadata/sourceIdentity';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { readSourceProjectionMembers } from '../../platform/storage/sourceProjectionStore';
import { projectSourceFields } from '../../features/workMetadata';
/** @file sourceMovieReadHandler.ts @description 仅Dashboard可检索整库来源 @module apps/background */
import { parseSourceMovieRead, type SourceMovieReadResponse } from '../../shared/protocols/sourceMovieQuery';
import { querySourceMovies, readSourceMovieIdentityContext } from '../../platform/storage/sourceMovieStore';
import { isDashboardSenderAllowed as isSourceLibrarySenderAllowed } from '../../platform/browser/dashboardSender';
export { isSourceLibrarySenderAllowed };
export async function handleSourceMovieRead(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceMovieReadResponse> {
  if (!isSourceLibrarySenderAllowed(sender)) return {success:false,error:'来源资料只能在扩展自己的界面里查看'};
  try {
    const request = parseSourceMovieRead(message);
    if (request.type === 'SOURCE_MOVIE:PROJECT') {
      const profile = createSourceIdentityProfile(createContentSiteRegistry(await getSettings()));
      const group = await readSourceProjectionMembers(request.key, (ref, reader) => readSourceWorkGroup(ref, reader, profile));
      return { success: true, projection: group ? { anchorKey: request.key, basis: group.basis, members: group.members, sourceCount: group.heads.length, fields: projectSourceFields(group.heads), conflicts: group.conflicts?.length ? group.conflicts : undefined } : null };
    }
    if (request.type === 'SOURCE_MOVIE:QUERY') return { success: true, page: await querySourceMovies(request) };
    const { head, heads } = await readSourceMovieIdentityContext(request.key);
    if (!head) return { success: true, head: null };
    const registry = createContentSiteRegistry(await getSettings());
    const identity = resolveSourceIdentity(head.ref, heads, createSourceIdentityProfile(registry));
    return { success: true, head, identity };
  } catch { return {success:false,error:'来源资料读取失败，请重新搜索或重试'}; }
}
