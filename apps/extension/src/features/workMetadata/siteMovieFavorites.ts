/** @file siteMovieFavorites.ts @description 收藏页投影按准确关联读取，不推断跨站身份 @module features/workMetadata */
import type { SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SiteFavoritePage, SiteFavoriteQuery } from '../../shared/protocols/siteMovieFavorites';
import type { VideoRecord } from '../../types';
interface Dependencies {
  scan(after?: string): Promise<{ records: SiteMovieRecord[]; hasMore: boolean }>;
  getLegacyMany(ids: string[]): Promise<(VideoRecord | undefined)[]>;
}
export async function querySiteMovieFavorites(query: SiteFavoriteQuery, deps: Dependencies): Promise<SiteFavoritePage> {
  const batch = await deps.scan(query.after);
  const ids = [...new Set(batch.records.flatMap(row => row.legacyRecordId ? [row.legacyRecordId] : []))];
  const legacy = new Map((ids.length ? await deps.getLegacyMany(ids) : []).filter((row): row is VideoRecord => !!row).map(row => [row.id, row]));
  const items: SiteFavoritePage['items'] = [];
  let processed = 0;
  for (const row of batch.records) {
    processed++;
    const old = row.legacyRecordId ? legacy.get(row.legacyRecordId) : undefined;
    const isFavorite = row.legacyRecordId ? !!old && !old.deletedAt && old.isFavorite === true : row.isFavorite === true;
    if (isFavorite) items.push({ key: row.key, ref: row.ref, title: old?.title || row.title, status: old?.status ?? row.status,
      bindingRevision: row.bindingRevision, authority: row.legacyRecordId ? 'legacy' : 'local' });
    if (items.length >= query.limit) break;
  }
  const next = processed < batch.records.length || batch.hasMore;
  return { items, nextCursor: next && processed ? batch.records[processed - 1].key : null };
}
