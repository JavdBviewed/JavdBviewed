import { describe, it, expect } from 'vitest';
import { validateActorPage, validateActorUrl } from './page';
import { createSiteRegistry, javbusAdapter } from '../siteSupport';
const registry = createSiteRegistry([{ adapter: javbusAdapter, origins: ['https://bus.test'] }]);
const ref = { siteId: 'javbus', kind: 'actor' as const, externalId: 'aaa' };
const url = 'https://bus.test/star/aaa';
const movie = { ref: { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-123' }, sourceUrl: 'https://bus.test/ABC-123', localeHint: 'und', fields: {} };
const page = () => ({ url, ref, movies: [movie], nextUrl: url + '/2' });
describe('source subscription page validation', () => {
  it('accepts exact actor pages and same-actor next links', () => { expect(validateActorPage(page(), ref, url, registry)).toEqual(page()); });
  it.each(['https://bus.test/star/bbb', 'https://evil.test/star/aaa', 'https://bus.test/star/aaa?token=x', 'https://bus.test/star/aaa#x', 'https://bus.test/ABC-123'])('rejects an unsafe next page %s', nextUrl => { expect(() => validateActorPage({ ...page(), nextUrl }, ref, url, registry)).toThrow(); });
  it('rejects foreign movies, mismatched actor response and empty/oversized pages', () => {
    expect(() => validateActorPage({ ...page(), movies: [{ ...movie, ref: { ...movie.ref, externalId: 'OTHER' } }] }, ref, url, registry)).toThrow();
    expect(() => validateActorPage({ ...page(), ref: { ...ref, externalId: 'other' } }, ref, url, registry)).toThrow();
    expect(() => validateActorPage({ ...page(), movies: [] }, ref, url, registry)).toThrow();
    expect(() => validateActorPage({ ...page(), movies: Array(201).fill(movie) }, ref, url, registry)).toThrow();
  });
  it('rejects detail-complete fields and conflicting duplicate identities', () => {
    expect(() => validateActorPage({ ...page(), movies: [{ ...movie, fields: { title: { value: 'Title', coverage: 'complete' } } }] }, ref, url, registry)).toThrow();
    expect(() => validateActorPage({ ...page(), movies: [movie, { ...movie, localeHint: 'en' }] }, ref, url, registry)).toThrow();
  });
  it('does not execute unknown sites or registered origins with another actor route', () => {
    expect(() => validateActorUrl(url, { ...ref, siteId: 'future-site' }, registry)).toThrow();
    expect(() => validateActorUrl(url + '/2', ref, registry)).not.toThrow();
  });
});
