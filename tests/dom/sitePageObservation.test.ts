/**
 * @file sitePageObservation.test.ts
 * @description 只读站点会话的增量快照与取消
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSitePageSession, createSiteRegistry, javbusAdapter, type SitePage } from '../../apps/extension/src/features/siteSupport';

const card = (code: string, title = 'Synthetic title') => `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-info"><date>${code}</date></div><div class="photo-frame"><img title="${title}" src="/cover.jpg"></div></a></div>`;
const input = (url = 'https://www.javbus.com/') => ({ url, document, pageInstanceId: 'synthetic-page' });
const tick = async () => { await new Promise(resolve => setTimeout(resolve, 0)); };
const registry = () => createSiteRegistry([{ adapter: javbusAdapter, origins: ['https://www.javbus.com'] }]);
function content(page: SitePage) {
  if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
  return page.snapshot;
}
let session: ReturnType<typeof createSitePageSession> | undefined;
let pages: SitePage[];
function start() {
  session = createSitePageSession({ registry: registry(), onPage: page => pages.push(page) });
  session.update(input());
  return session;
}

describe('observed site page sessions', () => {
  beforeEach(() => { document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}</div>`; document.documentElement.lang = ''; pages = []; });
  afterEach(() => { session?.dispose(); session = undefined; });

  it('publishes appended cards while preserving source identity and partial coverage', async () => {
    start();
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('XYZ-002'));
    await tick();
    expect(pages).toHaveLength(2);
    expect(content(pages[1]).movies.map(movie => movie.code?.normalized)).toEqual(['ABC-001', 'XYZ-002']);
    expect(content(pages[1]).coverage).toBe('partial');
  });

  it('withholds a card during a contradictory href change and restores it once source fields agree', async () => {
    start();
    document.querySelector('a.movie-box')?.setAttribute('href', '/XYZ-002'); await tick();
    expect(pages[1]?.snapshot).toEqual({ kind: 'unsupported', reason: 'missing-content' });
    const field = document.querySelector('.photo-info date'); if (field) field.textContent = 'XYZ-002';
    document.querySelector('img')?.setAttribute('title', 'New title'); await tick();
    expect(content(pages[2]).movies[0]).toMatchObject({ ref: { externalId: 'XYZ-002' }, code: { normalized: 'XYZ-002' }, title: { value: 'New title' } });
  });

  it('updates an explicit field without treating unchanged markup as a new snapshot', async () => {
    start();
    document.querySelector('img')?.setAttribute('title', 'Changed title');
    await tick();
    expect(content(pages[1]).movies[0].title?.value).toBe('Changed title');
    document.querySelector('img')?.setAttribute('title', 'Changed title');
    await tick();
    expect(pages).toHaveLength(2);
  });

  it('publishes replacement DOM bindings even if the movie evidence is unchanged', async () => {
    start();
    const previous = pages[0].bindings.movies[0].root;
    const container = document.querySelector('#waterfall');
    if (container) container.innerHTML = card('ABC-001');
    await tick();
    expect(pages).toHaveLength(2);
    expect(content(pages[1])).toEqual(content(pages[0]));
    expect(pages[1].bindings.movies[0].root).not.toBe(previous);
  });

  it('does not interpret removed cards as a complete empty source and can observe reappearing content', async () => {
    start();
    document.querySelector('.item')?.remove();
    await tick();
    expect(pages[1].snapshot).toEqual({ kind: 'unsupported', reason: 'missing-content' });
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('XYZ-002'));
    await tick();
    expect(content(pages[2]).movies[0].code?.normalized).toBe('XYZ-002');
  });

  it('ignores extension-owned mounts and unrelated page changes', async () => {
    start();
    const badge = document.createElement('span'); badge.dataset.javdbExtensionOwned = '1'; badge.textContent = 'Synthetic badge';
    document.querySelector('.photo-info')?.append(badge);
    document.body.append(document.createElement('aside'));
    await tick();
    badge.textContent = 'Updated badge'; badge.remove();
    await tick();
    expect(pages).toHaveLength(1);
  });

  it('keeps two DOM cards for the same source instead of using the code as a mount key', async () => {
    start(); document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('ABC-001')); await tick();
    expect(pages[1].bindings.movies).toHaveLength(2);
    expect(pages[1].bindings.movies[0].root).not.toBe(pages[1].bindings.movies[1].root);
  });

  it('stops using a list that no longer matches and notices it becoming a list again', async () => {
    start();
    const container = document.querySelector('#waterfall');
    container?.setAttribute('id', 'other-container'); await tick();
    expect(pages[1]?.snapshot.kind).toBe('unsupported');
    container?.setAttribute('id', 'waterfall'); await tick();
    expect(content(pages[2]).movies[0].code?.normalized).toBe('ABC-001');
  });

  it('tracks a replaced list container, next link and page language', async () => {
    start();
    document.body.innerHTML = `<div id="waterfall">${card('XYZ-002')}</div><a id="next" href="/page/2">Next</a>`;
    document.documentElement.lang = 'ja'; await tick();
    expect(content(pages[1]).context.locale).toBe('ja');
    expect(content(pages[1]).movies[0].code?.normalized).toBe('XYZ-002');
    expect(pages[1].bindings.nextPage?.getAttribute('href')).toBe('/page/2');
    document.querySelector('#next')?.setAttribute('href', '/page/3'); await tick();
    expect(pages).toHaveLength(3);
  });

  it('aborts the previous page and keeps one observer after duplicate updates', async () => {
    const signals: AbortSignal[] = [];
    session = createSitePageSession({ registry: registry(), onPage: (page, signal) => { pages.push(page); signals.push(signal); } });
    session.update(input()); session.update(input());
    expect(pages).toHaveLength(1);
    session.update(input('https://www.javbus.com/page/2'));
    expect(signals[0].aborted).toBe(true);
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('XYZ-002')); await tick();
    expect(pages).toHaveLength(3);
    expect(content(pages[2]).context.url).toBe('https://www.javbus.com/page/2');
  });

  it('stops pending mutation delivery after disposal', async () => {
    start(); document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('XYZ-002'));
    session?.dispose(); await tick();
    expect(pages).toHaveLength(1);
  });

  it('updates the detail title without including an extension-owned title badge', async () => {
    document.body.innerHTML = '<div class="container"><h3>ABC-001 First title</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div>';
    session = createSitePageSession({ registry: registry(), onPage: page => pages.push(page) });
    session.update(input('https://www.javbus.com/ABC-001'));
    const heading = document.querySelector('h3');
    if (heading) heading.textContent = 'ABC-001 Second title';
    await tick();
    expect(content(pages[1]).movies[0].title?.value).toBe('Second title');
    const badge = document.createElement('span'); badge.dataset.javdbExtensionOwned = '1'; badge.textContent = 'Owned'; heading?.append(badge);
    await tick();
    expect(pages).toHaveLength(2);
    document.querySelector('.info')?.append(document.createTextNode(' ')); await tick();
    expect(content(pages.at(-1) as SitePage).movies[0].title?.value).toBe('Second title');
  });
});
