import { canResolveExactSource } from './exactSourceReference';
/** @file siteMovieFavorites.ts @description 收藏页投影按准确关联读取，不推断跨站身份 @module features/workMetadata */
import { sourceWriteExpectation, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SiteFavoritePage, SiteFavoriteQuery } from '../../shared/protocols/siteMovieFavorites';
import type { VideoRecord } from '../../types';
interface Dependencies {
  projectAutomatic?(rows: SiteMovieRecord[]): Promise<Map<string, import('../../shared/protocols/siteMovie').SiteMovieView>>;
  findSourceLegacy?(refs: import('../../shared/protocols/siteMovie').SiteMovieRef[]): Promise<Map<string, VideoRecord | null>>;
  scan(after?: string): Promise<{ records: SiteMovieRecord[]; hasMore: boolean }>;
  getLegacyMany(ids: string[]): Promise<(VideoRecord | undefined)[]>;
}
export async function querySiteMovieFavorites(query: SiteFavoriteQuery, deps: Dependencies): Promise<SiteFavoritePage> {
  const batch = await deps.scan(query.after);
  const refs = batch.records.filter(canResolveExactSource).map(row => row.ref);
  const sources = refs.length && deps.findSourceLegacy ? await deps.findSourceLegacy(refs) : new Map<string, VideoRecord | null>();
  const ids = [...new Set(batch.records.flatMap(row => row.legacyRecordId ? [row.legacyRecordId] : []))];
  const legacy = new Map((ids.length ? await deps.getLegacyMany(ids) : []).filter((row): row is VideoRecord => !!row).map(row => [row.id, row]));
  const automatic = deps.projectAutomatic ? await deps.projectAutomatic(batch.records) : new Map();
  const items: SiteFavoritePage['items'] = [];
  let processed = 0;
  for (const row of batch.records) {
    processed++;
    const source = canResolveExactSource(row) ? sources.get(row.key) : undefined;
    const exact = source || undefined;
    const old = row.legacyRecordId ? legacy.get(row.legacyRecordId) : exact;
    const grouped = !row.legacyRecordId ? automatic.get(row.key) : undefined;
    const isFavorite = grouped ? grouped.isFavorite === true || grouped.group?.conflicts.favorite === true : row.legacyRecordId || exact ? !!old && !old.deletedAt && old.isFavorite === true : row.isFavorite === true;
    if (isFavorite) items.push({ key: row.key, ref: row.ref, title: old?.title || row.title, status: grouped ? grouped.status : old ? old.status : row.status, ...(grouped?.group ? { group: grouped.group } : {}),
      bindingRevision: grouped?.bindingRevision ?? row.bindingRevision, authority: row.legacyRecordId || exact || grouped?.authority.kind === 'legacy' ? 'legacy' : 'local', ...(grouped ? sourceWriteExpectation(grouped) : exact ? { expectedSourceRecordId: exact.id } : {}) });
    if (items.length >= query.limit) break;
  }
  const next = processed < batch.records.length || batch.hasMore;
  return { items, nextCursor: next && processed ? batch.records[processed - 1].key : null };
}
