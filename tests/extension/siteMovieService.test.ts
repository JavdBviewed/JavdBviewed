/**
 * @file siteMovieService.test.ts
 * @description 本地站点状态与明确旧记录关联的服务契约
 * @module tests/extension
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalMovieService } from '../../apps/extension/src/features/workMetadata/localMovieService';
import { parseSiteMovieRequest, siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { VideoRecord } from '../../apps/extension/src/types';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
let rows: Map<string, SiteMovieRecord>;
let legacy: Map<string, VideoRecord>;
let service: ReturnType<typeof createLocalMovieService>;
const call = (type: string, extra: Record<string, unknown> = {}) => service.execute(parseSiteMovieRequest({ type: `SITE_MOVIE:${type}`, ref, ...extra }));
beforeEach(() => {
  rows = new Map(); legacy = new Map([['old-key', { id: 'old-key', title: 'Existing record', status: 'viewed', createdAt: 1, updatedAt: 2, notes: 'keep', videoCode: 'ABC-001' }]]);
  service = createLocalMovieService({
    readMany: async refs => refs.map(r => structuredClone(rows.get(siteMovieKey(r)))),
    getLegacyMany: async ids => ids.map(id => structuredClone(legacy.get(id))),
    read: async r => structuredClone(rows.get(siteMovieKey(r))),
    update: async (r, mutate) => { const next = mutate(structuredClone(rows.get(siteMovieKey(r)))); rows.set(siteMovieKey(r), structuredClone(next)); return next; },
    getLegacy: async id => structuredClone(legacy.get(id)),
    searchLegacy: async () => [...legacy.values()],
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
