/**
 * @file avmoo.ts
 * @description AVMOO 列表、详情与演员页适配。
 *              站点是 Vue SPA：路由带语言前缀（ja|en|tw|cn），列表在 /<lang>/released 与
 *              /<lang>/popular，详情在 /<lang>/movies/<id>，演员在 /<lang>/actresses/<id>。
 *              封面来自 DMM 存储：poster/ps.jpg 为 147px 缩略、poster/pl.jpg 为 800px 源图。
 * @module features/siteSupport
 */
import { readDetailMetadata, resolveEntityRoute, type EntityRoutes } from './detailMetadata';
import { explicitCode, safeHttpUrl, sourceText, pageLocale } from './pageValues';
import { observeMovieCards, observeSinglePage, type ParsedMovieCard } from '../application/pageObservation';
import { unsupportedPage, type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
import { SITE_DATA_KINDS } from '../domain/dataKinds';

const ENTITY_ROUTES: EntityRoutes = { actor: 'actresses', director: 'directors', maker: 'studios', publisher: 'labels', series: 'series', genre: 'genres' };
const OBSERVED_ATTRIBUTES = ['href', 'src', 'title', 'class', 'id', 'alt'];
const LANGUAGE_PREFIXES = new Set(['ja', 'en', 'tw', 'cn']);
const ENTITY_LIST_ROUTES = new Set(['directors', 'studios', 'labels', 'series', 'genres']);

/** 路由候选：语言前缀可选；movies/<id> 详情，released/popular/search/实体列表为列表，actresses/<id> 演员。 */
export function classifyAvmooRoute(url: URL): SiteRoute | null {
  const segments = url.pathname.split('/').filter(Boolean);
  if (LANGUAGE_PREFIXES.has(segments[0])) segments.shift();
  const [first, second] = segments;
  if (!first) return { kind: 'list', mainId: url.pathname };
  if (first === 'movies' && second) return { kind: 'detail', mainId: second };
  if (first === 'released' || first === 'popular') return { kind: 'list', mainId: url.pathname };
  if (first === 'search' && second) return { kind: 'list', mainId: decodeURIComponent(second) };
  if (first === 'actresses' && second) return { kind: 'actor', mainId: second };
  if (ENTITY_LIST_ROUTES.has(first) && second) return { kind: 'list', mainId: second };
  return null;
}

function parseCard(root: Element, context: SiteContext): { movie: MovieSnapshot; binding: MovieBinding } | null {
  const link = (root.tagName === 'A' ? root : root.querySelector('a[href]')) as HTMLAnchorElement | null;
  const url = safeHttpUrl(link?.getAttribute('href'), context.origin);
  if (!link || !url || url.origin !== context.origin) return null;
  const route = classifyAvmooRoute(url);
  if (route?.kind !== 'detail') return null;
  // 番号在 .movie-meta 首枚 span（次枚是发行日期）；标题在封面 img[alt]，回落信息区首行。
  const code = explicitCode(root.querySelector('.movie-meta span')?.textContent);
  const image = root.querySelector<HTMLImageElement>('img.poster');
  const title = image?.getAttribute('alt')?.trim() || root.querySelector('.movie-name span')?.textContent?.trim() || undefined;
  const cover = safeHttpUrl(image?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: route.mainId };
  return {
    movie: {
      ref, url: url.origin + url.pathname,
      ...(code ? { code } : {}),
      ...(title ? { title: { value: title, coverage: 'partial' } as const } : {}),
      ...(cover ? { coverUrl: { value: cover.href, coverage: 'partial' } as const } : {}),
    },
    // previewHost 留空：AVMOO 封面 img 无独立容器，悬停预览暂不挂载（站点未列入预览名单）。
    binding: { ref, root, link, badgeHost: root.querySelector('.movie-info') ?? root },
  };
}

function parseDetail(context: SiteContext, document: Document): SitePage {
  const info = document.querySelector('.detail-list');
  const heading = document.querySelector('h1');
  if (!info || !heading) return unsupportedPage('missing-content');
  // 番号取「品番/識別碼」行（比 h1 前缀稳）；标题取 h1 去掉番号前缀。
  // 行标签随站点语言变体：ja（品番/発売日/収録時間/監督/メーカー/レーベル/シリーズ/ジャンル）与 zh（識別碼/發行日期/長度/製作商/發行商/類別/演員）都登记。
  const codeRow = [...info.querySelectorAll('.detail-row')].find(row =>
    /^(?:識別碼|识别码|品番|ID)\s*[:：]?$/i.test(row.querySelector('.detail-label')?.textContent?.trim() || ''));
  const code = explicitCode(sourceText(codeRow?.querySelector('.detail-value')));
  const headingText = sourceText(heading).replace(/\s+/g, ' ').trim();
  const title = code && headingText.startsWith(code.raw + ' ') ? headingText.slice(code.raw.length).trim() : headingText;
  const cover = safeHttpUrl(document.querySelector('img.poster')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const movie: MovieSnapshot = {
    ...readDetailMetadata({ context, root: info, rowSelector: '.detail-row', labelSelector: '.detail-label', valueSelector: '.detail-value', routes: ENTITY_ROUTES, actorContainers: [document.querySelector('section.actresses') ?? info], labels: {
      releaseDate: /^(?:發行時間|发行时间|発売日|Release|Released)/i, durationMinutes: /^(?:長度|长度|収録時間|Length)/i,
      actors: /^(?:演員|演员|女優|Cast)/i, directors: /^(?:導演|导演|監督|Director)/i,
      makers: /^(?:製作商|制作商|メーカー|Studio|Maker)/i, publishers: /^(?:發行商|发行商|レーベル|Label)/i,
      series: /^(?:系列|シリーズ|Series)/i, genres: /^(?:類別|类别|ジャンル|Genre)/i,
    } }),
    ref, url: context.url,
    ...(code ? { code } : {}),
    ...(title ? { title: { value: title, coverage: 'complete' } as const } : {}),
    ...(cover ? { coverUrl: { value: cover.href, coverage: 'complete' } as const } : {}),
  };
  return { snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' }, bindings: { movies: [{ ref, root: heading, badgeHost: heading }] } };
}

function listPage(context: SiteContext, document: Document, parsed: ParsedMovieCard[]): SitePage {
  if (!parsed.length) return unsupportedPage('missing-content');
  if (context.route.kind === 'detail') return unsupportedPage('unsupported-route');
  const root = document.querySelector('.masonry-wall');
  const filterExempt = /^\/(?:ja\/|en\/|tw\/|cn\/)?search(?:\/|$)/.test(new URL(context.url).pathname);
  return {
    snapshot: {
      kind: context.route.kind, context, coverage: 'partial',
      ...(context.route.kind === 'actor' ? { subject: { siteId: context.siteId, kind: 'actor' as const, externalId: context.route.mainId } } : {}),
      movies: parsed.map(item => item.movie),
    },
    bindings: {
      movies: parsed.map(item => item.binding),
      ...(root ? { list: { root, filterExempt } } : {}),
    },
  };
}

export const avmooAdapter: SiteAdapter = {
  siteId: 'avmoo',
  dataKinds: SITE_DATA_KINDS.avmoo,
  // 与 JavBus 同语义：进入详情即视为已浏览。
  autoRecordViewedOnDetail: true,
  panelLightTheme: true,
  contentFilterProfile: {
    titleSelectors: ['.movie-name span'],
    codeSelectors: ['.movie-meta span:first-child'],
    detailPageSelectors: ['.detail-list'],
  },
  classifyRoute: classifyAvmooRoute,
  resolveEntityRef: url => resolveEntityRoute(url, 'avmoo', ENTITY_ROUTES),
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    const parsed = [...document.querySelectorAll('.movie-card')]
      .map(root => parseCard(root, context)).filter((item): item is NonNullable<typeof item> => item !== null);
    return listPage(context, document, parsed);
  },
  observe(context, document, initial, onPage) {
    const currentContext = () => ({ ...context, locale: pageLocale(document) });
    if (context.route.kind === 'detail') {
      return observeSinglePage(document, initial, () => parseDetail(currentContext(), document), onPage, OBSERVED_ATTRIBUTES);
    }
    return observeMovieCards({
      document, initial, selector: '.movie-card', attributes: OBSERVED_ATTRIBUTES,
      readCard: root => parseCard(root, currentContext()),
      readPage: cards => listPage(currentContext(), document, cards), onPage,
    });
  },
};