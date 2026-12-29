import { readJavbusIdentityFacts, javbusIdentityClass } from './javbusIdentity';
/**
 * @file javbus.ts
 * @description JavBus 只读列表、详情和收藏页适配
 * @module features/siteSupport
 */
import { javbusCollectionIdentity } from './javbusCollection';
import { readNativeJavbusMagnets } from './javbusMagnets';
import { refreshJavbusListLayout } from './javbusLayout';
import { readDetailMetadata, resolveEntityRoute, type EntityRoutes } from './detailMetadata';
import { explicitCode, safeHttpUrl, sourceText, pageLocale } from './pageValues';
import { observeMovieCards, observeSinglePage, type ParsedMovieCard } from '../application/pageObservation';
import { unsupportedPage, type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
import { SITE_DATA_KINDS } from '../domain/dataKinds';

const ENTITY_ROUTES: EntityRoutes = { actor: 'star', director: 'director', maker: 'studio', publisher: 'label', series: 'series', genre: 'genre' };
const OBSERVED_ATTRIBUTES = ['href', 'src', 'title', 'class', 'id', 'lang'];
const LANGUAGE_PREFIXES = new Set(['en', 'ja', 'ko']);
const RESERVED_ROUTES = new Set(['forum', 'verify', 'login', 'logout', 'member', 'ajax', 'search', 'star', 'series', 'label', 'genre', 'actresses', 'uncensored', 'page']);

/** 路由只提供候选页型；认证与非内容页面按普通未匹配处理。 */
export function classifyJavbusRoute(url: URL): SiteRoute | null {
  const segments = url.pathname.split('/').filter(Boolean);
  if (LANGUAGE_PREFIXES.has(segments[0])) segments.shift();
  const [first, second, third] = segments;
  if (!first || (first === 'uncensored' && segments.length === 1)
    || (first === 'page' && segments.length === 2 && /^\d+$/.test(second))) {
    return { kind: 'list', mainId: url.pathname };
  }
  if (first === 'member' && segments.length <= 2) {
    // 已实勘入口把参数放在路径中；兼容查询串入口但不猜其他个人页。
    const params = second?.startsWith('&') ? new URLSearchParams(second.slice(1)) : url.searchParams;
    return params.get('mdl') === 'favor' && params.get('mod') === 'ce'
      ? { kind: 'collection', mainId: 'member-favorites' } : null;
  }
  if (['star', 'series', 'label', 'genre', 'search'].includes(first)
    && second && segments.length <= 3 && (!third || /^\d+$/.test(third))) {
    return { kind: first === 'star' ? 'actor' : 'list', mainId: second };
  }
  if (segments.length === 1 && /^[a-z0-9][a-z0-9._-]*$/i.test(first)
    && !RESERVED_ROUTES.has(first.toLowerCase()) && !/\.(?:php|html|txt|js)$/i.test(first)) {
    return { kind: 'detail', mainId: first };
  }
  return null;
}

function matchingCode(raw: string | undefined, externalId: string): MovieSnapshot['code'] | null {
  const field = explicitCode(raw);
  // URL 只作冲突校验，不能在显式字段缺失时成为影片号来源。
  const pathCode = explicitCode(externalId);
  // null是明确矛盾，不能只丢番号后仍把旧DOM资料挂到另一影片。undefined仍表示缺少明确字段。
  if (field && pathCode && field.normalized !== pathCode.normalized) return null;
  return field;
}

function parseCard(root: Element, context: SiteContext): { movie: MovieSnapshot; binding: MovieBinding } | null {
  const link = root.querySelector<HTMLAnchorElement>('a.movie-box[href]');
  const url = safeHttpUrl(link?.getAttribute('href'), context.origin);
  if (!link || !url || url.origin !== context.origin) return null;
  const route = classifyJavbusRoute(url);
  if (route?.kind !== 'detail') return null;
  const code = matchingCode(sourceText(root.querySelector('.photo-info date')), route.mainId);
  if (code === null) return null;
  const image = root.querySelector('.photo-frame img');
  const title = image?.getAttribute('title')?.trim();
  const cover = safeHttpUrl(image?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: route.mainId };
  return {
    movie: {
      ref, url: url.origin + url.pathname,
      ...(code ? { code } : {}),
      ...(title ? { title: { value: title, coverage: 'partial' } as const } : {}),
      ...(cover ? { coverUrl: { value: cover.href, coverage: 'partial' } as const } : {}),
    },
    // previewHost=站点封面容器（probe 实勘 .item>.movie-box>.photo-frame>img）；缺容器不回落，避免整卡被当预览宿主。
    binding: { ref, root, link, badgeHost: root.querySelector('.photo-info') ?? root, previewHost: root.querySelector('.photo-frame') ?? undefined },
  };
}

function parseDetail(context: SiteContext, document: Document): SitePage {
  const root = document.querySelector('.movie');
  const info = root?.querySelector('.info');
  const heading = document.querySelector('.container > h3');
  if (!root || !info || !heading) return unsupportedPage('missing-content');
  const codeField = [...info.querySelectorAll('p')].find(item =>
    /^(?:識別碼|识别码|ID)\s*[:：]?$/i.test(item.querySelector('.header')?.textContent?.trim() || ''));
  const valueNode = codeField?.cloneNode(true) as Element | undefined;
  valueNode?.querySelector('.header')?.remove();
  const code = matchingCode(sourceText(valueNode), context.route.mainId);
  if (code === null) return unsupportedPage('missing-content');
  const headingText = sourceText(heading).replace(/\s+/g, ' ');
  const title = code && headingText.startsWith(code.raw + ' ')
    ? headingText.slice(code.raw.length).trim() : headingText;
  const cover = safeHttpUrl(root.querySelector('a.bigImage img')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const movie: MovieSnapshot = {
    ...readDetailMetadata({ context, root: info, rowSelector: 'p', labelSelector: '.header', routes: ENTITY_ROUTES, actorContainers: [...document.querySelectorAll('.star-box')], labels: {
      releaseDate: /^(?:發行日期|发行日期|Release Date)\s*[:：]?$/i, durationMinutes: /^(?:長度|长度|Length)\s*[:：]?$/i,
      actors: /^(?:演員|演员|Cast|Stars)\s*[:：]?$/i, directors: /^(?:導演|导演|Director)\s*[:：]?$/i,
      makers: /^(?:製作商|制作商|Studio)\s*[:：]?$/i, publishers: /^(?:發行商|发行商|Label)\s*[:：]?$/i,
      series: /^(?:系列|Series)\s*[:：]?$/i, genres: /^(?:類別|类别|Genre)\s*[:：]?$/i,
    } }),
    ref, url: context.url,
    identityFacts: readJavbusIdentityFacts(document, cover?.href),
    ...(code ? { code } : {}),
    ...(title ? { title: { value: title, coverage: 'complete' } as const } : {}),
    ...(cover ? { coverUrl: { value: cover.href, coverage: 'complete' } as const } : {}),
  };
  return { snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' }, bindings: { movies: [{ ref, root, badgeHost: heading }], ...readNativeJavbusMagnets(document, code?.normalized ?? ref.externalId) } };
}

function listPage(context: SiteContext, document: Document, parsed: ParsedMovieCard[]): SitePage {
  if (!parsed.length) return unsupportedPage('missing-content');
  if (context.route.kind === 'actor' && !document.querySelector('.avatar-box, .star-box, .container h3')) return unsupportedPage('missing-content');
  if (context.route.kind === 'detail') return unsupportedPage('unsupported-route');
  const root = document.querySelector('#waterfall');
  const filterExempt = /^\/(?:en\/|ja\/|ko\/)?search(?:\/|$)/.test(new URL(context.url).pathname);
  const actorHost = document.querySelector('.avatar-box .photo-info, .star-box .photo-info, .container h3');
  const actorName = sourceText(actorHost).trim();
  const next = document.querySelector<HTMLAnchorElement>('a#next');
  const nextUrl = safeHttpUrl(next?.getAttribute('href'), context.origin);
  return {
    snapshot: {
      kind: context.route.kind, context, coverage: 'partial',
      ...(context.route.kind === 'actor' ? { subject: { siteId: context.siteId, kind: 'actor' as const, externalId: context.route.mainId } } : {}),
      movies: parsed.map(item => item.movie),
    },
    bindings: {
      movies: parsed.map(item => item.binding),
      ...(context.route.kind === 'actor' && actorHost && actorName ? { actor: { name: actorName.slice(0, 512), host: actorHost } } : {}),
      ...(root ? { list: { root, filterExempt } } : {}),
      ...(next && nextUrl?.origin === context.origin ? { nextPage: next } : {}),
    },
  };
}

export const javbusAdapter: SiteAdapter = {
  siteId: 'javbus',
  // JavBus 有影片、有来源演员的新作检查，但没有 JavDB 那套番号增强信息。
  dataKinds: SITE_DATA_KINDS.javbus,
  // JavBus 作品页与 JavDB 老链路同语义：进入详情即视为已浏览，由详情页状态控件自动录入。
  autoRecordViewedOnDetail: true,
  // JavBus 站点仅有白天形态、无暗色模式：注入面板固定跟随白天，避免浏览器暗色时在白底页上浮出暗色面板。
  panelLightTheme: true,
  // 内容过滤引擎的 DOM 形态声明：列表卡标题在封面 img[title]（photo-frame 内），
  // 番号在 .photo-info date；详情容器 .movie .info（防详情页误套列表过滤）。
  // 关键词字段：title / video-code 有数据源；发行日期由 .photo-info 第二枚 date 提供（过滤引擎按日期格式逐枚识别）；
  // 演员/类别在 JavBus 列表卡上无数据源，规则自然不命中（不造假）。
  contentFilterProfile: {
    titleSelectors: ['img[title]'],
    codeSelectors: ['.photo-info date'],
    detailPageSelectors: ['.movie .info'],
  },
  identityClass: javbusIdentityClass,
  collectionIdentity: javbusCollectionIdentity,
  refreshListLayout: refreshJavbusListLayout,
  classifyRoute: classifyJavbusRoute,
  resolveEntityRef: url => resolveEntityRoute(url, 'javbus', ENTITY_ROUTES),
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    const parsed = [...document.querySelectorAll('#waterfall .item')]
      .map(root => parseCard(root, context)).filter((item): item is NonNullable<typeof item> => item !== null);
    return listPage(context, document, parsed);
  },
  observe(context, document, initial, onPage) {
    const currentContext = () => ({ ...context, locale: pageLocale(document) });
    if (context.route.kind === 'detail') {
      return observeSinglePage(document, initial, () => parseDetail(currentContext(), document), onPage, OBSERVED_ATTRIBUTES);
    }
    return observeMovieCards({
      document, initial, selector: '#waterfall .item', attributes: OBSERVED_ATTRIBUTES,
      readCard: root => parseCard(root, currentContext()),
      readPage: cards => listPage(currentContext(), document, cards), onPage,
    });
  },
};
