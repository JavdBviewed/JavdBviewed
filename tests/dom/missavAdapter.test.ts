import { missavCard as card, missavDetail as detail, missavDetailRealActorHrefs as detailRealHref } from '../fixtures/missav';
import { resolveMissavEntityRef } from '../../apps/extension/src/features/siteSupport/adapters/missavDetail';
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

// ===== WP-C 2026-11-16：/actresses/ 路由识别 + 实体链接 locale 可选 + 订阅 tab 自有 hash =====
describe('MissAV 演员路由分类（真页 href 三形态；网格/页头按推断，待真机转正）', () => {
  const classify = (path: string) => missavAdapter.classifyRoute(new URL(`${origin}${path}`));
  it('演员个人页在无 locale、dm+无 locale、带 locale 形态下均为 actor，mainId 保留百分号编码原段', () => {
    expect(classify('/actresses/%E7%BE%8E%E5%9C%92%E5%92%8C%E8%8A%B1')).toEqual({ kind: 'actor', mainId: 'actresses/%E7%BE%8E%E5%9C%92%E5%92%8C%E8%8A%B1' });
    expect(classify('/dm103/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82')).toEqual({ kind: 'actor', mainId: 'actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82' });
    expect(classify('/cn/actresses/abc')).toEqual({ kind: 'actor', mainId: 'actresses/abc' });
    expect(classify('/dm2/ja/actors/some-one')).toEqual({ kind: 'actor', mainId: 'actors/some-one' });
    expect(classify('/actresses/abc/')).toEqual({ kind: 'actor', mainId: 'actresses/abc' });
  });
  it('演员索引与排行页分类为 list；畸形或多段形态不认', () => {
    expect(classify('/actresses')).toEqual({ kind: 'list', mainId: 'actresses' });
    expect(classify('/cn/actresses/ranking')).toEqual({ kind: 'list', mainId: 'actresses/ranking' });
    expect(classify('/dm5/cn/actors')).toEqual({ kind: 'list', mainId: 'actors' });
    expect(classify('/cn/actresses/a/b')).toBeNull();
    expect(classify('/cn/actresses//')).toBeNull();
    expect(classify('/cn/actress/abc')).toBeNull();
  });
  it('演员页按推断网格解析：影片卡集合 + subject + h1.text-nord6 页头名', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = `<main><h1 class="text-nord6">花園和花</h1><div class="grid grid-cols-2">${card()}</div></main>`;
    const p = parse(`${origin}/dm103/actresses/%E8%8A%B1%E5%9C%92`);
    if (p.snapshot.kind !== 'actor') throw Error(`Fixture: ${p.snapshot.kind}`);
    expect(p.snapshot.subject).toEqual({ siteId: 'missav', kind: 'actor', externalId: 'actresses/%E8%8A%B1%E5%9C%92' });
    expect(p.snapshot.movies).toHaveLength(1);
    expect(p.bindings.actor?.name).toBe('花園和花');
  });
  it('演员页无有效影片卡时 unsupported，不伪造 subject 页', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<main><h1 class="text-nord6">x</h1></main>';
    expect(parse(`${origin}/actresses/x`).snapshot.kind).toBe('unsupported');
  });
  it('演员页缺少页头时只缺 actor 绑定，不伪造名称', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = `<main><div class="grid grid-cols-2">${card()}</div></main>`;
    const p = parse(`${origin}/actresses/%E8%8A%B1%E5%9C%92`);
    if (p.snapshot.kind !== 'actor') throw Error(`Fixture: ${p.snapshot.kind}`);
    expect(p.bindings.actor).toBeUndefined();
  });
});

describe('MissAV 实体链接 locale 段可选（真页无 locale 形态不再静默丢弃）', () => {
  const ref = (path: string) => resolveMissavEntityRef(new URL(`${origin}${path}`));
  it('三形态+带 locale 形态全绿', () => {
    expect(ref('/actresses/x')).toEqual({ siteId: 'missav', kind: 'actor', externalId: 'actresses/x' });
    expect(ref('/dm103/actresses/%E7%B5%90')).toEqual({ siteId: 'missav', kind: 'actor', externalId: 'actresses/%E7%B5%90' });
    expect(ref('/cn/actresses/x')).toEqual({ siteId: 'missav', kind: 'actor', externalId: 'actresses/x' });
    expect(ref('/dm5/cn/genres/genre-one')).toEqual({ siteId: 'missav', kind: 'genre', externalId: 'genres/genre-one' });
    expect(ref('/en/directors/d1')).toEqual({ siteId: 'missav', kind: 'director', externalId: 'directors/d1' });
  });
  it('越界形态仍为 null：索引、多段、query/hash、超长 slug', () => {
    expect(ref('/actresses')).toBeNull();
    expect(ref('/actresses/a/b')).toBeNull();
    expect(ref('/cn/genres/x?token=private')).toBeNull();
    expect(ref('/cn/genres/x#part')).toBeNull();
    expect(ref(`/cn/actresses/${'a'.repeat(481)}`)).toBeNull();
    expect(ref('/cn/makers/not-supported')).toBeNull();
  });
  it('真页 href 形态详情解析产出演员与类型（不再静默丢弃）', () => {
    document.head.innerHTML = '';
    document.body.innerHTML = detailRealHref();
    const p = parse(`${origin}/dm75/cn/abc-001-uncensored-leak`);
    if (p.snapshot.kind !== 'detail') throw Error(`Fixture: ${p.snapshot.kind}`);
    const movie = p.snapshot.movies[0];
    expect(movie.actors?.value.map(a => a.ref.externalId)).toEqual(['actors/actor-b', 'actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82']);
    expect(movie.genres?.value.map(g => g.ref.externalId)).toEqual(['genres/genre-one']);
  });
});

describe('MissAV 订阅 tab 自有 hash 放行（考证项：classify 拒一切 hash）', () => {
  const classify = (path: string) => missavAdapter.classifyRoute(new URL(`${origin}${path}`));
  const uuid = '9f1c2b3a-4d5e-4f60-8a7b-1c2d3e4f5a6b';
  it('只放行 #javdb-subscription-<uuid> 形态，其余 hash 与 query 仍拒', () => {
    expect(classify(`/dm103/actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82#javdb-subscription-${uuid}`)).toEqual({ kind: 'actor', mainId: 'actresses/%E7%B5%90%E6%9C%88%E3%82%8A%E3%81%82' });
    expect(classify(`/cn/abc-001#javdb-subscription-${uuid}`)).toEqual({ kind: 'detail', mainId: 'abc-001' });
    expect(classify('/cn/abc-001#javdb-subscription-nope')).toBeNull();
    expect(classify('/cn/abc-001#part')).toBeNull();
    expect(classify('/cn/abc-001?page=2')).toBeNull();
  });
});
