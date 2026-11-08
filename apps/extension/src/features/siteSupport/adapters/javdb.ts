/**
 * @file javdb.ts
 * @description JavDB 参考页面解析及旧记录键兼容
 * @module features/siteSupport
 */
import { extractVideoCodesFromText, normalizeVideoCodeCandidate } from '../../../shared/utils/videoCodeExtractor';
import { unsupportedPage, type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';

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

function explicitCode(raw: string | undefined): MovieSnapshot['code'] {
  const text = raw?.trim();
  if (!text) return undefined;
  const candidates = extractVideoCodesFromText(text, { allowStandaloneFc2Number: false });
  if (candidates.length !== 1 || candidates[0].raw.replace(/\s/g, '') !== text.replace(/\s/g, '')) return undefined;
  const normalized = normalizeVideoCodeCandidate(text, { allowStandaloneFc2Number: false });
  return normalized ? { raw: text, normalized } : undefined;
}

function safeUrl(raw: string | null | undefined, origin: string): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, origin);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function parseCard(root: Element, context: SiteContext): { movie: MovieSnapshot; binding: MovieBinding } | null {
  const link = root.querySelector<HTMLAnchorElement>('a[href*="/v/"]');
  const url = safeUrl(link?.getAttribute('href'), context.origin);
  if (!link || !url || url.origin !== context.origin || !/^\/v\/[^/]+\/?$/.test(url.pathname)) return null;
  const route = classifyJavdbRoute(url);
  if (route?.kind !== 'detail') return null;
  const rawCode = root.querySelector(CODE_SELECTOR)?.textContent?.trim();
  const titleNode = root.querySelector('div.video-title')?.cloneNode(true) as Element | undefined;
  titleNode?.querySelector('strong')?.remove();
  const title = titleNode?.textContent?.trim();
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
  const rawCode = titleNode.querySelector('strong')?.textContent?.trim();
  const title = titleNode.querySelector('.current-title')?.textContent?.trim();
  const cover = safeUrl(document.querySelector('.column-video-cover img.video-cover')?.getAttribute('src'), context.origin);
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const code = explicitCode(rawCode);
  const movie: MovieSnapshot = {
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

export const javdbAdapter: SiteAdapter = {
  siteId: 'javdb',
  classifyRoute: classifyJavdbRoute,
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    const parsed = [...document.querySelectorAll(CARD_SELECTOR)]
      .map(root => parseCard(root, context)).filter((item): item is NonNullable<typeof item> => item !== null);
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
  },
};
