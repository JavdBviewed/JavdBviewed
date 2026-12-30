/**
 * @file javlibrary.ts
 * @description JAVLibrary 列表、详情与演员页适配。
 *              列表卡在 .videothumblist 内（.video）：封面 img、番号 .id、标题 .title；
 *              详情信息在 #video_info 表（td.header 为标签）。封面缩略 ps.jpg、源图 pl.jpg。
 *              ⚠️ 真站带 Cloudflare 盾：选择器取自维护中的油猴脚本（封面大图 / larger thumbnails），
 *              路由按老司机脚本与站内 .php/.html 形态推断；待真站转正后复核 query 详情入口。
 * @module features/siteSupport
 */
import { readDetailMetadata, resolveEntityRoute, type EntityRoutes } from './detailMetadata';
import { explicitCode, safeHttpUrl, sourceText, pageLocale } from './pageValues';
import { observeMovieCards, observeSinglePage, type ParsedMovieCard } from '../application/pageObservation';
import { unsupportedPage, type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';
import { SITE_DATA_KINDS } from '../domain/dataKinds';

const ENTITY_ROUTES: EntityRoutes = { actor: 'vlstar', director: 'director', maker: 'studio', publisher: 'label', series: 'series', genre: 'vlgenre' };
const OBSERVED_ATTRIBUTES = ['href', 'src', 'title', 'class', 'id', 'alt'];
const LANGUAGE_PREFIXES = new Set(['cn', 'tw', 'ja', 'ko', 'en']);

export function classifyJavlibraryRoute(url: URL): SiteRoute | null {
  const segments = url.pathname.split('/').filter(Boolean);
  if (LANGUAGE_PREFIXES.has(segments[0])) segments.shift();
  const [first] = segments;
  const v = url.searchParams.get('v');
  if (first === 'vlstar.php') return v ? { kind: 'actor', mainId: v } : null;
  if (first === 'vlgenre.php') return { kind: 'list', mainId: v || '' };
  if (first === 'vl_searchbyid.php') return { kind: 'list', mainId: url.searchParams.get('keyword') || url.pathname };
  if (v) return { kind: 'detail', mainId: v };
  if (first && /^vl[a-z0-9]+\.html$/i.test(first)) return { kind: 'detail', mainId: first.slice(2, -5) };
  if (!first) return { kind: 'list', mainId: url.pathname };
  return null;
}

function parseCard(root: Element, context: SiteContext): { movie: MovieSnapshot; binding: MovieBinding } | null {
  const link: HTMLAnchorElement | null = root.tagName === 'A' ? root as HTMLAnchorElement : root.querySelector<HTMLAnchorElement>('a[href]');
  const url = safeHttpUrl(link?.getAttribute('href'), context.origin);
  if (!link || !url || url.origin !== context.origin) return null;
  const route = classifyJavlibraryRoute(url);
  if (route?.kind !== 'detail') return null;
  const code = explicitCode(root.querySelector('.id')?.textContent);
  const image = root.querySelector<HTMLImageElement>('img');
  const title = root.querySelector('.title')?.textContent?.trim() || image?.getAttribute('title')?.trim() || undefined;
  const cover = safeHttpUrl(image?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: route.mainId };
  return {
    movie: {
      ref, url: url.origin + url.pathname,
      ...(code ? { code } : {}),
      ...(title ? { title: { value: title, coverage: 'partial' } as const } : {}),
      ...(cover ? { coverUrl: { value: cover.href, coverage: 'partial' } as const } : {}),
    },
    binding: { ref, root, link, badgeHost: root.querySelector('.title') ?? root, previewHost: image ?? undefined },
  };
}

function parseDetail(context: SiteContext, document: Document): SitePage {
  const info = document.querySelector('#video_info');
  if (!info) return unsupportedPage('missing-content');
  const codeRow = [...info.querySelectorAll('tr')].find(row =>
    /^(?:識別碼|识别码|ID)\s*[:：]?$/i.test(row.querySelector('.header')?.textContent?.trim() || ''));
  const code = explicitCode(sourceText(codeRow?.querySelector('td:not(.header)')));
  const heading = document.querySelector('.video_title');
  const headingText = heading ? sourceText(heading).replace(/\s+/g, ' ').trim() : '';
  const title = code && headingText.startsWith(code.raw + ' ') ? headingText.slice(code.raw.length).trim() : headingText || undefined;
  const cover = safeHttpUrl(document.querySelector('#video_jacket_info img, #coverimg img')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const movie: MovieSnapshot = {
    ...readDetailMetadata({ context, root: info, rowSelector: 'tr', labelSelector: '.header', routes: ENTITY_ROUTES, labels: {
      releaseDate: /^(?:發行日期|发行日期|Release Date)/i, durationMinutes: /^(?:長度|长度|Length)/i,
      actors: /^(?:演員|演员|Cast)/i, directors: /^(?:導演|导演|Director)/i,
      makers: /^(?:製作商|制作商|Studio)/i, publishers: /^(?:發行商|发行商|Label)/i,
      series: /^(?:系列|Series)/i, genres: /^(?:類別|类别|Genre)/i,
    } }),
    ref, url: context.url,
    ...(code ? { code } : {}),
    ...(title ? { title: { value: title, coverage: 'complete' } as const } : {}),
    ...(cover ? { coverUrl: { value: cover.href, coverage: 'complete' } as const } : {}),
  };
  return { snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' }, bindings: { movies: [{ ref, root: heading ?? info, badgeHost: heading ?? info }] } };
}

function listPage(context: SiteContext, document: Document, parsed: ParsedMovieCard[]): SitePage {
  if (!parsed.length) return unsupportedPage('missing-content');
  if (context.route.kind === 'detail') return unsupportedPage('unsupported-route');
  const root = document.querySelector('.videothumblist');
  const filterExempt = /vl_searchbyid\.php/.test(new URL(context.url).pathname);
  const next = document.querySelector<HTMLAnchorElement>('a.page.next');
  const nextUrl = safeHttpUrl(next?.getAttribute('href'), context.origin);
  return {
    snapshot: {
      kind: context.route.kind, context, coverage: 'partial',
      ...(context.route.kind === 'actor' ? { subject: { siteId: context.siteId, kind: 'actor' as const, externalId: context.route.mainId } } : {}),
      movies: parsed.map(item => item.movie),
    },
    bindings: {
      movies: parsed.map(item => item.binding),
      ...(root ? { list: { root, filterExempt } } : {}),
      ...(next && nextUrl?.origin === context.origin ? { nextPage: next } : {}),
    },
  };
}

export const javlibraryAdapter: SiteAdapter = {
  siteId: 'javlibrary',
  dataKinds: SITE_DATA_KINDS.javlibrary,
  autoRecordViewedOnDetail: true,
  contentFilterProfile: {
    titleSelectors: ['.title'],
    codeSelectors: ['.id'],
    detailPageSelectors: ['#video_info'],
  },
  classifyRoute: classifyJavlibraryRoute,
  resolveEntityRef: url => resolveEntityRoute(url, 'javlibrary', ENTITY_ROUTES),
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    const parsed = [...document.querySelectorAll('.videothumblist .video')]
      .map(root => parseCard(root, context)).filter((item): item is NonNullable<typeof item> => item !== null);
    return listPage(context, document, parsed);
  },
  observe(context, document, initial, onPage) {
    const currentContext = () => ({ ...context, locale: pageLocale(document) });
    if (context.route.kind === 'detail') {
      return observeSinglePage(document, initial, () => parseDetail(currentContext(), document), onPage, OBSERVED_ATTRIBUTES);
    }
    return observeMovieCards({
      document, initial, selector: '.videothumblist .video', attributes: OBSERVED_ATTRIBUTES,
      readCard: root => parseCard(root, currentContext()),
      readPage: cards => listPage(currentContext(), document, cards), onPage,
    });
  },
};