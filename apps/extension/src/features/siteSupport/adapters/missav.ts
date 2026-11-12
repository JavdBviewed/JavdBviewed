/** @file missav.ts @description MissAV已实勘列表/收藏适配与身份版别证据；完整slug是来源身份，标题不作跨站证明 @module features/siteSupport */
import { parseMissavDetail, resolveMissavEntityRef } from './missavDetail';
import { readMissavIdentityFacts, missavIdentityClass } from './missavIdentity';
import { observeMovieCards, observeSinglePage, type ParsedMovieCard } from '../application/pageObservation';
import { pageLocale, safeHttpUrl, sourceText } from './pageValues';
import { unsupportedPage, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
const locales = 'cn|en|ja|ko|ms|th|de|fr|vi|id|fil|pt';
const homePath = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/?$`);
const moviePath = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/([a-z0-9][a-z0-9._-]{0,511})/?$`);
const savedPath = new RegExp(`^/(?:dm[0-9]+/)?(?:${locales})/saved/?$`);
const reserved = new Set(['undefined', 'null', 'saved', 'saved-actresses', 'login', 'logout', 'register', 'search', 'actresses', 'actors', 'genres', 'makers', 'series', 'new', 'new-release', 'today-hot', 'weekly-hot', 'monthly-hot', 'uncensored', 'uncensored-leak', 'chinese-subtitle', 'dmca', 'contact', 'faq', 'terms', 'privacy']);
const cardSelector = '.thumbnail';
export function classifyMissavRoute(url: URL): SiteRoute | null {
  if (url.username || url.password || url.hash || url.search) return null;
  if (homePath.test(url.pathname)) return { kind: 'list', mainId: 'home' };
  // 收藏入口：用户提供的 /cn/saved 仅是收藏列表，不是影片ID；dm 前缀与详情页同一口径容忍。
  if (savedPath.test(url.pathname)) return { kind: 'collection', mainId: 'saved' };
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
function readCards(document: Document, context: SiteContext): ParsedMovieCard[] {
  return [...document.querySelectorAll(cardSelector)].flatMap(root => { const item = parseCard(root, context); return item ? [item] : []; });
}
// 列表与收藏共用卡片集合；收藏没有实勘过的分页/下一链接，不输出 nextPage，也不虚构分页身份。
function cardPage(context: SiteContext, kind: 'list' | 'collection', cards: ParsedMovieCard[]): SitePage {
  if (!cards.length) return unsupportedPage('missing-content');
  let listRoot = cards[0].binding.root.parentElement;
  while (listRoot && !cards.every(card => listRoot!.contains(card.binding.root))) listRoot = listRoot.parentElement;
  return {
    snapshot: { kind, context, movies: cards.map(card => card.movie), coverage: 'partial' },
    bindings: { movies: cards.map(card => card.binding), ...(listRoot ? { list: { root: listRoot, filterExempt: false } } : {}) },
  };
}
/** CSS grid随display变化自行布局；不调用或模拟原站脚本。后台注入要求函数自包含。 */
function refreshMissavListLayout(expectedUrl: string): boolean {
  return location.href === expectedUrl && !!document.querySelector('.thumbnail');
}
export const missavAdapter: SiteAdapter = {
  siteId: 'missav',
  identityClass: missavIdentityClass,
  classifyRoute: classifyMissavRoute,
  resolveEntityRef: resolveMissavEntityRef,
  refreshListLayout: refreshMissavListLayout,
  parse(context, document) {
    if (context.route.kind === 'detail') {
      const page = parseMissavDetail(context, document);
      // 身份版别只来自已核实的 canonical slug 变体证据；提取不到不写入，保持 unknown。
      if (page.snapshot.kind === 'detail') page.snapshot.movies[0].identityFacts = readMissavIdentityFacts(document, context.origin);
      return page;
    }
    const cards = readCards(document, context);
    if (context.route.kind === 'collection') return cardPage(context, 'collection', cards);
    if (context.route.kind !== 'list') return unsupportedPage('missing-content');
    return cardPage(context, 'list', cards);
  },
  observe(context, document, initial, onPage) {
    if (context.route.kind === 'detail') return observeSinglePage(document, initial, () => {
      const page = parseMissavDetail({ ...context, locale: pageLocale(document) }, document);
      if (page.snapshot.kind === 'detail') page.snapshot.movies[0].identityFacts = readMissavIdentityFacts(document, context.origin);
      return page;
    }, onPage, ['href', 'content', 'data-poster', 'class', 'lang']);
    const kind = context.route.kind === 'collection' ? 'collection' as const : 'list' as const;
    return observeMovieCards({ document, initial, selector: cardSelector,
      attributes: ['href', 'src', 'data-src', 'class', 'lang', 'style', 'x-show'],
      readCard: root => parseCard(root, { ...context, locale: pageLocale(document) }),
      readPage: cards => cardPage({ ...context, locale: pageLocale(document) }, kind, cards), onPage });
  },
};
