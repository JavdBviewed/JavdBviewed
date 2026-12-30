/**
 * @file avmooSiteAdapter.test.ts
 * @description AVMOO 只读页面适配与站点引用隔离（契约锁）。
 *              真站是 Vue SPA（语言前缀 ja|en|tw|cn）且间歇受 CF 挑战；
 *              夹具为合成结构（低置信），本用例锁「适配器契约 → 增强链路」接线，真站转正前不得据此调整选择器。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSiteRegistry, avmooAdapter, type SitePage } from '../../apps/extension/src/features/siteSupport';
import { avmooActorPage, avmooCard, avmooDetail, avmooList } from '../fixtures/avmoo';

const registry = () => createSiteRegistry([{ adapter: avmooAdapter, origins: ['https://avmoo.shop', 'https://avmoo.com', 'https://mirror.example'] }]);
const parse = (path = '/ja/released', origin = 'https://avmoo.shop') => registry().parse({ url: origin + path, document, pageInstanceId: 'avmoo-test' });
function content(page: SitePage) {
  if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
  return page.snapshot;
}

describe('AVMOO read-only adapter', () => {
  beforeEach(() => { document.documentElement.lang = ''; document.body.innerHTML = avmooList(); });

  it.each(['/ja/released', '/released', '/en/popular', '/tw/search/ABC-001', '/cn/search/ABC-001', '/ja/genres/uncensored', '/ja/directors/dir-a', '/ja/studios/studio-a', '/ja/labels/label-a', '/ja/series/series-a'])
  ('parses known movie lists on %s without a foreign ID hint', path => {
    const page = parse(path), snapshot = content(page);
    expect(snapshot.kind).toBe('list');
    expect(snapshot.coverage).toBe('partial');
    expect(snapshot.movies[0]).toMatchObject({ ref: { siteId: 'avmoo', kind: 'movie', externalId: 'ABC-001' }, code: { raw: 'ABC-001', normalized: 'ABC-001' }, title: { value: 'ABC-001 Synthetic Title', coverage: 'partial' } });
    expect(page.bindings.movies[0].root).toBe(document.querySelector('.movie-card'));
  });

  it('keeps mirror origins on the same site reference', () => {
    const a = content(parse('/ja/released', 'https://avmoo.shop')).movies[0];
    const b = content(parse('/ja/released', 'https://avmoo.com')).movies[0];
    expect(b.ref).toEqual(a.ref);
    expect(b.url).toBe('https://avmoo.com/ja/movies/ABC-001');
  });

  it('reads an explicit detail code and complete title from h1 without guessing', () => {
    document.body.innerHTML = avmooDetail();
    const page = parse('/ja/movies/ABC-001'), snapshot = content(page);
    expect(snapshot.kind).toBe('detail');
    expect(snapshot.movies[0]).toMatchObject({ ref: { siteId: 'avmoo', kind: 'movie', externalId: 'ABC-001' }, code: { raw: 'ABC-001', normalized: 'ABC-001' }, title: { value: 'Synthetic Detail', coverage: 'complete' } });
    expect(snapshot.movies[0]).toMatchObject({ releaseDate: { value: '2024-06-01' }, coverUrl: { coverage: 'complete' } });
    expect(snapshot.movies[0]).not.toHaveProperty('isFavorite');
    expect(snapshot.movies[0]).not.toHaveProperty('status');
  });

  it('resolves language-prefixed entity links on detail rows', () => {
    document.body.innerHTML = avmooDetail();
    const snapshot = content(parse('/ja/movies/ABC-001'));
    expect(snapshot.movies[0].actors).toMatchObject({ coverage: 'partial', value: [{ ref: { siteId: 'avmoo', kind: 'actor', externalId: 'actor-a' }, name: 'Actor A', url: 'https://avmoo.shop/ja/actresses/actor-a' }] });
    expect(snapshot.movies[0].genres).toMatchObject({ coverage: 'partial', value: [{ ref: { siteId: 'avmoo', kind: 'genre', externalId: 'uncensored' }, name: 'Uncensored', url: 'https://avmoo.shop/ja/genres/uncensored' }] });
  });

  it('recognizes the actor route while retaining movie cards', () => {
    document.body.innerHTML = avmooActorPage();
    const snapshot = content(parse('/ja/actresses/actor-a'));
    expect(snapshot).toMatchObject({ kind: 'actor', subject: { siteId: 'avmoo', kind: 'actor', externalId: 'actor-a' } });
    expect(snapshot.movies).toHaveLength(1);
  });

  it('does not activate on unrelated routes', () => {
    for (const path of ['/login', '/verify.php', '/ja/movies', '/unknown/thing']) {
      expect(parse(path).snapshot.kind).toBe('unsupported', path);
    }
  });

  it('requires both list evidence and a valid movie link; failures keep no empty snapshot', () => {
    document.body.innerHTML = '<div class="masonry-wall"></div>';
    expect(parse('/ja/released').snapshot.kind).toBe('unsupported');
    document.body.innerHTML = avmooList();
    document.querySelector('.movie-card a')?.setAttribute('href', 'https://other.example/ja/movies/ABC-001');
    expect(parse('/ja/released').snapshot.kind).toBe('unsupported');
  });

  it('preserves multiple cards rather than using code as a deduplication key', () => {
    document.querySelector('.masonry-wall')?.insertAdjacentHTML('beforeend', avmooCard('XYZ-002', 'XYZ-002 Synthetic Title'));
    expect(content(parse()).movies.map(movie => movie.ref.externalId)).toEqual(['ABC-001', 'XYZ-002']);
  });
});