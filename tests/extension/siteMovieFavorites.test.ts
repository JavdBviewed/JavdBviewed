/** @file siteMovieFavorites.test.ts @description 收藏查询不依赖来源head，关联权威与分页边界 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { querySiteMovieFavorites } from '../../apps/extension/src/features/workMetadata/siteMovieFavorites';
import { parseSiteFavoriteQuery } from '../../apps/extension/src/shared/protocols/siteMovieFavorites';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { parseSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
const row = (id: string, isFavorite = true): SiteMovieRecord => { const ref = { siteId: 'future-site', kind: 'movie' as const, externalId: id }; return { ref, key: siteMovieKey(ref), schemaVersion: 1, status: 'want', isFavorite, updatedAt: 1, bindingRevision: 0 }; };
it('shows state-only favorites on an unregistered site and never infers same-code legacy association', async () => {
  const legacy = vi.fn(); const result = await querySiteMovieFavorites({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 }, { scan: async () => ({ records: [row('ABC-001')], hasMore: false }), getLegacyMany: legacy });
  expect(result.items).toMatchObject([{ ref: { siteId: 'future-site' }, status: 'want', authority: 'local' }]); expect(legacy).not.toHaveBeenCalled();
});
it('uses one exact legacy batch and excludes missing, deleted or unfavorited targets', async () => {
  const records = ['old-a', 'old-a', 'missing', 'deleted', 'not-favorite'].map((legacyRecordId, i) => ({ ...row(String(i)), legacyRecordId }));
  const getLegacyMany = vi.fn(async () => [{ id: 'old-a', isFavorite: true, status: 'viewed' as const, title: 'Saved', createdAt: 1, updatedAt: 2 }, { id: 'deleted', isFavorite: true, deletedAt: 2, status: 'want' as const, title: 'Deleted', createdAt: 1, updatedAt: 2 }, { id: 'not-favorite', isFavorite: false, status: 'want' as const, title: 'Other', createdAt: 1, updatedAt: 2 }]);
  const result = await querySiteMovieFavorites({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 }, { scan: async () => ({ records, hasMore: false }), getLegacyMany });
  expect(getLegacyMany).toHaveBeenCalledOnce(); expect(getLegacyMany).toHaveBeenCalledWith(['old-a', 'missing', 'deleted', 'not-favorite']);
  expect(result.items).toHaveLength(2); expect(result.items[0]).toMatchObject({ status: 'viewed', title: 'Saved', authority: 'legacy' });
});
it('continues an empty scan window and resumes after the last returned match, not after the whole scanned batch', async () => {
  const records = [row('1', false), row('2'), row('3')]; const scan = vi.fn(async () => ({ records, hasMore: false }));
  const query = { type: 'SITE_MOVIE:QUERY_FAVORITES' as const, limit: 1 };
  expect(await querySiteMovieFavorites(query, { scan, getLegacyMany: vi.fn() })).toMatchObject({ items: [{ key: records[1].key }], nextCursor: records[1].key });
  expect(await querySiteMovieFavorites(query, { scan: async () => ({ records: [row('1', false)], hasMore: true }), getLegacyMany: vi.fn() })).toEqual({ items: [], nextCursor: records[0].key });
});
it('rejects invalid query shapes and canonical cursor aliases', () => {
  const base = { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 };
  expect(parseSiteFavoriteQuery({ ...base, after: row('A').key })).toMatchObject({ after: row('A').key });
  for (const bad of [{ ...base, limit: 0 }, { ...base, limit: 51 }, { ...base, filters: {} }, { ...base, after: '["site",1,"future-site","movie","A","extra"]' }]) expect(() => parseSiteFavoriteQuery(bad)).toThrow();
});
it('includes local favorites in the independent backup and rejects nonboolean or invalid timestamp fields', () => {
  const backup = sourceBackupFixture(); Object.assign(backup.movieStates[0], { isFavorite: true, favoritedAt: 4 });
  expect(parseSourceLibraryBackup(JSON.stringify(backup)).movieStates[0]).toMatchObject({ isFavorite: true, favoritedAt: 4 });
  for (const invalid of [{ isFavorite: 'true' }, { favoritedAt: -1 }]) { const bad = structuredClone(backup); Object.assign(bad.movieStates[0], invalid); expect(() => parseSourceLibraryBackup(JSON.stringify(bad))).toThrow(); }
});
it('uses the exact page target for an existing source favorite and preserves the displayed write target', async () => {
  const local = { ...row('AbC123'), ref: { siteId: 'javdb', kind: 'movie' as const, externalId: 'AbC123' }, bindingRevision: 0 };
  local.key = siteMovieKey(local.ref);
  const old = { id: 'original', title: 'Saved', status: 'viewed' as const, isFavorite: true, createdAt: 1, updatedAt: 2 };
  const findSourceLegacy = vi.fn(async () => new Map([[local.key, old]]));
  const result = await querySiteMovieFavorites({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 }, { scan: async () => ({ records: [local], hasMore: false }), getLegacyMany: vi.fn(), findSourceLegacy });
  expect(result.items).toMatchObject([{ status: 'viewed', authority: 'legacy', expectedSourceRecordId: 'original' }]);expect(findSourceLegacy).toHaveBeenCalledOnce();
  const unbound = { ...local, bindingRevision: 1 };findSourceLegacy.mockClear();
  expect((await querySiteMovieFavorites({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 }, { scan: async () => ({ records: [unbound], hasMore: false }), getLegacyMany: vi.fn(), findSourceLegacy })).items).toMatchObject([{ status: 'want', authority: 'local' }]);
  expect(findSourceLegacy).not.toHaveBeenCalled();
});
