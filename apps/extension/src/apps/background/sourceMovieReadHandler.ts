/** @file sourceMovieReadHandler.ts @description 仅Dashboard可检索整库来源 @module apps/background */
import { parseSourceMovieRead, type SourceMovieReadResponse } from '../../shared/protocols/sourceMovieQuery';
import { querySourceMovies, readSourceMovie } from '../../platform/storage/sourceMovieStore';
export function isSourceLibrarySenderAllowed(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url || sender.frameId !== 0) return false;
  try {
    const url = new URL(sender.url); const expected = new URL(chrome.runtime.getURL('dashboard/dashboard.html'));
    return url.protocol === expected.protocol && url.host === expected.host && url.pathname === expected.pathname
      && !url.search && (sender.origin === undefined || sender.origin === `${expected.protocol}//${expected.host}`);
  } catch { return false; }
}
export async function handleSourceMovieRead(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceMovieReadResponse> {
  if (!isSourceLibrarySenderAllowed(sender)) return {success:false,error:'请在拓展的来源资料页查看'};
  try {
    const request = parseSourceMovieRead(message);
    return request.type === 'SOURCE_MOVIE:QUERY' ? {success:true,page:await querySourceMovies(request)} : {success:true,head:await readSourceMovie(request.key)};
  } catch { return {success:false,error:'来源资料读取失败，请重新搜索或重试'}; }
}
