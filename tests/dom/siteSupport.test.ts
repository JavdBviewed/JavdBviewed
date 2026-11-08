/**
 * @file siteSupport.test.ts
 * @description 参考页面解析与额外适配器注册测试
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createSiteRegistry, javdbAdapter, type SiteAdapter, type SitePage,
} from '../../apps/extension/src/features/siteSupport';

const registry = () => createSiteRegistry([
  { adapter: javdbAdapter, origins: ['https://javdb.com', 'https://javdb575.com'] },
]);
const list = `<main><div class="movie-list"><div class="item"><a class="box" href="/v/OpaqueA?from=front#x">
  <div class="cover"><img src="/covers/example.jpg"></div>
  <div class="video-title"><strong>abc-001</strong> Synthetic title</div>
</a></div></div></main>`;
function parse(url = 'https://javdb.com/') {
  return registry().parse({ url, document, pageInstanceId: 'page-test' });
}
function requireContent(page: SitePage) {
  expect(page.snapshot.kind).not.toBe('unsupported');
  if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
  return page.snapshot;
}

describe('site adapter reference boundary', () => {
  beforeEach(() => { document.body.innerHTML = list; document.documentElement.lang = 'zh-TW'; });

  it('separates serializable source identity from DOM bindings and legacy record keys', () => {
    const page = parse();
    const snapshot = requireContent(page);
    expect(snapshot).toMatchObject({ kind: 'list', coverage: 'partial', context: { siteId: 'javdb', locale: 'zh-TW' } });
    expect(snapshot.movies[0]).toMatchObject({
      ref: { siteId: 'javdb', kind: 'movie', externalId: 'OpaqueA' },
      url: 'https://javdb.com/v/OpaqueA',
      code: { raw: 'abc-001', normalized: 'ABC-001' },
      title: { value: 'Synthetic title', coverage: 'partial' },
    });
    expect(page.bindings.movies[0].root).toBe(document.querySelector('.item'));
    expect(page.bindings.movies[0].legacyRecordId).toBe('abc-001');
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    expect(JSON.stringify(snapshot)).not.toContain('legacyRecordId');
  });

  it('retains site identity across registered mirrors without rewriting current origin', () => {
    const a = requireContent(parse());
    const b = requireContent(parse('https://javdb575.com/'));
    expect(b.movies[0].ref).toEqual(a.movies[0].ref);
    expect(b.movies[0].url).toBe('https://javdb575.com/v/OpaqueA');
  });

  it.each(['https://evil.javdb.com/', 'https://javdb.com.evil.test/', 'https://javbus.com/', 'file:///v/a', 'not a URL'])
  ('does not parse content on an unregistered origin: %s', url => {
    expect(parse(url).snapshot.kind).toBe('unsupported');
  });

  it('refuses conflicting origin registrations instead of selecting the first site', () => {
    const other: SiteAdapter = { ...javdbAdapter, siteId: 'synthetic' };
    const r = createSiteRegistry([
      { adapter: javdbAdapter, origins: ['https://javdb.com'] },
      { adapter: other, origins: ['https://javdb.com'] },
    ]);
    expect(r.parse({ url: 'https://javdb.com/', document, pageInstanceId: 'p' }).snapshot)
      .toMatchObject({ kind: 'unsupported', reason: 'ambiguous-origin' });
  });

  it.each(['/login', '/users/sign_in', '/robots.txt'])('does not treat excluded routes as content: %s', path => {
    expect(parse(`https://javdb.com${path}`).snapshot.kind).toBe('unsupported');
  });

  it('does not turn missing, empty or malformed content into a complete empty collection', () => {
    for (const html of ['', '<h1>Unavailable</h1>', '<div class="movie-list"></div>', '<div class="movie-list"><div class="item">invalid</div></div>']) {
      document.body.innerHTML = html;
      const page = parse();
      expect(page.snapshot.kind).toBe('unsupported');
      expect(page.bindings.movies).toHaveLength(0);
    }
  });

  it('keeps actor pages as lists of movies while preserving the actor source identity', () => {
    document.body.insertAdjacentHTML('afterbegin', '<h2 class="actor-section-name">Example actor</h2>');
    const snapshot = requireContent(parse('https://javdb.com/actors/ActorId'));
    expect(snapshot.kind).toBe('actor');
    expect(snapshot.subject).toEqual({ siteId: 'javdb', kind: 'actor', externalId: 'ActorId' });
    expect(snapshot.movies).toHaveLength(1);
  });

  it.each(['/v/', '/v/OpaqueId/extra'])('does not persist a route candidate as a verified permalink: %s', path => {
    document.body.innerHTML = '<h2 class="title is-4"><strong>ABC-001</strong></h2><div class="movie-panel-info"></div>';
    expect(parse(`https://javdb.com${path}`).snapshot.kind).toBe('unsupported');
  });

  it('requires detail content and never mistakes an opaque URL ID for a video code', () => {
    document.body.innerHTML = '<h2 class="title is-4"><strong>OpaqueName</strong><span class="current-title">Synthetic detail</span></h2><div class="movie-panel-info"></div>';
    const snapshot = requireContent(parse('https://javdb.com/v/OpaqueId'));
    expect(snapshot.kind).toBe('detail');
    expect(snapshot.movies[0].ref.externalId).toBe('OpaqueId');
    expect(snapshot.movies[0].code).toBeUndefined();
    expect(snapshot.movies[0].title?.coverage).toBe('complete');
    document.body.innerHTML = '<h1>Unavailable</h1>';
    expect(parse('https://javdb.com/v/OpaqueId').snapshot.kind).toBe('unsupported');
  });

  it.each(['ABC-001 / XYZ-002', '1234567', 'https://example.test/ABC-001'])
  ('does not infer a unique code from ambiguous or non-code fields: %s', code => {
    const field = document.querySelector('strong');
    if (field) field.textContent = code;
    expect(requireContent(parse()).movies[0].code).toBeUndefined();
  });

  it('rejects foreign, credentialed and script movie links without losing valid cards', () => {
    const container = document.querySelector('.movie-list');
    for (const href of ['https://evil.test/v/x', 'https://user:pass@javdb.com/v/x', 'javascript:alert(1)']) {
      const card = document.createElement('div'); card.className = 'item';
      const a = document.createElement('a'); a.setAttribute('href', href); a.textContent = 'Example';
      card.append(a); container?.append(card);
    }
    expect(requireContent(parse()).movies).toHaveLength(1);
  });

  it('supports a differently shaped synthetic adapter through the same registry consumer', () => {
    const synthetic: SiteAdapter = {
      siteId: 'example-catalog',
      classifyRoute: url => ({ kind: 'list', mainId: url.pathname }),
      parse: context => ({
        snapshot: { kind: 'list', context, coverage: 'partial', movies: [{
          ref: { siteId: context.siteId, kind: 'movie', externalId: 'work-7' }, url: `${context.origin}/item/work-7`,
        }] },
        bindings: { movies: [{ ref: { siteId: context.siteId, kind: 'movie', externalId: 'work-7' }, root: document.body }] },
      }),
    };
    const r = createSiteRegistry([{ adapter: synthetic, origins: ['https://catalog.example'] }]);
    const snapshot = requireContent(r.parse({ url: 'https://catalog.example/feed', document, pageInstanceId: 'synthetic-page' }));
    expect(snapshot.movies.map(movie => movie.ref.externalId)).toEqual(['work-7']);
  });
});
