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
  if (!isSourceLibrarySenderAllowed(sender)) return {success:false,error:'请在拓展的来源资料页查看'};
  try {
    const request = parseSourceMovieRead(message);
    if (request.type === 'SOURCE_MOVIE:PROJECT') {
      const group = await readSourceProjectionMembers(request.key);
      return { success: true, projection: group ? { anchorKey: request.key, basis: group.basis, members: group.members, sourceCount: group.heads.length, fields: projectSourceFields(group.heads) } : null };
    }
    if (request.type === 'SOURCE_MOVIE:QUERY') return { success: true, page: await querySourceMovies(request) };
    const { head, heads } = await readSourceMovieIdentityContext(request.key);
    if (!head) return { success: true, head: null };
    const registry = createContentSiteRegistry(await getSettings());
    const identity = resolveSourceIdentity(head.ref, heads, source => {
      const match = registry.resolve(source.sourceUrl);
      if ('snapshot' in match || match.adapter.siteId !== source.ref.siteId) return undefined;
      const route = match.adapter.classifyRoute(match.url);
      return route?.kind === 'detail' && route.mainId === source.ref.externalId && source.identity
        ? match.adapter.identityClass?.(source.identity, source.ref) : undefined;
    });
    return { success: true, head, identity };
  } catch { return {success:false,error:'来源资料读取失败，请重新搜索或重试'}; }
}
