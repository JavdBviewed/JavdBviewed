/**
 * @file siteMovieObservation.test.ts
 * @description 增量观察的解析工作量与非站点专属边界
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeMovieCards, type ParsedMovieCard } from '../../apps/extension/src/features/siteSupport/application/pageObservation';
import type { SitePage } from '../../apps/extension/src/features/siteSupport';

let stop: (() => void) | undefined;
const tick = async () => { await new Promise(resolve => setTimeout(resolve, 0)); };
function read(root: Element): ParsedMovieCard {
  const ref = { siteId: 'synthetic-catalog', kind: 'movie' as const, externalId: root.getAttribute('data-id') ?? '' };
  return { movie: { ref, url: 'https://catalog.example/' + ref.externalId, title: { value: root.textContent ?? '', coverage: 'partial' } }, binding: { ref, root } };
}
function readPage(cards: ParsedMovieCard[]): SitePage {
  return { snapshot: { kind: 'list', context: { siteId: 'synthetic-catalog', origin: 'https://catalog.example', url: 'https://catalog.example/', locale: 'und', pageInstanceId: 'one', route: { kind: 'list', mainId: '/' } }, coverage: 'partial', movies: cards.map(card => card.movie) }, bindings: { movies: cards.map(card => card.binding) } };
}
function setup() {
  const readCard = vi.fn(read); const onPage = vi.fn();
  const initial = readPage([...document.querySelectorAll('article')].map(read));
  stop = observeMovieCards({ document, selector: 'article', initial, readCard, readPage, onPage });
  return { readCard, onPage };
}
describe('incremental card observation', () => {
  beforeEach(() => { document.body.innerHTML = '<main>' + Array.from({ length: 40 }, (_, index) => `<article data-id="item-${index}">Title ${index}</article>`).join('') + '</main>'; });
  afterEach(() => { stop?.(); stop = undefined; });

  it('only parses a new card in a list of forty existing cards', async () => {
    const { readCard, onPage } = setup();
    document.querySelector('main')?.insertAdjacentHTML('beforeend', '<article data-id="new">New title</article>');
    await tick();
    expect(readCard).toHaveBeenCalledTimes(1);
    expect(onPage).toHaveBeenCalledOnce();
    expect(onPage.mock.calls[0][0].bindings.movies).toHaveLength(41);
  });

  it('only parses the changed card and does not reparse cards for unrelated or owned nodes', async () => {
    const { readCard, onPage } = setup();
    const card = document.querySelector('article'); if (card) card.textContent = 'Changed title';
    await tick(); expect(readCard).toHaveBeenCalledTimes(1);
    readCard.mockClear(); onPage.mockClear();
    document.body.append(document.createElement('aside'));
    const owned = document.createElement('span'); owned.dataset.javdbExtensionOwned = '1'; card?.append(owned);
    await tick();
    expect(readCard).not.toHaveBeenCalled(); expect(onPage).not.toHaveBeenCalled();
  });

  it('discovers cards when an ancestor becomes eligible through an adapter-specific attribute', async () => {
    document.body.innerHTML = '<main data-ready="no"><article data-id="one">Title</article></main>';
    const onPage = vi.fn();
    stop = observeMovieCards({ document, selector: 'main[data-ready="yes"] article', initial: readPage([]), readCard: read, readPage, onPage });
    document.querySelector('main')?.setAttribute('data-ready', 'yes'); await tick();
    expect(onPage).toHaveBeenCalledOnce();
    expect(onPage.mock.calls[0][0].bindings.movies).toHaveLength(1);
    document.querySelector('main')?.setAttribute('data-ready', 'no'); await tick();
    expect(onPage.mock.calls[1][0].bindings.movies).toHaveLength(0);
  });

  it('removes a detached card without re-reading the remaining thirty-nine', async () => {
    const { readCard, onPage } = setup(); document.querySelector('article')?.remove(); await tick();
    expect(readCard).not.toHaveBeenCalled(); expect(onPage.mock.calls[0][0].bindings.movies).toHaveLength(39);
  });
});
