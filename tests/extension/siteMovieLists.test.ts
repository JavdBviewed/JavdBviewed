/** @file siteMovieLists.test.ts @description 同一清单中的旧影片与独立来源、分页及失效保护 @module tests/extension */
import { expect, it } from 'vitest';
import { querySiteMovieList } from '../../apps/extension/src/features/workMetadata/siteMovieLists';
import { parseSiteListRequest } from '../../apps/extension/src/shared/protocols/siteMovieLists';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
const list = { id: 'L', name: 'Collection', type: 'local' as const, source: 'local' as const, createdAt: 1, updatedAt: 1 };
const row = (id: string, patch: Partial<SiteMovieRecord> = {}): SiteMovieRecord => { const ref = { siteId: 'future-site', kind: 'movie' as const, externalId: id }; return { key: siteMovieKey(ref), schemaVersion: 1, ref, status: 'want', updatedAt: 1, bindingRevision: 0, listIds: ['L'], ...patch }; };
it('combines old members and independent sources without duplicating bound records', async () => {
 const page = await querySiteMovieList({ type: 'SITE_LIST:QUERY', listId: 'L', limit: 25 }, { getList: async () => list, legacyPage: async () => ({ items: [{ id: 'old', title: 'Old', status: 'viewed', createdAt: 1, updatedAt: 1 }], hasMore: false }), scan: async () => ({ records: [row('one'), row('bound', { legacyRecordId: 'old', bindingRevision: 1 }), row('other', { listIds: ['other'] })], hasMore: false }) });
 expect(page.items.map(x => x.kind)).toEqual(['legacy', 'source']); expect(page.items[1]).toMatchObject({ ref: { siteId: 'future-site', externalId: 'one' } }); expect(page.nextCursor).toBeNull();
});
it('keeps an exclusive source continuation across empty filtered windows', async () => {
 const empty = row('empty', { listIds: [] }); const query = { type: 'SITE_LIST:QUERY' as const, listId: 'L', limit: 1, cursor: { listId: 'L', stage: 'source' as const } };
 const page = await querySiteMovieList(query, { getList: async () => list, legacyPage: async () => { throw new Error('No legacy rescan'); }, scan: async () => ({ records: [empty], hasMore: true }) });
 expect(page.items).toEqual([]); expect(page.nextCursor).toEqual({ listId: 'L', stage: 'source', after: empty.key });
});
it.each([undefined, { ...list, deletedAt: 2 }, { ...list, source: 'javdb' as const }])('rejects unavailable or source-native lists', async candidate => {
 await expect(querySiteMovieList({ type: 'SITE_LIST:QUERY', listId: 'L', limit: 25 }, { getList: async () => candidate, legacyPage: async () => { throw new Error('No read'); }, scan: async () => { throw new Error('No read'); } })).rejects.toThrow('清单');
});
it('rejects cross-list cursors and malformed request fields', () => {
 const valid = { type: 'SITE_LIST:QUERY', listId: 'L', limit: 25, cursor: { listId: 'L', stage: 'source', after: row('one').key } }; expect(parseSiteListRequest(valid)).toEqual(valid);
 for (const patch of [{ cursor: { listId: 'other', stage: 'legacy', offset: 0 } }, { limit: 51 }, { script: 'x' }, { cursor: { listId: 'L', stage: 'legacy', offset: -1 } }]) expect(() => parseSiteListRequest({ ...valid, ...patch })).toThrow();
});
it('shows an exact-source member only through its old record and restores the independent row after unlink', async () => {
 const ref = { siteId: 'javdb', kind: 'movie' as const, externalId: 'AbC123' };
 const source = row('AbC123', { key: siteMovieKey(ref), ref });const old = { id: 'old', title: 'Saved', status: 'viewed' as const, createdAt: 1, updatedAt: 1 };
 const deps = { getList: async () => list, legacyPage: async () => ({ items: [old], hasMore: false }), scan: async () => ({ records: [source], hasMore: false }), findSourceLegacy: async () => new Map([[source.key, old]]) };
 const query = { type: 'SITE_LIST:QUERY' as const, listId: 'L', limit: 25 };
 expect((await querySiteMovieList(query, deps)).items.map(item => item.kind)).toEqual(['legacy']);
 source.bindingRevision = 1;
 expect((await querySiteMovieList(query, deps)).items.map(item => item.kind)).toEqual(['legacy', 'source']);
});
