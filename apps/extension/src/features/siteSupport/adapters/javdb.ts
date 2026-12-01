/**
 * @file javdb.ts
 * @description JavDB 参考页面解析及旧记录键兼容
 * @module features/siteSupport
 */
import { readDetailMetadata, resolveEntityRoute, type EntityRoutes } from './detailMetadata';
import { observeSinglePage, observeMovieCards, type ParsedMovieCard } from '../application/pageObservation';
import { pageLocale, sourceText } from './pageValues';
import { explicitCode, safeHttpUrl as safeUrl } from './pageValues';
import { unsupportedPage, type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
import { SITE_DATA_KINDS } from '../domain/dataKinds';

const ENTITY_ROUTES: EntityRoutes = { actor: 'actors', director: 'directors', maker: 'makers', publisher: 'publishers', series: 'series' };
/** 真页已证的单分类查询和厂商下载筛选；未注册参数不被静默剥离。 */
function resolveJavdbEntityRef(url: URL) {
  if (url.hash || url.username || url.password) return null;
  const params = [...url.searchParams];
  if (/^\/tags\/?$/.test(url.pathname)) {
    if (params.length !== 1 || !['c2', 'c4', 'c5', 'c7'].includes(params[0][0])
      || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(params[0][1])) return null;
    return { siteId: 'javdb', kind: 'genre' as const, externalId: JSON.stringify(params[0]) };
  }
  const target = new URL(url.href);
  if (params.length === 1 && params[0][0] === 'f' && params[0][1] === 'download'
    && /^\/makers\/[^/]+\/?$/.test(target.pathname)) target.search = '';
  return resolveEntityRoute(target, 'javdb', ENTITY_ROUTES);
}
const CARD_SELECTOR = '.movie-list .item';
const CODE_SELECTOR = 'div.video-title > strong';

/** 旧列表键保留原始大小写、重复卡片顺序及 URL 内部 ID 回退。 */
export function collectJavdbListRecordIds(document: Document): string[] {
  return [...document.querySelectorAll(CARD_SELECTOR)].flatMap(item => {
    const title = item.querySelector(CODE_SELECTOR)?.textContent?.trim();
    if (title) return [title];
    const href = item.querySelector<HTMLAnchorElement>('a[href*="/v/"]')?.href || '';
    const id = href.match(/\/v\/([^/?#]+)/)?.[1];
    return id ? [id] : [];
  });
}

/** 路由仅给出候选页型，解析仍须验证内容结构。 */
export function classifyJavdbRoute(url: URL): SiteRoute | null {
  const path = url.pathname;
  // 保留旧初始化的前缀判定；候选路由不自动成为可入库的影片引用。
  if (path.startsWith('/v/')) return { kind: 'detail', mainId: path.slice(3).split('/')[0] };
  if (path.startsWith('/actors/')) return { kind: 'actor', mainId: path.slice(8).split('/')[0] };
  if (path === '/' || path === '/search' || /^\/(?:tags|makers|series|publishers|directors|genres)(?:\/[^/]+)?\/?$/.test(path)) {
    return { kind: 'list', mainId: path === '/search' ? url.searchParams.get('q') || url.searchParams.get('f') || path : path };
  }
  // 其他收藏路由须另行验证身份及完整空语义。
  return null;
}

function parseCard(root: Element, context: SiteContext): { movie: MovieSnapshot; binding: MovieBinding } | null {
  const link = root.querySelector<HTMLAnchorElement>('a[href*="/v/"]');
  const url = safeUrl(link?.getAttribute('href'), context.origin);
  if (!link || !url || url.origin !== context.origin || !/^\/v\/[^/]+\/?$/.test(url.pathname)) return null;
  const route = classifyJavdbRoute(url);
  if (route?.kind !== 'detail') return null;
  const rawCode = sourceText(root.querySelector(CODE_SELECTOR));
  const titleNode = root.querySelector('div.video-title')?.cloneNode(true) as Element | undefined;
  titleNode?.querySelector('strong')?.remove();
  const title = sourceText(titleNode);
  const cover = safeUrl(root.querySelector('img')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: route.mainId };
  const code = explicitCode(rawCode);
  return {
    movie: {
      ref, url: url.origin + url.pathname,
      ...(code ? { code } : {}),
      ...(title ? { title: { value: title, coverage: 'partial' } as const } : {}),
      ...(cover ? { coverUrl: { value: cover.href, coverage: 'partial' } as const } : {}),
    },
    binding: { ref, root, link, badgeHost: root.querySelector('.cover') ?? root, legacyRecordId: rawCode || route.mainId },
  };
}

function parseDetail(context: SiteContext, document: Document): SitePage {
  if (!/^\/v\/[^/]+\/?$/.test(new URL(context.url).pathname)) return unsupportedPage('unsupported-route');
  const titleNode = document.querySelector('h2.title.is-4') ?? document.querySelector('.panel-block.first-block .title.is-4');
  const panel = document.querySelector('.movie-panel-info') ?? document.querySelector('.panel-block.first-block');
  if (!titleNode || !panel) return unsupportedPage('missing-content');
  const rawCode = sourceText(titleNode.querySelector('strong'));
  const title = sourceText(titleNode.querySelector('.current-title'));
  const cover = safeUrl(document.querySelector('.column-video-cover img.video-cover')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const code = explicitCode(rawCode);
  const movie: MovieSnapshot = {
    ...readDetailMetadata({ context, root: panel, rowSelector: '.panel-block', labelSelector: 'strong', valueSelector: '.value', routes: ENTITY_ROUTES, resolveEntityRef: resolveJavdbEntityRef, labels: {
      releaseDate: /^(?:日期|發行日期|发行日期|Released Date|Release Date|Date)\s*[:：]?$/i,
      durationMinutes: /^(?:時長|时长|Duration)\s*[:：]?$/i,
      actors: /^(?:演員|演员|Actor\(s\)|Actors?)\s*[:：]?$/i,
      directors: /^(?:導演|导演|Director)\s*[:：]?$/i,
      makers: /^(?:片商|Maker)\s*[:：]?$/i, publishers: /^(?:發行|发行|Publisher)\s*[:：]?$/i,
      series: /^(?:系列|Series)\s*[:：]?$/i, genres: /^(?:類別|类别|Tags|Genres?)\s*[:：]?$/i,
    } }),
    ref, url: context.url,
    ...(code ? { code } : {}),
    ...(title ? { title: { value: title, coverage: 'complete' } as const } : {}),
    ...(cover ? { coverUrl: { value: cover.href, coverage: 'complete' } as const } : {}),
  };
  return {
    snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' },
    bindings: { movies: [{ ref, root: panel, badgeHost: titleNode }] },
  };
}

function listPage(context: SiteContext, document: Document, parsed: ParsedMovieCard[]): SitePage {
    if (!parsed.length) return unsupportedPage('missing-content');
    const actor = context.route.kind === 'actor';
    if (actor && (!/^\/actors\/[^/]+\/?$/.test(new URL(context.url).pathname) || !document.querySelector('.actor-section-name'))) return unsupportedPage('missing-content');
    const next = document.querySelector<HTMLAnchorElement>('a.pagination-next');
    const nextUrl = safeUrl(next?.getAttribute('href'), context.origin);
    return {
      snapshot: {
        kind: actor ? 'actor' : 'list', context, coverage: 'partial',
        ...(actor ? { subject: { siteId: context.siteId, kind: 'actor' as const, externalId: context.route.mainId } } : {}),
        movies: parsed.map(item => item.movie),
      },
      bindings: {
        movies: parsed.map(item => item.binding),
        ...(next && nextUrl?.origin === context.origin ? { nextPage: next } : {}),
      },
    };
}

export const javdbAdapter: SiteAdapter = {
  siteId: 'javdb',
  // JavDB 是三类数据齐全的老站点：影片、新作品订阅、番号增强信息。上层按这份声明决定要不要走这些流程。
  dataKinds: SITE_DATA_KINDS.javdb,
  classifyRoute: classifyJavdbRoute,
  resolveEntityRef: resolveJavdbEntityRef,
  observe(context, document, initial, onPage) {
    const currentContext = () => ({ ...context, locale: pageLocale(document) });
    const attributes = ['href', 'src', 'title', 'class', 'id', 'lang'];
    if (context.route.kind === 'detail') {
      return observeSinglePage(document, initial, () => parseDetail(currentContext(), document), onPage, attributes);
    }
    return observeMovieCards({
      document, initial, selector: CARD_SELECTOR, attributes,
      readCard: root => parseCard(root, currentContext()),
      readPage: cards => listPage(currentContext(), document, cards), onPage,
    });
  },
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    const parsed = [...document.querySelectorAll(CARD_SELECTOR)]
      .map(root => parseCard(root, context)).filter((item): item is NonNullable<typeof item> => item !== null);
    return listPage(context, document, parsed);
  },
};
