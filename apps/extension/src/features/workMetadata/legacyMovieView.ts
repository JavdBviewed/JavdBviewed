/** 旧记录权威的展示投影；不复制字段到来源记录。 */
import { normalizeMediaStateOverrides } from '../media';
import type { SiteMovieMedia, SiteMovieSharedInfo, SiteMovieView } from '../../shared/protocols/siteMovie';
import type { VideoRecord } from '../../types';
function sharedInfo(record: VideoRecord): SiteMovieSharedInfo {
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
  return { isFavorite: record.isFavorite === true, tags: strings(record.tags), userTags: strings(record.userTags),
    ...(typeof record.notes === 'string' && record.notes ? { notes: record.notes } : {}),
    ...(typeof record.userNotes === 'string' && record.userNotes ? { userNotes: record.userNotes } : {}),
    ...(typeof record.userRating === 'number' && Number.isFinite(record.userRating) ? { userRating: record.userRating } : {}),
  };
}
export function legacyMovieView(base: Pick<SiteMovieView, 'ref' | 'bindingRevision' | 'updatedAt'>, id: string, old: VideoRecord | undefined, media: SiteMovieMedia | undefined, includeDetails: boolean, via?: 'same-source' | 'proven-identity'): SiteMovieView {
  const origin = via ? { via } : {};
  if (!old || old.deletedAt) return { ...base, status: null, isFavorite: null, listIds: null, authority: { kind: 'unavailable', legacyRecordId: id, ...origin } };
  const pinned = normalizeMediaStateOverrides(old.mediaStateOverrides);
  return { ...base, status: old.status, listIds: old.listIds ?? [], isFavorite: old.isFavorite === true, updatedAt: old.updatedAt,
    authority: { kind: 'legacy', legacyRecordId: old.id, title: old.title, ...origin },
    media: media ?? { state: 'unavailable', ...(pinned ? { pinned } : {}) },
    ...(includeDetails ? { shared: sharedInfo(old) } : {}),
  };
}
