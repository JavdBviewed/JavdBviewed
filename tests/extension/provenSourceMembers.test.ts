import { describe, expect, it } from 'vitest';
import { readProvenSourceMembers } from '../../apps/extension/src/features/workMetadata/provenSourceMembers';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { createSourceIdentityProfile } from '../../apps/extension/src/apps/shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceMovieHead, SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
function head(siteId: string, options: { code?: string | null; edition?: string; locale?: string; id?: string } = {}): SourceMovieHead {
  const code = options.code === undefined ? 'ABC-001' : options.code;
  const input: SourceMovieInput = { ref: { siteId, kind: 'movie', externalId: options.id ?? 'item' }, sourceUrl: `https://${siteId}.example/item`, localeHint: options.locale ?? 'und', fields: code ? { code: { value: code, coverage: 'complete' } } : {}, identity: { scheme: 'av-catalog', code, facts: options.edition === 'unknown' ? [] : [{ name: 'fixture.class', value: options.edition ?? 'catalog-censored' }] } };
  return advanceSourceMovie(undefined, input, 1)!;
}
const profile = (row: SourceMovieHead) => row.ref.siteId === 'unknown-site' ? undefined : row.identity?.facts[0]?.value;
function fixture(heads: SourceMovieHead[], states: SiteMovieRecord[] = []) {
  const reads: string[] = [];
  const reader = {
    async readSubject(ref: SiteMovieRef) { reads.push(siteMovieKey(ref)); return { heads: heads.filter(h => siteMovieKey(h.ref) === siteMovieKey(ref)), state: states.find(s => s.key === siteMovieKey(ref)) }; },
    async findCode(scheme: string, code: string) { return heads.filter(h => h.identity?.scheme === scheme && h.identity?.code === code); },
  };
  return { reads, get: (anchor = heads[0]) => readProvenSourceMembers(anchor, reader, profile) };
}
const sites = (result: Awaited<ReturnType<ReturnType<typeof fixture>['get']>>) => result.members.map(r => r.siteId);
describe('independent proven source membership', () => {
  it('automatically includes independently proven registered subjects in a symmetric deterministic group', async () => {
    const rows = ['third-site', 'first-site', 'second-site'].map(site => head(site));
    const f = fixture(rows);
    for (const anchor of rows) expect(sites(await f.get(anchor))).toEqual(['first-site', 'second-site', 'third-site']);
    expect(f.reads.length).toBe(9);
  });
  it('does not borrow proof from the anchor, another language or a different version', async () => {
    const rows = [head('first-site'), head('second-site', { edition: 'unknown' }), head('third-site', { edition: 'catalog-uncensored' }), head('unknown-site')];
    expect(sites(await fixture(rows).get())).toEqual(['first-site']);
    expect(sites(await fixture(rows).get(rows[1]))).toEqual(['second-site']);
  });
  it('loads all current heads, including counterevidence outside the candidate code index', async () => {
    const rows = [head('first-site'), head('second-site'), head('second-site', { code: 'XYZ-002', locale: 'en', edition: 'unknown' })];
    expect(sites(await fixture(rows).get())).toEqual(['first-site']);
    rows[2] = head('second-site', { locale: 'en', edition: 'unknown' });
    expect(sites(await fixture(rows).get())).toEqual(['first-site', 'second-site']);
    rows[2] = head('second-site', { code: null, locale: 'en', edition: 'unknown' });
    expect(sites(await fixture(rows).get())).toEqual(['first-site']);
  });
  it('keeps explicit unlink and manual targets outside automatic membership', async () => {
    const rows = ['first-site', 'second-site', 'third-site'].map(site => head(site));
    const states: SiteMovieRecord[] = rows.slice(1).map((row, i) => ({ key: siteMovieKey(row.ref), ref: row.ref, schemaVersion: 1, status: 'viewed', updatedAt: 1, bindingRevision: 1, ...(i ? { legacyRecordId: 'old-target' } : {}) }));
    const f = fixture(rows, states);
    expect(sites(await f.get())).toEqual(['first-site']);
    expect(sites(await f.get(rows[1]))).toEqual(['second-site']);
    expect(states.map(s => s.bindingRevision)).toEqual([1, 1]);
  });
  it('drops a proof replaced by a valid unknown and never rewrites source rows', async () => {
    const rows = [head('first-site'), head('second-site')];const original = structuredClone(rows);
    expect(sites(await fixture(rows).get())).toEqual(['first-site', 'second-site']);
    expect(rows).toEqual(original);
    rows[1] = head('second-site', { edition: 'unknown' });
    expect(sites(await fixture(rows).get())).toEqual(['first-site']);
  });
  it('rejects 65 candidate subjects and 65 language heads instead of truncating', async () => {
    const rows = Array.from({ length: 64 }, (_, i) => head(`site-${i}`));
    expect((await fixture(rows).get()).members).toHaveLength(64);
    await expect(fixture([...rows, head('site-extra')]).get()).rejects.toThrow('范围');
    const languages = Array.from({ length: 65 }, (_, i) => head('first-site', { locale: `x-${i}` }));
    await expect(fixture(languages).get()).rejects.toThrow('范围');
  });
  it('rejects an overfull candidate bucket before returning a plausible subset', async () => {
    const rows = [head('first-site')];const f = fixture(rows);
    const reader = { readSubject: async () => ({ heads: rows }), findCode: async () => Array.from({ length: 4097 }, () => rows[0]) };
    await expect(readProvenSourceMembers(rows[0], reader, profile)).rejects.toThrow('范围');
    expect((await f.get()).heads).toEqual(rows);
  });
});

