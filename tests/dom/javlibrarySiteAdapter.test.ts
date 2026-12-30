/**
 * @file javlibrarySiteAdapter.test.ts
 * @description JAVLibrary 只读页面适配与站点引用隔离（契约锁）。
 *              真站带 Cloudflare 盾，选择器取自维护中的油猴脚本，路由按老司机脚本与站内 .php/.html 形态推断；
 *              夹具为合成结构（低置信），本用例锁「适配器契约 → 增强链路」接线，真站转正前不得据此调整选择器。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSiteRegistry, javlibraryAdapter, type SitePage } from '../../apps/extension/src/features/siteSupport';
import { javlibraryCard, javlibraryDetail, javlibraryList } from '../fixtures/javlibrary';

const registry = () => createSiteRegistry([{ adapter: javlibraryAdapter, origins: ['https://www.javlibrary.com', 'https://mirror.example'] }]);
const parse = (path = '/cn/', origin = 'https://www.javlibrary.com') => registry().parse({ url: origin + path, document, pageInstanceId: 'javlibrary-test' });
function content(page: SitePage) {
  if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
  return page.snapshot;
}

describe('JAVLibrary read-only adapter', () => {
  beforeEach(() => { document.documentElement.lang = ''; document.body.innerHTML = javlibraryList(); });

  it.each(['/cn/', '/ja/', '/en/', '/cn/vl_searchbyid.php?keyword=ABC', '/cn/vlgenre.php?v=uncensored'])
  ('parses known movie lists on %s', path => {
    const page = parse(path), snapshot = content(page);
    expect(snapshot.kind).toBe('list');
    expect(snapshot.coverage).toBe('partial');
    expect(snapshot.movies[0]).toMatchObject({ ref: { siteId: 'javlibrary', kind: 'movie', externalId: 'ABC-001' }, code: { raw: 'ABC-001', normalized: 'ABC-001' }, title: { value: 'ABC-001 Synthetic Title', coverage: 'partial' } });
    expect(page.bindings.movies[0].root).toBe(document.querySelector('.video'));
  });

  it('exposes the native next-page link and rejects unsafe or foreign navigation', () => {
    expect(parse().bindings.nextPage?.textContent).toBe('Next');
    document.querySelector('a.page.next')?.setAttribute('href', 'javascript:alert(1)');
    expect(parse().bindings.nextPage).toBeUndefined();
    document.querySelector('a.page.next')?.setAttribute('href', 'https://other.example/cn/?p=2');
    expect(parse().bindings.nextPage).toBeUndefined();
  });

  it('keeps mirror origins on the same site reference', () => {
    const a = content(parse('/cn/')).movies[0];
    const b = content(parse('/cn/', 'https://mirror.example')).movies[0];
    expect(b.ref).toEqual(a.ref);
    expect(b.url).toBe('https://mirror.example/cn/');
  });

  it('reads an explicit detail code and complete title from h1 without guessing', () => {
    document.body.innerHTML = javlibraryDetail();
    const page = parse('/cn/?v=ABC-001'), snapshot = content(page);
    expect(snapshot.kind).toBe('detail');
    expect(snapshot.movies[0]).toMatchObject({ ref: { siteId: 'javlibrary', kind: 'movie', externalId: 'ABC-001' }, code: { raw: 'ABC-001', normalized: 'ABC-001' }, title: { value: 'Synthetic Detail', coverage: 'complete' } });
    expect(snapshot.movies[0]).toMatchObject({ releaseDate: { value: '2024-06-01' }, coverUrl: { coverage: 'complete' } });
    expect(snapshot.movies[0]).not.toHaveProperty('isFavorite');
    expect(snapshot.movies[0]).not.toHaveProperty('status');
  });

  it('does not guess a code from the route when the explicit field is absent', () => {
    document.body.innerHTML = javlibraryDetail();
    document.querySelector('#video_info tr')?.remove();
    expect(content(parse('/cn/?v=ABC-001')).movies[0].code).toBeUndefined();
  });

  it('recognizes the actor route (vlstar.php) while retaining movie cards', () => {
    const snapshot = content(parse('/cn/vlstar.php?v=actor-a'));
    expect(snapshot).toMatchObject({ kind: 'actor', subject: { siteId: 'javlibrary', kind: 'actor', externalId: 'actor-a' } });
    expect(snapshot.movies).toHaveLength(1);
  });

  it('does not activate on unrelated routes', () => {
    for (const path of ['/login', '/cn/unknown-page', '/cn/vlstar.php']) {
      expect(parse(path).snapshot.kind).toBe('unsupported', path);
    }
  });

  it('requires both list evidence and a valid movie link; failures keep no empty snapshot', () => {
    document.body.innerHTML = '<div class="videothumblist"></div>';
    expect(parse('/cn/').snapshot.kind).toBe('unsupported');
    document.body.innerHTML = javlibraryList();
    document.querySelector('.video a')?.setAttribute('href', 'https://other.example/cn/?v=ABC-001');
    expect(parse('/cn/').snapshot.kind).toBe('unsupported');
  });

  it('preserves multiple cards rather than using code as a deduplication key', () => {
    document.querySelector('.videothumblist')?.insertAdjacentHTML('beforeend', javlibraryCard('XYZ-002', 'XYZ-002 Synthetic Title'));
    expect(content(parse()).movies.map(movie => movie.ref.externalId)).toEqual(['ABC-001', 'XYZ-002']);
  });
});