import { missavCard as card, missavDetail as detail } from '../fixtures/missav';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSiteRegistry } from '../../apps/extension/src/features/siteSupport/application/siteRegistry';
import { missavAdapter } from '../../apps/extension/src/features/siteSupport/adapters/missav';
import { readMissavIdentityFacts, missavIdentityClass } from '../../apps/extension/src/features/siteSupport/adapters/missavIdentity';
import type { SiteEntityRef } from '../../apps/extension/src/features/siteSupport/domain/types';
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
  // /cn/saved 现为收藏路由：有卡 → collection（ref 仍指向完整变体 slug）；无卡 → unsupported。
  const saved = parse(`${origin}/cn/saved`); expect(saved.snapshot.kind).toBe('collection');
  if (saved.snapshot.kind === 'collection') {
    expect(saved.snapshot.movies[0].ref.externalId).toBe('abc-001-chinese-subtitle');
    expect(saved.snapshot.movies[0].url).toBe(`${origin}/cn/abc-001-chinese-subtitle`);
  }
  expect(parse(`${origin}/cn/abc-001`).snapshot.kind).toBe('unsupported');
  document.body.innerHTML = '<main><h1>我的影片收藏</h1></main>';
  expect(parse(`${origin}/cn/saved`).snapshot.kind).toBe('unsupported');
  document.body.innerHTML = '<main><div class="grid grid-cols-2"></div></main>';
  expect(parse(`${origin}/cn/saved`).snapshot.kind).toBe('unsupported');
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
 // 无码变体 canonical 产出已核实版别事实；基础/字幕变体不产出，不伪造。
 expect(p.snapshot.movies[0].identityFacts).toEqual([{ name: 'missav.edition', value: 'uncensored' }]);
 document.querySelector('link[rel="canonical"]')!.setAttribute('href', `${origin}/cn/abc-001-chinese-subtitle`);
 const sub = parse(`${origin}/cn/abc-001-chinese-subtitle`); if (sub.snapshot.kind !== 'detail') throw Error('Fixture');
 expect(sub.snapshot.movies[0].identityFacts).toEqual([]);
 document.querySelector('link[rel="canonical"]')!.setAttribute('href', `${origin}/cn/abc-002`);
 expect(parse(`${origin}/dm75/cn/abc-001-uncensored-leak`).snapshot.kind).toBe('unsupported');
});
describe('MissAV 身份版别证据只来自已核实 canonical slug 变体', () => {
 const subject = (slug: string, siteId: 'missav' | 'javbus' = 'missav'): SiteEntityRef => ({ siteId, kind: 'movie', externalId: slug });
 const evidence = (facts: { name: string; value: string }[], scheme: 'av-catalog' | 'fc2-ppv' = 'av-catalog') => ({ scheme, code: 'ABC-001', facts });
 it('读取 canonical 的无码变体事实；基础/字幕变体与异域/带 query canonical 一律不采信', () => {
  document.head.innerHTML = ''; document.body.innerHTML = detail();
  expect(readMissavIdentityFacts(document, origin)).toEqual([{ name: 'missav.edition', value: 'uncensored' }]);
  for (const canonical of [`${origin}/cn/abc-001`, `${origin}/cn/abc-001-chinese-subtitle`, `https://evil.example/cn/abc-001-uncensored-leak`, `${origin}/cn/abc-001-uncensored-leak?token=private`, `${origin}/cn/abc-001-uncensored-leak#part`]) {
   document.querySelector('link[rel="canonical"]')!.setAttribute('href', canonical);
   expect(readMissavIdentityFacts(document, origin), canonical).toEqual([]);
  }
  document.head.innerHTML = '';
  expect(readMissavIdentityFacts(document, origin)).toEqual([]);
 });
 it('只对当前作品的无码变体且恰有一个已核实事实时给出版别，否则 undefined 不伪造', () => {
  expect(missavIdentityClass(evidence([{ name: 'missav.edition', value: 'uncensored' }]), subject('abc-001-uncensored-leak'))).toBe('catalog-uncensored');
  for (const slug of ['abc-001', 'abc-001-chinese-subtitle']) expect(missavIdentityClass(evidence([{ name: 'missav.edition', value: 'uncensored' }]), subject(slug)), slug).toBeUndefined();
  // 完整变体 slug 归一化不出番号，版别绑定 slug 而非番号；事实缺失/多余/异名/异值/跨站/异 scheme 一律 undefined。
  expect(missavIdentityClass(evidence([]), subject('abc-001-uncensored-leak'))).toBeUndefined();
  expect(missavIdentityClass(evidence([{ name: 'missav.edition', value: 'uncensored' }, { name: 'extra.fact', value: 'x' }]), subject('abc-001-uncensored-leak'))).toBeUndefined();
  expect(missavIdentityClass(evidence([{ name: 'javbus.uc', value: '0' }]), subject('abc-001-uncensored-leak'))).toBeUndefined();
  expect(missavIdentityClass(evidence([{ name: 'missav.edition', value: 'censored' }]), subject('abc-001-uncensored-leak'))).toBeUndefined();
  expect(missavIdentityClass(evidence([{ name: 'missav.edition', value: 'uncensored' }]), subject('abc-001-uncensored-leak', 'javbus'))).toBeUndefined();
  expect(missavIdentityClass(evidence([], 'fc2-ppv'), subject('abc-001-uncensored-leak'))).toBeUndefined();
 });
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