it('keeps exactly 256 returned heads and rejects 257 without dropping another source', async () => {
 const rows = Array.from({ length: 4 }, (_, s) => Array.from({ length: 64 }, (_, l) => head(`site-${s}`, { locale: `x-${l}` }))).flat();
 expect((await fixture(rows).get()).heads).toHaveLength(256);
 await expect(fixture([...rows, head('site-extra')]).get()).rejects.toThrow('范围');
});

describe('real registered cross-site automatic membership', () => {
 // W1 收口遗留「真实跨站 proven 待 MissAV identityClass（W2 一并）」：用真实注册适配器（JavBus + MissAV）
 // 经 createSourceIdentityProfile 的 identityClass 证明同作品，而非合成 fixture profile。
 const realProfile = createSourceIdentityProfile(createContentSiteRegistry({}));
 const realHead = (siteId: 'javbus' | 'missav', externalId: string, sourceUrl: string, facts: { name: string; value: string }[]): SourceMovieHead =>
  advanceSourceMovie(undefined, { ref: { siteId, kind: 'movie', externalId }, sourceUrl, localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' } }, identity: { scheme: 'av-catalog', code: 'ABC-001', facts } }, 1)!;
 function realFixture(rows: SourceMovieHead[]) {
  const reader = {
   async readSubject(ref: SiteMovieRef) { return { heads: rows.filter(h => siteMovieKey(h.ref) === siteMovieKey(ref)) }; },
   async findCode(scheme: string, code: string) { return rows.filter(h => h.identity?.scheme === scheme && h.identity?.code === code); },
  };
  return (anchor = rows[0]) => readProvenSourceMembers(anchor, reader, realProfile);
 }
 it('groups a JavBus uncensored source and a MissAV uncensored-leak variant automatically via registered identityClass', async () => {
  const javbus = realHead('javbus', 'ABC-001', 'https://www.javbus.com/ABC-001', [{ name: 'javbus.uc', value: '1' }]);
  const missav = realHead('missav', 'abc-001-uncensored-leak', 'https://missav.ws/cn/abc-001-uncensored-leak', [{ name: 'missav.edition', value: 'uncensored' }]);
  for (const anchor of [javbus, missav]) expect((await realFixture([javbus, missav])(anchor)).members.map(r => r.siteId)).toEqual(['javbus', 'missav']);
 });
 it('does not auto-merge a censored JavBus source with an uncensored MissAV variant', async () => {
  const javbus = realHead('javbus', 'ABC-001', 'https://www.javbus.com/ABC-001', [{ name: 'javbus.uc', value: '0' }]);
  const missav = realHead('missav', 'abc-001-uncensored-leak', 'https://missav.ws/cn/abc-001-uncensored-leak', [{ name: 'missav.edition', value: 'uncensored' }]);
  for (const anchor of [javbus, missav]) expect((await realFixture([javbus, missav])(anchor)).members).toHaveLength(1);
 });
});
