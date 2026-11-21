/**
 * @file siteMovieService.test.ts
 * @description 本地站点状态与明确旧记录关联的服务契约
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalMovieService } from '../../apps/extension/src/features/workMetadata/localMovieService';
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { VideoRecord } from '../../apps/extension/src/types';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
let rows: Map<string, SiteMovieRecord>;
let legacy: Map<string, VideoRecord>;
let readMedia = vi.fn(async (records: VideoRecord[]) => new Map(records.map(record => [record.id, { state: 'ready' as const, inLibrary: true, realWatched: false }])));
let service: ReturnType<typeof createLocalMovieService>;
const call = (type: string, extra: Record<string, unknown> = {}) => service.execute(parseSiteMovieRequest({ type: `SITE_MOVIE:${type}`, ref, ...extra }));
beforeEach(() => {
  rows = new Map(); legacy = new Map([['old-key', { id: 'old-key', title: 'Existing record', status: 'viewed', createdAt: 1, updatedAt: 2, notes: 'keep', videoCode: 'ABC-001' }]]);
  readMedia = vi.fn(async records => new Map(records.map(record => [record.id, { state: 'ready' as const, inLibrary: true, realWatched: false }])));
  service = createLocalMovieService({
    readMedia,
    getLists: async () => ['local-a', 'local-b', 'deleted', 'remote'].map(id => ({ id, name: id, type: id === 'remote' ? 'mine' as const : 'local' as const, source: id === 'remote' ? 'javdb' as const : 'local' as const, createdAt: 1, updatedAt: 1, ...(id === 'deleted' ? { deletedAt: 2 } : {}) })),
    setLegacyList: async (id, listId, included) => { const old = legacy.get(id)!; const ids = new Set(old.listIds ?? []); if (included) ids.add(listId); else ids.delete(listId); const next = { ...old, listIds: [...ids] }; legacy.set(id, next); return next; },
    readMany: async refs => refs.map(r => structuredClone(rows.get(siteMovieKey(r)))),
    getLegacyMany: async ids => ids.map(id => structuredClone(legacy.get(id))),
    read: async r => structuredClone(rows.get(siteMovieKey(r))),
    update: async (r, mutate) => { const next = mutate(structuredClone(rows.get(siteMovieKey(r)))); rows.set(siteMovieKey(r), structuredClone(next)); return next; },
    getLegacy: async id => structuredClone(legacy.get(id)),
    searchLegacy: async () => [...legacy.values()],
    setLegacyFavorite: async (id, isFavorite) => { const r = legacy.get(id); if (!r || r.deletedAt) throw new Error('记录不可用'); const next = { ...r, isFavorite, updatedAt: 3 }; legacy.set(id, next); return next; },
    setLegacyStatus: async (id, status) => { const r = legacy.get(id); if (!r || r.deletedAt) throw new Error('记录不可用'); const next = { ...r, status, updatedAt: 3 }; legacy.set(id, next); return next; },
  });
});
describe('local site movie state', () => {
  it('does not infer a legacy association from identical codes', async () => {
    expect((await call('GET')).movie).toMatchObject({ status: 'untracked', authority: { kind: 'local' } });
    await call('SET_STATUS', { status: 'want', expectedBindingRevision: 0, title: 'Source title' });
    expect((await call('GET')).movie).toMatchObject({ status: 'want' });
    expect(legacy.get('old-key')?.status).toBe('viewed');
  });
  it('reads the explicit target and changes only its status while retaining the original local state', async () => {
    await call('SET_STATUS', { status: 'want', expectedBindingRevision: 0 });
    expect((await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 })).movie).toMatchObject({ status: 'viewed', bindingRevision: 1 });
    await call('SET_STATUS', { status: 'browsed', expectedBindingRevision: 1 });
    expect(legacy.get('old-key')).toMatchObject({ id: 'old-key', status: 'browsed', notes: 'keep' });
    expect((await call('UNBIND', { expectedBindingRevision: 1 })).movie).toMatchObject({ status: 'want', bindingRevision: 2 });
    expect(legacy.get('old-key')?.status).toBe('browsed');
  });
  it('rejects an old page action after a binding changes', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 0 })).rejects.toThrow('关联已变化');
    expect(legacy.get('old-key')?.status).toBe('viewed');
  });
  it('never recreates a missing or recycled explicit target', async () => {
    await expect(call('BIND', { legacyRecordId: 'missing', expectedBindingRevision: 0 })).rejects.toThrow();
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    const old = legacy.get('old-key'); if (!old) throw new Error('Missing fixture'); old.deletedAt = 5;
    expect((await call('GET')).movie).toMatchObject({ authority: { kind: 'unavailable', legacyRecordId: 'old-key' }, status: null });
    await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 1 })).rejects.toThrow();
    expect(legacy.get('old-key')?.deletedAt).toBe(5);
  });
  it('keeps future site and exact opaque IDs distinct without per-site store definitions', async () => {
    await call('SET_STATUS', { status: 'want', expectedBindingRevision: 0 });
    const other = { ...ref, siteId: 'future-site' };
    const result = await service.execute(parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: other }));
    expect(result.movie?.status).toBe('untracked');
    expect(siteMovieKey({ ...ref, externalId: 'a:b' })).not.toBe(siteMovieKey({ ...ref, externalId: 'a' }));
  });
  it.each([
    { type: 'SITE_MOVIE:SET_STATUS', status: 'realWatched', expectedBindingRevision: 0 },
    { type: 'SITE_MOVIE:SET_STATUS', status: 'viewed', expectedBindingRevision: -1 },
    { type: 'SITE_MOVIE:BIND', legacyRecordId: '', expectedBindingRevision: 0 },
    { type: 'SITE_MOVIE:GET', ref: { ...ref, siteId: '../other' } },
    { type: 'SITE_MOVIE:GET', ref: { ...ref, kind: 'actor' } },
    { type: 'SITE_MOVIE:GET', legacyRecordId: 'injected' },
  ])('rejects invalid or overbroad messages before touching storage: %j', payload => {
    expect(() => parseSiteMovieRequest({ ref, ...payload })).toThrow(); expect(rows.size).toBe(0);
  });
});

describe('batch movie reads', () => {
  it('deduplicates exact refs, returns defaults and follows an explicit legacy association', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    const other = { ...ref, externalId: 'XYZ-002' };
    const result = await service.execute(parseSiteMovieRequest({ type: 'SITE_MOVIE:GET_MANY', refs: [ref, other, ref] }));
    expect(result.movies).toEqual([
      expect.objectContaining({ ref, status: 'viewed', authority: expect.objectContaining({ kind: 'legacy' }) }),
      expect.objectContaining({ ref: other, status: 'untracked', authority: { kind: 'local' } }),
    ]);
    expect(rows.size).toBe(1);
  });
  it.each([[], Array.from({ length: 101 }, () => ref), [ref, { ...ref, kind: 'actor' }]])('rejects a malformed or oversized whole batch', refs => {
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:GET_MANY', refs })).toThrow();
    expect(rows.size).toBe(0);
  });
});


describe('shared information follows only an explicit existing record', () => {
  it('returns favorite, user notes/tags and media without copying or changing the record', async () => {
    Object.assign(legacy.get('old-key')!, { isFavorite: true, userTags: ['my tag'], userNotes: 'my review' });
    const before = structuredClone(legacy.get('old-key'));
    const result = await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    expect(result.movie).toMatchObject({ shared: { isFavorite: true, tags: [], userTags: ['my tag'], notes: 'keep', userNotes: 'my review' }, media: { state: 'ready', inLibrary: true, realWatched: false } });
    expect(legacy.get('old-key')).toEqual(before);
  });
  it('does not read media or personal info from a same-code unbound record', async () => {
    const result = await call('GET');
    expect(result.movie?.shared).toBeUndefined(); expect(result.movie?.media).toBeUndefined(); expect(readMedia).not.toHaveBeenCalled();
  });
  it('loads one media snapshot for a batch with duplicate explicit targets and omits private detail fields', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    const second = { ...ref, externalId: 'XYZ-002' };
    await service.execute(parseSiteMovieRequest({ type: 'SITE_MOVIE:BIND', ref: second, legacyRecordId: 'old-key', expectedBindingRevision: 0 }));
    readMedia.mockClear();
    const result = await service.execute(parseSiteMovieRequest({ type: 'SITE_MOVIE:GET_MANY', refs: [ref, second] }));
    expect(readMedia).toHaveBeenCalledTimes(1); expect(readMedia.mock.calls[0][0]).toHaveLength(1);
    for (const movie of result.movies ?? []) { expect(movie.media).toMatchObject({ state: 'ready', inLibrary: true }); expect(movie.shared).toBeUndefined(); }
  });
  it('keeps an actual status save successful when optional media loading fails', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    readMedia.mockRejectedValueOnce(new Error('synthetic read failure'));
    const result = await call('SET_STATUS', { status: 'want', expectedBindingRevision: 1 });
    expect(result.movie).toMatchObject({ status: 'want', media: { state: 'unavailable' }, shared: { notes: 'keep' } });
    expect(legacy.get('old-key')?.status).toBe('want');
  });
  it('clears shared info after unlink or a target tombstone without reviving it', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    legacy.get('old-key')!.deletedAt = 5;
    const gone = (await call('GET')).movie; expect(gone?.authority.kind).toBe('unavailable'); expect(gone?.media).toBeUndefined(); expect(gone?.shared).toBeUndefined();
    const unbound = (await call('UNBIND', { expectedBindingRevision: 1 })).movie; expect(unbound?.media).toBeUndefined(); expect(unbound?.shared).toBeUndefined();
  });
});
it('omits personal detail fields on a list-originated single status command', async () => {
  await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
  const result = await service.execute(parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 1 }), { includeShared: false });
  expect(result.movie?.status).toBe('want'); expect(result.movie?.media?.state).toBe('ready'); expect(result.movie?.shared).toBeUndefined();
});

describe('local site movie favorites', () => {
  it('saves an explicit favorite independently of watched status and without a source head', async () => {
    await call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 0, title: 'Saved title' });
    expect((await call('GET')).movie).toMatchObject({ status: 'untracked', isFavorite: true, authority: { kind: 'local' } });
    expect(rows.get(siteMovieKey(ref))).toMatchObject({ title: 'Saved title', isFavorite: true });
    await call('SET_STATUS', { status: 'viewed', expectedBindingRevision: 0 });
    await call('SET_FAVORITE', { isFavorite: false, expectedBindingRevision: 0 });
    expect((await call('GET')).movie).toMatchObject({ status: 'viewed', isFavorite: false });
    expect(legacy.get('old-key')?.isFavorite).toBeUndefined();
  });
  it('shares only an exact bound target and restores its own favorite after unlink', async () => {
    await call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 0 });
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    expect((await call('GET')).movie).toMatchObject({ isFavorite: false, authority: { kind: 'legacy' } });
    await call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 1 });
    expect(legacy.get('old-key')).toMatchObject({ isFavorite: true, status: 'viewed', notes: 'keep' });
    await call('SET_FAVORITE', { isFavorite: false, expectedBindingRevision: 1 });
    await call('UNBIND', { expectedBindingRevision: 1 });
    expect((await call('GET')).movie).toMatchObject({ isFavorite: true, authority: { kind: 'local' } });
  });
  it('rejects a stale favorite action and does not revive a deleted target', async () => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    await expect(call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 0 })).rejects.toThrow('关联已变化');
    legacy.get('old-key')!.deletedAt = 3;
    await expect(call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 1 })).rejects.toThrow();
    expect((await call('GET')).movie).toMatchObject({ isFavorite: null });
    expect(legacy.get('old-key')?.isFavorite).toBeUndefined();
  });
  it.each(['true', 1, null, undefined])('refuses a nonboolean favorite flag %s', isFavorite => {
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_FAVORITE', ref, expectedBindingRevision: 0, isFavorite })).toThrow();
  });
});

describe('local list memberships', () => {
  it.each(['GET_LISTS', 'SET_LIST'] as const)('keeps %s within the caller detail boundary', async action => {
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    const request = parseSiteMovieRequest({ type: `SITE_MOVIE:${action}`, ref,
      ...(action === 'SET_LIST' ? { listId: 'local-a', included: true, expectedBindingRevision: 1 } : {}),
    });
    const summary = await service.execute(request, { includeShared: false });
    expect(summary.movie?.authority).toMatchObject({ kind: 'legacy', legacyRecordId: 'old-key' });
    expect(summary.movie?.shared).toBeUndefined();
    if (action === 'SET_LIST') expect(summary.movie?.listIds).toContain('local-a');
    const detail = await service.execute(request, { includeShared: true });
    expect(detail.movie?.shared?.notes).toBe('keep');
  });
  it('adds independent membership with a delta and restores it after unlink', async () => {
    await call('SET_LIST', { listId: 'local-a', included: true, expectedBindingRevision: 0 });
    await call('SET_LIST', { listId: 'local-a', included: true, expectedBindingRevision: 0 });
    expect((await call('GET')).movie?.listIds).toEqual(['local-a']);
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    await call('SET_LIST', { listId: 'local-b', included: true, expectedBindingRevision: 1 });
    expect(legacy.get('old-key')?.listIds).toContain('local-b');
    expect(rows.get(siteMovieKey(ref))?.listIds).toEqual(['local-a']);
    await call('UNBIND', { expectedBindingRevision: 1 });
    expect((await call('GET')).movie?.listIds).toEqual(['local-a']);
  });
  it('keeps untracked status while persisting categories carried by a list binding', async () => {
    const bound = await call('SET_LIST', { listId: 'local-a', included: true, categories: ['hd', 'single_work'], expectedBindingRevision: 0 });
    expect(bound.movie).toMatchObject({ status: 'untracked', listIds: ['local-a'], categories: ['hd', 'single_work'] });
    expect((await call('GET')).movie).toMatchObject({ status: 'untracked', categories: ['hd', 'single_work'] });
  });
  it('rejects stale binding and absent, deleted or nonlocal lists without writing', async () => {
    for (const listId of ['missing', 'deleted', 'remote']) await expect(call('SET_LIST', { listId, included: true, expectedBindingRevision: 0 })).rejects.toThrow('清单');
    expect(rows.size).toBe(0);
    await call('BIND', { legacyRecordId: 'old-key', expectedBindingRevision: 0 });
    await expect(call('SET_LIST', { listId: 'local-a', included: true, expectedBindingRevision: 0 })).rejects.toThrow('关联已变化');
    expect(legacy.get('old-key')?.listIds ?? []).not.toContain('local-a');
  });
  it('returns only active local list options and does not infer membership from metadata', async () => {
    const result = await call('GET_LISTS'); expect(result.lists?.map(row => row.id)).toEqual(['local-a', 'local-b']);
    expect(result.movie?.listIds).toEqual([]); expect(rows.size).toBe(0);
  });
});
