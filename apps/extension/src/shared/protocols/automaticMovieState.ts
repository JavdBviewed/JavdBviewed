/** 自动来源状态快照仅在本机服务间传递，页面只收到摘要token。 */
import type { SiteMovieRecord, SiteMovieRef } from './siteMovie';
import type { SourceMovieHead } from './sourceMovie';
export interface AutomaticMovieSnapshot {
  members: Array<{ ref: SiteMovieRef; state: SiteMovieRecord | null }>;
  heads: SourceMovieHead[];
  subjects?: Array<{ ref: SiteMovieRef; state: SiteMovieRecord | null }>;
}
