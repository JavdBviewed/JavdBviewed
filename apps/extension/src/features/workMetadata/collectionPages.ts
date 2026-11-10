/** 原页给定下一链接的分批只读预览，确认导入继续复用本地收藏命令。 */
import type { createSiteRegistry, MovieSnapshot, SitePage } from '../siteSupport';
import { parseSiteMovieRequest, siteMovieKey } from '../../shared/protocols/siteMovie';
type Resolve = ReturnType<typeof createSiteRegistry>['resolve'];
export const COLLECTION_SESSION_PAGE_LIMIT = 1000;
export interface CollectionPreview {
  siteId: string;
  origin: string;
  identity: string;
  visited: string[];
  movies: MovieSnapshot[];
  batchPages: number;
  nextUrl?: string;
  notice?: string;
}
function validateUrl(raw: string, resolve: Resolve, expected?: Pick<CollectionPreview, 'origin' | 'siteId' | 'identity'>) {
  const result = resolve(raw);
  if ('snapshot' in result || result.url.href !== raw || result.adapter.classifyRoute(result.url)?.kind !== 'collection') throw Error('收藏分页地址无效');
  const identity = result.adapter.collectionIdentity?.(result.url);
  if (!identity || expected && (result.url.origin !== expected.origin || result.adapter.siteId !== expected.siteId || identity !== expected.identity)) throw Error('收藏分页范围已变化');
  return { siteId: result.adapter.siteId, origin: result.url.origin, identity };
}
function appendPage(state: CollectionPreview, page: SitePage, url: string, resolve: Resolve): CollectionPreview {
  validateUrl(url, resolve, state);
  const parsed = new URL(url);
  if (page.snapshot.kind !== 'collection' || page.snapshot.context.siteId !== state.siteId
    || page.snapshot.context.url !== parsed.origin + parsed.pathname || !page.snapshot.movies.length
    || page.snapshot.movies.length > 200 || state.visited.includes(url)) throw Error('收藏页内容无效');
  const visited = [...state.visited, url];
  if (visited.length > COLLECTION_SESSION_PAGE_LIMIT) throw Error('已达到本次连续读取上限，请打开后续原站页重新开始');
  const rawNext = page.bindings.nextPage?.getAttribute('href');
  const nextUrl = rawNext ? new URL(rawNext, url).href : undefined;
  if (nextUrl) {
    validateUrl(nextUrl, resolve, state);
    if (visited.includes(nextUrl)) throw Error('收藏分页循环');
  }
  const movies = new Map(state.movies.map(movie => [siteMovieKey({ ...movie.ref, kind: 'movie' }), movie]));
  for (const movie of page.snapshot.movies) {
    parseSiteMovieRequest({ type: 'SITE_MOVIE:GET', ref: movie.ref });
    const match = resolve(movie.url);
    if (movie.ref.siteId !== state.siteId || 'snapshot' in match || match.url.origin !== state.origin
      || match.adapter.classifyRoute(match.url)?.kind !== 'detail'
      || match.adapter.classifyRoute(match.url)?.mainId !== movie.ref.externalId) throw Error('收藏影片来源不匹配');
    // 收藏操作只依赖准确引用；同引用的展示资料沿本批第一次出现，绝不按code合并。
    const key = siteMovieKey({ ...movie.ref, kind: 'movie' });
    if (!movies.has(key)) movies.set(key, structuredClone(movie));
  }
  return { ...state, visited, movies: [...movies.values()], batchPages: state.batchPages + 1, nextUrl, notice: undefined };
}
export function startCollectionPreview(page: SitePage, url: string, resolve: Resolve): CollectionPreview {
  const scope = validateUrl(url, resolve);
  return appendPage({ ...scope, visited: [], movies: [], batchPages: 0 }, page, url, resolve);
}
export async function readCollectionBatch(initial: CollectionPreview, ports: {
  resolve: Resolve;
  readPage(url: string): Promise<SitePage>;
  waitForPage?(): Promise<void>;
  isActive(): boolean;
  onProgress?(value: CollectionPreview): void;
}): Promise<CollectionPreview> {
  let state = structuredClone(initial); delete state.notice;
  while (state.nextUrl && state.batchPages < 10 && ports.isActive()) {
    if (state.visited.length >= COLLECTION_SESSION_PAGE_LIMIT) {
      state.notice = '已达到本次连续读取上限，请打开后续原站页重新开始。';
      break;
    }
    try {
      validateUrl(state.nextUrl, ports.resolve, state);
      await ports.waitForPage?.();
      if (!ports.isActive()) break;
      validateUrl(state.nextUrl, ports.resolve, state);
      const page = await ports.readPage(state.nextUrl);
      if (!ports.isActive()) break;
      state = appendPage(state, page, state.nextUrl, ports.resolve);
      ports.onProgress?.(structuredClone(state));
    } catch {
      state.notice = ports.isActive() ? '后续页读取失败；已读取的影片保留，可先确认导入后重试。' : '已停止读取；已读取的影片保留。';
      break;
    }
  }
  if (!ports.isActive()) state.notice = '已停止读取；已读取的影片保留。';
  return state;
}
