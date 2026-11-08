/**
 * @file javbusSiteAdapter.test.ts
 * @description JavBus 只读页面适配与站点引用隔离
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSiteRegistry, javbusAdapter, type SitePage } from '../../apps/extension/src/features/siteSupport';

const card = (id = 'ABC-001') => `<div class="item masonry-brick"><a class="movie-box" href="/${id}">
  <div class="photo-frame"><img src="/pics/thumb/synthetic.jpg" title="Synthetic movie"></div>
  <div class="photo-info"><span>Synthetic movie<br><date>${id}</date><date>2026-01-01</date></span></div>
</a></div>`;
const list = () => `<div id="waterfall">${card()}</div><ul class="pagination"><li><a id="next" href="/page/2">Next</a></li></ul>`;
const detail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>
</div></div>`;
const registry = () => createSiteRegistry([{ adapter: javbusAdapter, origins: ['https://www.javbus.com', 'https://mirror.example'] }]);
const parse = (path = '/', origin = 'https://www.javbus.com') => registry().parse({ url: origin + path, document, pageInstanceId: 'javbus-test' });
function content(page: SitePage) {
  if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
  return page.snapshot;
}

describe('JavBus read-only adapter', () => {
  beforeEach(() => { document.documentElement.lang = ''; document.body.innerHTML = list(); });

  it.each(['/', '/uncensored', '/search/ABC-001', '/series/example/2', '/genre/3', '/label/example', '/en/search/ABC-001/2'])
  ('parses known movie lists on %s without a JavDB selector or legacy ID hint', path => {
    const page = parse(path), snapshot = content(page);
    expect(snapshot.kind).toBe('list');
    expect(snapshot.coverage).toBe('partial');
    expect(snapshot.movies[0]).toMatchObject({ ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, code: { raw: 'ABC-001', normalized: 'ABC-001' }, title: { value: 'Synthetic movie', coverage: 'partial' } });
    expect(page.bindings.movies[0].legacyRecordId).toBeUndefined();
    expect(page.bindings.movies[0].root).toBe(document.querySelector('.item'));
    expect(page.bindings.nextPage?.id).toBe('next');
  });

  it('recognizes the verified member favorites route without interpreting missing content as empty', () => {
    const path = '/member/&mdl=favor&mod=ce&sort=0';
    expect(content(parse(path)).kind).toBe('collection');
    document.body.innerHTML = '<div id="waterfall"></div>';
    expect(parse(path).snapshot.kind).toBe('unsupported');
  });

  it('keeps mirror and language routes on the same site reference', () => {
    const a = content(parse()).movies[0];
    const link = document.querySelector('a.movie-box');
    link?.setAttribute('href', '/ja/ABC-001');
    const b = content(parse('/ja', 'https://mirror.example')).movies[0];
    expect(b.ref).toEqual(a.ref);
    expect(b.url).toBe('https://mirror.example/ja/ABC-001');
  });

  it('keeps actor site identity separate while retaining its movie cards', () => {
    document.body.insertAdjacentHTML('afterbegin', '<div class="avatar-box"><div class="photo-info"><span>Example actor</span></div></div>');
    const snapshot = content(parse('/star/SyntheticActor/2'));
    expect(snapshot).toMatchObject({ kind: 'actor', subject: { siteId: 'javbus', kind: 'actor', externalId: 'SyntheticActor' } });
    expect(snapshot.movies).toHaveLength(1);
  });

  it('reads an explicit detail code and complete title with no native state inference', () => {
    document.body.innerHTML = detail();
    const page = parse('/ABC-001'), snapshot = content(page);
    expect(snapshot.kind).toBe('detail');
    expect(snapshot.movies[0]).toMatchObject({ ref: { externalId: 'ABC-001' }, code: { normalized: 'ABC-001' }, title: { value: 'Synthetic detail', coverage: 'complete' } });
    expect(snapshot.movies[0]).not.toHaveProperty('isFavorite');
    expect(snapshot.movies[0]).not.toHaveProperty('status');
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    expect(page.bindings.movies[0].root).toBe(document.querySelector('.movie'));
  });

  it('does not guess code from a detail URL or heading when the explicit field is absent', () => {
    document.body.innerHTML = detail();
    document.querySelector('.info p')?.remove();
    expect(content(parse('/ABC-001')).movies[0].code).toBeUndefined();
  });

  it('rejects detail metadata while the route and explicit source identity contradict', () => {
    document.body.innerHTML = detail();
    expect(parse('/XYZ-002')).toEqual({ snapshot: { kind: 'unsupported', reason: 'missing-content' }, bindings: { movies: [] } });
  });

  it.each(['/forum/', '/verify.php', '/login', '/ajax/search-modal.php', '/member/&mdl=profile'])
  ('does not activate on unrelated routes: %s', path => {
    expect(parse(path).snapshot.kind).toBe('unsupported');
  });

  it('requires both detail evidence and a valid movie link; failures keep no empty snapshot', () => {
    document.body.innerHTML = '<h3>ABC-001 Example</h3>';
    expect(parse('/ABC-001').snapshot.kind).toBe('unsupported');
    document.body.innerHTML = list();
    document.querySelector('a.movie-box')?.setAttribute('href', 'https://other.example/ABC-001');
    expect(parse('/').snapshot.kind).toBe('unsupported');
  });

  it('preserves multiple cards rather than using code as a deduplication key', () => {
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card());
    expect(content(parse()).movies).toHaveLength(2);
  });
  it('never falls back to the URL when the card code field is missing or conflicts', () => {
    document.querySelector('.photo-info date')?.remove();
    expect(content(parse()).movies[0].code).toBeUndefined();
    document.body.innerHTML = list();
    const field = document.querySelector('.photo-info date');
    if (field) field.textContent = 'XYZ-002';
    expect(parse().snapshot).toEqual({ kind: 'unsupported', reason: 'missing-content' });
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('VALID-003'));
    expect(content(parse()).movies.map(movie => movie.ref.externalId)).toEqual(['VALID-003']);
  });

  it.each(['javascript:alert(1)', 'https://user:password@www.javbus.com/page/2', 'https://other.example/page/2'])
  ('does not expose unsafe or foreign next-page navigation: %s', href => {
    document.querySelector('a#next')?.setAttribute('href', href);
    expect(parse().bindings.nextPage).toBeUndefined();
  });

  it.each(['/series/id/2/extra', '/star/id/2/extra', '/uncensored/genre', '/member/&mdl=favor&mod=ue'])
  ('does not guess unverified route semantics: %s', route => {
    expect(parse(route).snapshot.kind).toBe('unsupported');
  });

  it('does not treat login-looking card markup as a movie permalink', () => {
    document.querySelector('a.movie-box')?.setAttribute('href', '/login');
    expect(parse().snapshot.kind).toBe('unsupported');
  });

});
