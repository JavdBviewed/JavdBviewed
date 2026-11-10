/** @file missav.ts @description MissAV已实勘列表适配；完整slug是来源身份，标题不作跨站证明 @module features/siteSupport */
import { parseMissavDetail, resolveMissavEntityRef } from './missavDetail';
import { observeMovieCards, observeSinglePage, type ParsedMovieCard } from '../application/pageObservation';
import { pageLocale, safeHttpUrl, sourceText } from './pageValues';
import { unsupportedPage, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
const locales = 'cn|en|ja|ko|ms|th|de|fr|vi|id|fil|pt';
const homePath = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/?$`);
const moviePath = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/([a-z0-9][a-z0-9._-]{0,511})/?$`);
const reserved = new Set(['undefined', 'null', 'saved', 'saved-actresses', 'login', 'logout', 'register', 'search', 'actresses', 'actors', 'genres', 'makers', 'series', 'new', 'new-release', 'today-hot', 'weekly-hot', 'monthly-hot', 'uncensored', 'uncensored-leak', 'chinese-subtitle', 'dmca', 'contact', 'faq', 'terms', 'privacy']);
const cardSelector = '.thumbnail';
export function classifyMissavRoute(url: URL): SiteRoute | null {
  if (url.username || url.password || url.hash || url.search) return null;
  if (homePath.test(url.pathname)) return { kind: 'list', mainId: 'home' };
  const match = moviePath.exec(url.pathname);
  return match && !reserved.has(match[1]) ? { kind: 'detail', mainId: match[1] } : null;
}
function parseCard(root: Element, context: SiteContext): ParsedMovieCard | null {
  if (root.closest('[data-javdb-extension-owned]') || root.hasAttribute('x-show') && (root as HTMLElement).style.display === 'none') return null;
  const links = [...root.querySelectorAll<HTMLAnchorElement>('a.text-secondary[href]')].filter(link => !link.closest('[data-javdb-extension-owned]'));
  if (links.length !== 1) return null;
  const link = links[0];
  const url = safeHttpUrl(link.getAttribute('href'), context.origin);
  const route = url && url.origin === context.origin ? classifyMissavRoute(url) : null;
  const title = sourceText(link);
  if (!url || route?.kind !== 'detail' || !title || title.length > 4096) return null;
  const image = root.querySelector('img');
  const cover = [image?.getAttribute('src'), image?.getAttribute('data-src')]
    .map(value => safeHttpUrl(value, context.origin)).find(value => value && !value.search && !value.hash);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: route.mainId };
  return {
    movie: { ref, url: url.href, title: { value: title, coverage: 'partial' }, ...(cover ? { coverUrl: { value: cover.href, coverage: 'partial' } as const } : {}) },
    binding: { ref, root, link, badgeHost: root.querySelector('.relative') ?? root },
  };
}
function listPage(context: SiteContext, cards: ParsedMovieCard[]): SitePage {
  if (!cards.length) return unsupportedPage('missing-content');
  let listRoot = cards[0].binding.root.parentElement;
  while (listRoot && !cards.every(card => listRoot!.contains(card.binding.root))) listRoot = listRoot.parentElement;
  return {
    snapshot: { kind: 'list', context, movies: cards.map(card => card.movie), coverage: 'partial' },
    bindings: { movies: cards.map(card => card.binding), ...(listRoot ? { list: { root: listRoot, filterExempt: false } } : {}) },
  };
}
/** CSS grid随display变化自行布局；不调用或模拟原站脚本。后台注入要求函数自包含。 */
function refreshMissavListLayout(expectedUrl: string): boolean {
  return location.href === expectedUrl && !!document.querySelector('.thumbnail');
}
export const missavAdapter: SiteAdapter = {
  siteId: 'missav',
  classifyRoute: classifyMissavRoute,
  resolveEntityRef: resolveMissavEntityRef,
  refreshListLayout: refreshMissavListLayout,
  parse(context, document) {
    if (context.route.kind === 'detail') return parseMissavDetail(context, document);
    if (context.route.kind !== 'list') return unsupportedPage('missing-content');
    return listPage(context, [...document.querySelectorAll(cardSelector)].flatMap(root => { const item = parseCard(root, context); return item ? [item] : []; }));
  },
  observe(context, document, initial, onPage) {
    if (context.route.kind === 'detail') return observeSinglePage(document, initial, () => parseMissavDetail({ ...context, locale: pageLocale(document) }, document), onPage, ['href', 'content', 'data-poster', 'class', 'lang']);
    return observeMovieCards({ document, initial, selector: cardSelector,
      attributes: ['href', 'src', 'data-src', 'class', 'lang', 'style', 'x-show'],
      readCard: root => parseCard(root, { ...context, locale: pageLocale(document) }),
      readPage: cards => listPage({ ...context, locale: pageLocale(document) }, cards), onPage });
  },
};
