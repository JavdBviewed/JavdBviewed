import { missavCard as card, missavDetail as detail } from '../fixtures/missav';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { missavAdapter } from '../../apps/extension/src/features/siteSupport/adapters/missav';
const origin = 'https://missav.ws';

const parse = (url = `${origin}/dm247/cn`) => createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]).parse({ url, document, pageInstanceId: 'test' });
beforeEach(() => { document.head.innerHTML = ''; document.documentElement.lang = 'zh-Hans'; document.body.innerHTML = `<main><div class="grid grid-cols-2">${card()}</div></main>`; });
describe('real-structure MissAV list adapter', () => {
 it('keeps the complete exact URL slug and only captures observed title/cover on list cards', () => {
  const p = parse(); expect(p.snapshot.kind).toBe('list'); if (p.snapshot.kind === 'unsupported') throw Error('Fixture');
  expect(p.snapshot.movies).toHaveLength(1);
  expect(p.snapshot.movies[0]).toEqual({ ref: { siteId: 'missav', kind: 'movie', externalId: 'abc-001-chinese-subtitle' }, url: `${origin}/cn/abc-001-chinese-subtitle`, title: { value: 'ABC-001 Synthetic', coverage: 'partial' }, coverUrl: { value: 'https://fourhoi.com/sample/cover.jpg', coverage: 'partial' } });
  expect(p.bindings.movies[0].root.classList.contains('thumbnail')).toBe(true);
 });
 it('excludes placeholders, empty titles, action/reserved links, cross-origin cards and unsupported collection content', () => {
  document.querySelector('.grid')!.innerHTML = card('undefined', '') + card('saved') + card('login') + card('null') + card('abc-002', '') + card('abc-003').replaceAll(origin, 'https://evil.example') + card('abc-004?token=private') + card('abc-005#part');
  expect(parse().snapshot.kind).toBe('unsupported');
  document.querySelector('.grid')!.innerHTML = card();
  expect(parse(`${origin}/cn/saved`).snapshot.kind).toBe('unsupported');
  expect(parse(`${origin}/cn/abc-001`).snapshot.kind).toBe('unsupported');
 });
 it('keeps suffix and locale identities independent of code and never strips variant markers', () => {
  document.querySelector('.grid')!.innerHTML = card('abc-001') + card('abc-001-uncensored-leak') + card('abc-001-chinese-subtitle');
  const p = parse(`${origin}/cn`); if (p.snapshot.kind === 'unsupported') throw Error('Fixture');
  expect(p.snapshot.movies.map(m => m.ref.externalId)).toEqual(['abc-001', 'abc-001-uncensored-leak', 'abc-001-chinese-subtitle']);
  expect(p.snapshot.movies.every(m => m.code === undefined)).toBe(true);
  expect(missavAdapter.classifyRoute(new URL(`${origin}/en/abc-001`))?.mainId).toBe('abc-001');
 });
 it('does not turn missing pictures into fake covers or read extension-owned title text', () => {
  document.querySelector('img')!.remove(); document.querySelector('a.text-secondary')!.insertAdjacentHTML('beforeend', '<span data-javdb-extension-owned>已收藏</span>');
  const p = parse(); if (p.snapshot.kind === 'unsupported') throw Error('Fixture');
  expect(p.snapshot.movies[0].title?.value).toBe('ABC-001 Synthetic'); expect(p.snapshot.movies[0].coverUrl).toBeUndefined();
 });
 it('observes cards loaded later and refuses stale reused-card identities', async () => {
  const registry = createSiteRegistry([{ adapter: missavAdapter, origins: [origin] }]); const p = parse(); const next = vi.fn();
  const stop = registry.observe({ url: `${origin}/cn`, document }, p, next);
  document.querySelector('.grid')!.insertAdjacentHTML('beforeend', card('xyz-002'));
  await Promise.resolve(); expect(next).toHaveBeenCalled(); expect(next.mock.calls.at(-1)?.[0].snapshot.movies).toHaveLength(2);
  document.querySelector('a.text-secondary')!.setAttribute('href', `${origin}/cn/undefined`); await Promise.resolve();
  expect(next.mock.calls.at(-1)?.[0].snapshot.movies).toHaveLength(1); stop?.();
 });
});

it('reads explicit detail fields while requiring the exact canonical movie and normal player structure', () => {
 document.head.innerHTML = ''; document.body.innerHTML = detail();
 const p = parse(`${origin}/dm75/cn/abc-001-uncensored-leak`); expect(p.snapshot.kind).toBe('detail'); if (p.snapshot.kind === 'unsupported') throw Error('Fixture');
 expect(p.snapshot.movies[0]).toMatchObject({ ref: { siteId: 'missav', externalId: 'abc-001-uncensored-leak' }, code: { normalized: 'ABC-001' }, title: { value: 'Synthetic title', coverage: 'complete' }, releaseDate: { value: '2025-01-02' } });
 expect(p.snapshot.movies[0].actors?.value.map(a => a.ref.externalId)).toEqual(['actors/actor-a', 'actresses/actor-a']);
 expect(p.snapshot.movies[0].directors?.value).toHaveLength(1); expect(p.snapshot.movies[0].genres?.value).toHaveLength(1);
 document.querySelector('link[rel="canonical"]')!.setAttribute('href', `${origin}/cn/abc-002`);
 expect(parse(`${origin}/dm75/cn/abc-001-uncensored-leak`).snapshot.kind).toBe('unsupported');
});
it('accepts proven routing prefix independent of the full dvd_id, preserving variants', () => {
 expect(missavAdapter.classifyRoute(new URL(`${origin}/dm75/cn/abc-001-uncensored-leak`))).toEqual({ kind: 'detail', mainId: 'abc-001-uncensored-leak' });
 document.querySelector('a.text-secondary')!.setAttribute('href', `${origin}/dm75/cn/abc-001-uncensored-leak`);
 const p = parse(); if (p.snapshot.kind === 'unsupported') throw Error('Fixture'); expect(p.snapshot.movies[0].ref.externalId).toBe('abc-001-uncensored-leak');
});
it('does not infer date/code from titles or accept duplicate explicit detail fields', () => {
 document.head.innerHTML = ''; document.body.innerHTML = detail();
 const row = [...document.querySelectorAll('.text-secondary')].find(n => n.textContent?.startsWith('番号:'))!;
 row.insertAdjacentHTML('afterend', row.outerHTML.replace('ABC-001', 'XYZ-002'));
 const p = parse(`${origin}/dm75/cn/abc-001-uncensored-leak`); if (p.snapshot.kind === 'unsupported') throw Error('Fixture');
 expect(p.snapshot.movies[0].code).toBeUndefined();
 document.querySelector('video')!.remove(); expect(parse(`${origin}/dm75/cn/abc-001-uncensored-leak`).snapshot.kind).toBe('unsupported');
});
