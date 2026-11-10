/** @file collectionFavoriteImport.test.ts @description 当前页收藏导入的确认边界和部分结果 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { prepareCollectionFavorites, importCollectionFavorites } from '../../apps/extension/src/features/workMetadata/collectionFavoriteImport';
import { createLocalMovieService } from '../../apps/extension/src/features/workMetadata/localMovieService';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRequest, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { MovieSnapshot } from '../../apps/extension/src/features/siteSupport';
import type { VideoRecord } from '../../apps/extension/src/types';
const movie = (id: string, siteId = 'javbus'): MovieSnapshot => ({ ref: { siteId, kind: 'movie', externalId: id }, url: `https://example.test/${id}`, title: { value: `Title ${id}`, coverage: 'partial' } });
function harness() {
  const stored = new Map<string, SiteMovieRecord>(); const old = new Map<string, VideoRecord>(); const failures = new Set<string>();
  const service = createLocalMovieService({
    getLists: async () => [], setLegacyList: async () => { throw new Error('Unexpected list write'); },
    read: async ref => stored.get(siteMovieKey(ref)), readMany: async refs => refs.map(ref => stored.get(siteMovieKey(ref))),
    update: async (ref, mutate) => { if (failures.has(ref.externalId)) throw new Error('private diagnostic'); const next = mutate(stored.get(siteMovieKey(ref))); stored.set(next.key, next); return next; },
    getLegacy: async id => old.get(id), getLegacyMany: async ids => ids.map(id => old.get(id)), searchLegacy: async () => [], readMedia: async () => new Map(),
    setLegacyStatus: async () => { throw new Error('Unexpected status write'); },
    setLegacyFavorite: async (id, value) => { const saved = { ...old.get(id)!, isFavorite: value }; old.set(id, saved); return saved; },
  });
  const request = vi.fn((input: SiteMovieRequest) => service.execute(input));
  return { stored, old, failures, request, service };
}
it('preview deduplicates exact references, preserves same-code sites and makes no writes', async () => {
  const h = harness(); const rows = await prepareCollectionFavorites([movie('ABC-001'), movie('ABC-001'), movie('ABC-001', 'future-site')], h.request);
  expect(rows.map(row => [row.ref.siteId, row.state])).toEqual([['javbus', 'pending'], ['future-site', 'pending']]);
  expect(h.stored.size).toBe(0); expect(h.request.mock.calls.every(([r]) => r.type === 'SITE_MOVIE:GET_MANY')).toBe(true);
  const results = await importCollectionFavorites(rows, h.request);
  expect(results.map(row => row.state)).toEqual(['added', 'added']);
  expect([...h.stored.values()].map(row => [row.status, row.isFavorite])).toEqual([['untracked', true], ['untracked', true]]);
});
it('reads large pages in bounded chunks and fails incomplete previews instead of assuming unfavorited', async () => {
  const h = harness(); const rows = await prepareCollectionFavorites(Array.from({ length: 101 }, (_, i) => movie(String(i))), h.request);
  expect(rows).toHaveLength(101); expect(h.request.mock.calls.map(([r]) => r.type === 'SITE_MOVIE:GET_MANY' ? r.refs.length : -1)).toEqual([100, 1]);
  await expect(prepareCollectionFavorites([movie('A')], async () => ({ movies: [] }))).rejects.toThrow();
  await expect(prepareCollectionFavorites([movie('A')], async () => { throw new Error('private diagnostic'); })).rejects.toThrow('读取');
});
it('preserves existing favorites and bound user fields, blocks deleted targets and never repeats successful items', async () => {
  const h = harness(); const ref = movie('A').ref as SiteMovieRef;
  h.old.set('old', { id: 'old', title: 'Existing', status: 'want', notes: 'Keep', listIds: ['L'], createdAt: 1, updatedAt: 2 });
  await h.service.execute({ type: 'SITE_MOVIE:BIND', ref, legacyRecordId: 'old', expectedBindingRevision: 0 });
  await h.service.execute({ type: 'SITE_MOVIE:SET_FAVORITE', ref: movie('B').ref as SiteMovieRef, isFavorite: true, expectedBindingRevision: 0 });
  h.failures.add('C');
  const rows = await prepareCollectionFavorites([movie('A'), movie('B'), movie('C'), movie('D')], h.request);
  const results = await importCollectionFavorites(rows, h.request);
  expect(results.map(row => row.state)).toEqual(['added', 'existing', 'failed', 'added']);
  expect(h.old.get('old')).toMatchObject({ isFavorite: true, status: 'want', notes: 'Keep', listIds: ['L'] });
  expect(JSON.stringify(results)).not.toContain('private diagnostic');
  h.request.mockClear(); h.failures.clear();
  expect((await importCollectionFavorites(results, h.request)).map(row => row.state)).toEqual(['added', 'existing', 'added', 'added']);
  expect(h.request.mock.calls.filter(([r]) => r.type === 'SITE_MOVIE:SET_FAVORITE').map(([r]) => 'ref' in r && r.ref.externalId)).toEqual(['C']);
  h.old.get('old')!.deletedAt = 3;
  expect((await prepareCollectionFavorites([movie('A')], h.request))[0].state).toBe('blocked');
});
it('never accepts a rebound target from a stale preview or automatically refreshes its write permission', async () => {
  const h = harness(); const ref = movie('A').ref as SiteMovieRef;
  const rows = await prepareCollectionFavorites([movie('A')], h.request);
  h.old.set('other', { id: 'other', title: 'Other', status: 'viewed', createdAt: 1, updatedAt: 1 });
  await h.service.execute({ type: 'SITE_MOVIE:BIND', ref, legacyRecordId: 'other', expectedBindingRevision: 0 });
  const results = await importCollectionFavorites(rows, h.request);
  expect(results[0]).toMatchObject({ state: 'blocked', error: '关联已变化，请重新预览' });
  expect(h.old.get('other')?.isFavorite).toBeUndefined();
  await importCollectionFavorites(results, h.request); expect(h.old.get('other')?.isFavorite).toBeUndefined();
});
it('stop after the in-flight item retains its success and leaves the rest pending', async () => {
  const h = harness(); let running = true;
  const rows = await prepareCollectionFavorites([movie('A'), movie('B')], h.request);
  const results = await importCollectionFavorites(rows, h.request, { shouldContinue: () => running, onProgress: () => { running = false; } });
  expect(results.map(row => row.state)).toEqual(['added', 'pending']); expect(h.stored.size).toBe(1);
});
it('navigation during the pre-write read prevents dispatching a write and rejects mismatched replies', async () => {
  const h = harness(); const rows = await prepareCollectionFavorites([movie('A')], h.request); let running = true;
  const request = vi.fn(async (input: SiteMovieRequest) => { const result = await h.request(input); running = false; return result; });
  expect((await importCollectionFavorites(rows, request, { shouldContinue: () => running }))[0].state).toBe('pending');
  expect(h.stored.size).toBe(0);
  const bad = await importCollectionFavorites(rows, async () => ({ movie: { ref: movie('B').ref as SiteMovieRef, status: 'want', authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 0 } }));
  expect(bad[0].state).toBe('failed');
});
it('an explicit retry only processes failed items, preserving stopped pending entries for a separate confirmation', async () => {
  const h = harness(); const rows = await prepareCollectionFavorites([movie('A'), movie('B')], h.request); rows[0].state = 'failed';
  expect((await importCollectionFavorites(rows, h.request, { only: 'failed' })).map(row => row.state)).toEqual(['added', 'pending']);
  expect(h.stored.size).toBe(1);
});
it('a lost write response is reconciled before retry and does not blindly replay a successful favorite write', async () => {
  const h = harness(); const rows = await prepareCollectionFavorites([movie('A')], h.request);
  const uncertain = await importCollectionFavorites(rows, async input => { const result = await h.request(input); if (input.type === 'SITE_MOVIE:SET_FAVORITE') throw new Error('Disconnected'); return result; });
  expect(uncertain[0].state).toBe('failed'); expect(h.stored.size).toBe(1); h.request.mockClear();
  expect((await importCollectionFavorites(uncertain, h.request))[0].state).toBe('existing');
  expect(h.request.mock.calls.map(([r]) => r.type)).toEqual(['SITE_MOVIE:GET']);
});
it('stopping during preview reads prevents later chunks and rejects late authorization', async () => {
  let active = true; const h = harness();
  const read = vi.fn(async (input: SiteMovieRequest) => { const result = await h.request(input); active = false; return result; });
  await expect(prepareCollectionFavorites(Array.from({ length: 101 }, (_, i) => movie(String(i))), read, () => active)).rejects.toThrow('读取');
  expect(read).toHaveBeenCalledTimes(1); expect(h.stored.size).toBe(0);
});
it('freezes the exact source target in preview and blocks a changed target before favorite writes', async () => {
  const ref = movie('AbC123', 'javdb').ref as SiteMovieRef;
  let target = 'original';
  const request = vi.fn(async (input: SiteMovieRequest) => {
    const view = { ref, status: 'want' as const, updatedAt: 1, bindingRevision: 0, isFavorite: input.type === 'SITE_MOVIE:SET_FAVORITE', authority: { kind: 'legacy' as const, legacyRecordId: target, via: 'same-source' as const } };
    return input.type === 'SITE_MOVIE:GET_MANY' ? { movies: [view] } : { movie: view };
  });
  const preview = await prepareCollectionFavorites([movie('AbC123', 'javdb')], request);
  expect(preview[0].expectedSourceRecordId).toBe('original');target = 'changed';
  expect((await importCollectionFavorites(preview, request))[0].state).toBe('blocked');
  expect(request.mock.calls.some(([input]) => input.type === 'SITE_MOVIE:SET_FAVORITE')).toBe(false);
  target = 'original';expect((await importCollectionFavorites(preview, request))[0].state).toBe('added');
  expect(request.mock.calls.find(([input]) => input.type === 'SITE_MOVIE:SET_FAVORITE')?.[0]).toMatchObject({ expectedSourceRecordId: 'original' });
});

it('preserves group scope from preview and blocks a changed token without silently authorizing the new group',async()=>{
 const ref=movie('ABC-001').ref as SiteMovieRef;
 let token='a'.repeat(64);let isFavorite=false;
 const value=()=>({ref,status:'want' as const,updatedAt:1,bindingRevision:0,authority:{kind:'local' as const},isFavorite,group:{token,count:2,conflicts:{status:false,favorite:false,lists:[]}}});
 const request=vi.fn(async (input:SiteMovieRequest)=>{
  if(input.type==='SITE_MOVIE:GET_MANY')return {movies:[value()]};
  if(input.type==='SITE_MOVIE:SET_FAVORITE'){expect(input.expectedGroupToken).toBe(token);isFavorite=true;token='b'.repeat(64);}
  return {movie:value()};
 });
 const rows=await prepareCollectionFavorites([movie('ABC-001')],request);expect(rows[0]).toMatchObject({expectedGroupToken:token,groupCount:2});
 expect((await importCollectionFavorites(rows,request))[0].state).toBe('added');
 // A confirmed successful write can advance the token; retry detects the existing favorite with no second write.
 expect((await importCollectionFavorites([{...rows[0],state:'failed'}],request))[0].state).toBe('existing');
 isFavorite=false;request.mockClear();
 expect((await importCollectionFavorites(rows,request))[0].state).toBe('blocked');expect(request.mock.calls.every(([r])=>r.type==='SITE_MOVIE:GET')).toBe(true);
});
