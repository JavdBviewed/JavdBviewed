import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalMovieService } from '../../apps/extension/src/features/workMetadata/localMovieService';
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { VideoRecord } from '../../apps/extension/src/types';
const ref: SiteMovieRef = { siteId: 'javdb', kind: 'movie', externalId: 'AbC123' };
const legacy: VideoRecord = { id: 'original-key', title: 'Synthetic existing title', status: 'viewed', createdAt: 1, updatedAt: 2, javdbUrl: 'https://javdb.com/v/AbC123', userNotes: 'keep' };
let row: SiteMovieRecord | undefined;
let matches: Map<string, VideoRecord | null>;
const findSourceLegacy = vi.fn();const patchSourceLegacy = vi.fn();const update = vi.fn();
let service: ReturnType<typeof createLocalMovieService>;
const call = (type: string, extra: Record<string, unknown> = {}) => service.execute(parseSiteMovieRequest({ type: `SITE_MOVIE:${type}`, ref, ...extra }));
beforeEach(() => {
  vi.clearAllMocks();row = undefined;matches = new Map([[siteMovieKey(ref), { ...legacy }]]);
  findSourceLegacy.mockImplementation(async () => matches);
  patchSourceLegacy.mockImplementation(async (_ref, _id, request) => ({ ...legacy, ...(request.type === 'SITE_MOVIE:SET_STATUS' ? { status: request.status } : {}) }));
  update.mockImplementation(async (_ref, mutate) => row = mutate(row));
  service = createLocalMovieService({ findSourceLegacy, patchSourceLegacy, read: async () => row, readMany: async refs => refs.map(() => row), update,
    getLegacy: async () => legacy, getLegacyMany: async () => [{ ...legacy }], searchLegacy: async () => [], setLegacyFavorite: vi.fn(), setLegacyStatus: vi.fn(), setLegacyList: vi.fn(),
    getLists: async () => [], readMedia: async () => new Map() });
});
describe('derived exact-source legacy bridge', () => {
  it('shares existing state without persisting a manual binding or copying its user data', async () => {
    const result = await call('GET');
    expect(result.movie).toMatchObject({ status: 'viewed', bindingRevision: 0, authority: { kind: 'legacy', legacyRecordId: legacy.id, via: 'same-source' }, shared: { userNotes: 'keep' } });
    expect(update).not.toHaveBeenCalled();expect(patchSourceLegacy).not.toHaveBeenCalled();
  });
  it('looks up a whole batch once and does not use code-only or other-site guesses', async () => {
    const other = { ...ref, siteId: 'javbus', externalId: 'ABC-123' };
    const result = await service.execute({ type: 'SITE_MOVIE:GET_MANY', refs: [ref, other, ref] });
    expect(findSourceLegacy).toHaveBeenCalledTimes(1);
    expect(findSourceLegacy).toHaveBeenCalledWith([ref]);
    expect(result.movies?.[1].authority).toEqual({ kind: 'local' });
    expect(result.movies?.[0].shared).toBeUndefined();
  });
  it('requires the displayed exact target and rechecks it on writes', async () => {
    await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 0 })).rejects.toThrow();
    await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: 'wrong' })).rejects.toThrow();
    const result = await call('SET_STATUS', { status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: legacy.id });
    expect(patchSourceLegacy).toHaveBeenCalledTimes(1);expect(result.movie).toMatchObject({ status: 'want', authority: { via: 'same-source' } });
    expect(update).not.toHaveBeenCalled();
  });
  it.each([null, undefined, { ...legacy, id: 'replacement' }, { ...legacy, deletedAt: 3 }])('rejects a stale target after identity changes: %j', value => {
    matches = value === undefined ? new Map() : new Map([[siteMovieKey(ref), value]]);
    return expect(call('SET_FAVORITE', { isFavorite: true, expectedBindingRevision: 0, expectedSourceRecordId: legacy.id })).rejects.toThrow();
  });
  it('makes an explicit unlink durable and never immediately rebinds on reread', async () => {
    const result = await call('UNBIND', { expectedBindingRevision: 0, expectedSourceRecordId: legacy.id });
    expect(result.movie?.authority).toEqual({ kind: 'local' });expect(row).toMatchObject({ bindingRevision: 1 });expect(row?.legacyRecordId).toBeUndefined();
    findSourceLegacy.mockClear();expect((await call('GET')).movie?.authority).toEqual({ kind: 'local' });expect(findSourceLegacy).not.toHaveBeenCalled();
  });
  it('keeps manual bindings authoritative and shows ambiguity without choosing the first old record', async () => {
    matches.set(siteMovieKey(ref), null);
    expect((await call('GET')).movie).toMatchObject({ authority: { kind: 'local' }, identityConflict: true });
    row = { key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'untracked', bindingRevision: 1, updatedAt: 1, legacyRecordId: legacy.id };
    findSourceLegacy.mockClear();expect((await call('GET')).movie).toMatchObject({ authority: { kind: 'legacy', legacyRecordId: legacy.id } });expect(findSourceLegacy).not.toHaveBeenCalled();
  });
});

it('keeps an exact tombstone unavailable until an explicit unlink, rather than creating a fresh local record', async () => {
  matches.set(siteMovieKey(ref), { ...legacy, deletedAt: 3 });
  expect((await call('GET')).movie).toMatchObject({ authority: { kind: 'unavailable', via: 'same-source', legacyRecordId: legacy.id }, status: null });
  await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 0 })).rejects.toThrow();
  await expect(call('SET_STATUS', { status: 'want', expectedBindingRevision: 0, expectedSourceRecordId: legacy.id })).rejects.toThrow();
  expect(update).not.toHaveBeenCalled();expect(patchSourceLegacy).not.toHaveBeenCalled();
  expect((await call('UNBIND', { expectedBindingRevision: 0, expectedSourceRecordId: legacy.id })).movie?.authority).toEqual({ kind: 'local' });
});


it('accepts an exact-target condition only on mutations and rejects malformed target IDs', () => {
  const edit = { type: 'SITE_MOVIE:SET_STATUS', ref, status: 'want', expectedBindingRevision: 0 };
  expect(parseSiteMovieRequest({ ...edit, expectedSourceRecordId: 'x'.repeat(512) })).toMatchObject({ expectedSourceRecordId: 'x'.repeat(512) });
  for (const expectedSourceRecordId of ['', ' ', 'x'.repeat(513), 'id\nother', null, 1, {}, []]) {
    expect(() => parseSiteMovieRequest({ ...edit, expectedSourceRecordId })).toThrow();
  }
  for (const request of [
    { type: 'SITE_MOVIE:GET', ref },
    { type: 'SITE_MOVIE:GET_LISTS', ref },
    { type: 'SITE_MOVIE:SEARCH', ref, query: 'ABC-001' },
    { type: 'SITE_MOVIE:GET_MANY', refs: [ref] },
  ]) expect(() => parseSiteMovieRequest({ ...request, expectedSourceRecordId: legacy.id })).toThrow();
});
