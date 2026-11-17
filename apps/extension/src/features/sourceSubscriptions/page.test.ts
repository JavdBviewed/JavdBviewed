import { describe, it, expect } from 'vitest';
import { validateActorPage, validateActorUrl } from './page';
import { createSiteRegistry, javbusAdapter, missavAdapter } from '../siteSupport';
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

// locale 无关化（2026-11-17）：订阅校验硬前提 route.mainId===ref.externalId 在 missav 新形态下仍成立
// （演员四形态沿用 WP-C 存档证据；作品主形态为无 locale 裸域详情，现状 classify 拿不到路由 → RED 支）。
describe('missav locale-agnostic subscription validation', () => {
  const missavRegistry = createSiteRegistry([{ adapter: missavAdapter, origins: ['https://missav.ws'] }]);
  const actorRef = { siteId: 'missav', kind: 'actor' as const, externalId: 'actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82' };
  const movieAt = (path: string, externalId: string) => ({ ref: { siteId: 'missav', kind: 'movie' as const, externalId }, sourceUrl: `https://missav.ws${path}`, localeHint: 'und', fields: {} });
  it.each(['/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82', '/dm103/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82', '/cn/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82', '/dm5/ja/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82'])('演员页 %s 四形态通过，且无 locale 详情形态作品卡通过作品校验', path => {
    const p = { url: `https://missav.ws${path}`, ref: actorRef, movies: [movieAt('/adn-812-uncensored-leak', 'adn-812-uncensored-leak')] };
    expect(validateActorPage(p, actorRef, p.url, missavRegistry)).toEqual(p);
  });
  it('无 locale 形态下番号不符仍抛错，不放水身份', () => {
    const xRef = { siteId: 'missav', kind: 'actor' as const, externalId: 'actresses/x' };
    const u = 'https://missav.ws/dm5/actresses/x';
    expect(validateActorUrl(u, xRef, missavRegistry)).toBeUndefined();
    expect(() => validateActorPage({ url: u, ref: xRef, movies: [movieAt('/abc-002', 'abc-001')] }, xRef, u, missavRegistry)).toThrow();
  });
});
