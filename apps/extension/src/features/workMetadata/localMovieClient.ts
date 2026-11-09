/**
 * @file localMovieClient.ts
 * @description 本地影片状态的后台消息客户端
 * @module features/workMetadata
 */
import { sendRuntimeMessage } from '../../platform/browser/runtimeMessages';
import type { SiteMovieRequest, SiteMovieResponse, SiteMovieResult } from '../../shared/protocols/siteMovie';
export async function requestLocalMovie(request: SiteMovieRequest): Promise<SiteMovieResult> {
  const response = await sendRuntimeMessage<SiteMovieResponse>(request);
  if (!response || response.success !== true) throw new Error(response && !response.success ? response.error : '无法读取影片状态，请刷新后重试');
  return response;
}
