/** @file siteMovieMedia.ts @description 用既有共享模型读取关联影片媒体状态，不返回服务器或文件信息 @module features/workMetadata */
import { buildMediaStateHitMap, getMediaStateRecordKey, normalizeMediaStateOverrides } from '../media';
import { normalizeDrive115LibraryState } from '../drive115/mediaLibrary';
import { parseLocalMediaLibraryIndex } from '../localMediaLibrary';
import type { EmbyLibraryIndex } from '../embyLibrary/types';
import type { VideoRecord } from '../../types';
import type { SiteMovieMedia } from '../../shared/protocols/siteMovie';
export interface SiteMovieMediaInput { embyIndex?: unknown; drive115State?: unknown; localState?: unknown; servers: unknown; watchEvidence?: unknown }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function createSiteMovieMediaReader(load: () => Promise<SiteMovieMediaInput>) {
  return async (records: VideoRecord[]): Promise<Map<string, SiteMovieMedia>> => {
    if (!records.length) return new Map();
    const input = await load();
    if (input.embyIndex != null && (!object(input.embyIndex) || !object(input.embyIndex.entries))) throw new Error('媒体索引无效');
    if (input.drive115State != null && (!object(input.drive115State) || input.drive115State.version !== 1 || !Array.isArray(input.drive115State.entries))) throw new Error('媒体索引无效');
    const localState = parseLocalMediaLibraryIndex(input.localState);
    if (input.localState != null && !localState) throw new Error('媒体索引无效');
    const hits = buildMediaStateHitMap({ records, embyIndex: input.embyIndex as EmbyLibraryIndex | null | undefined,
      drive115State: normalizeDrive115LibraryState(input.drive115State), localState, servers: input.servers, watchEvidence: input.watchEvidence });
    return new Map(records.map(record => {
      const hit = hits.get(getMediaStateRecordKey(record));
      const pinned = normalizeMediaStateOverrides(record.mediaStateOverrides);
      return [record.id, { state: 'ready', inLibrary: hit?.inLibrary ?? false, realWatched: hit?.realWatched ?? false,
        ...(pinned ? { pinned } : {}) }];
    }));
  };
}
