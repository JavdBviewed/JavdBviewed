import { readSourceProjectionMembers } from '../../platform/storage/sourceProjectionStore';
import { projectSourceFields } from '../../features/workMetadata';
/** @file sourceMovieReadHandler.ts @description 仅Dashboard可检索整库来源 @module apps/background */
import { parseSourceMovieRead, type SourceMovieReadResponse } from '../../shared/protocols/sourceMovieQuery';
import { querySourceMovies, readSourceMovie } from '../../platform/storage/sourceMovieStore';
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
    return request.type === 'SOURCE_MOVIE:QUERY' ? {success:true,page:await querySourceMovies(request)} : {success:true,head:await readSourceMovie(request.key)};
  } catch { return {success:false,error:'来源资料读取失败，请重新搜索或重试'}; }
}
