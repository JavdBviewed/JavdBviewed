/** MissAV实际详情的明确字段；来源命名空间不按标题/番号猜测身份。 */
import { validCalendarDate } from '../../../shared/utils/sourceMetadata';
import type { SourceEntity } from '../../../shared/protocols/sourceMovie';
import type { SiteContext, SitePage, MovieSnapshot } from '../domain/types';
import { unsupportedPage } from '../domain/types';
import { explicitCode, safeHttpUrl, sourceText } from './pageValues';
import { extractMissavMovieSlug, missavLocales } from './missavPaths';
const kinds = { actresses: 'actor', actors: 'actor', genres: 'genre', directors: 'director' } as const;
export function resolveMissavEntityRef(url: URL): SourceEntity['ref'] | null {
  if (url.username || url.password || url.search || url.hash) return null;
  // 真页（2026-10-30 存档）实体 href 多为无 locale 形态（/dmNN/actresses/名 或 /actresses/名），locale 段为可选而非必选。
  const match = new RegExp(`^/(?:dm[0-9]+/)?(?:(?:${missavLocales})/)?(actresses|actors|genres|directors)/([^/]+)/?$`).exec(url.pathname);
  if (!match || !/^(?:[a-zA-Z0-9._~-]|%[0-9A-Fa-f]{2})+$/.test(match[2]) || match[2].length > 480) return null;
  return { siteId: 'missav', kind: kinds[match[1] as keyof typeof kinds], externalId: `${match[1]}/${match[2]}` };
}
export function parseMissavDetail(context: SiteContext, document: Document): SitePage {
  const titleNode = document.querySelector('h1.text-nord6');
  const canonical = safeHttpUrl(document.querySelector('link[rel="canonical"]')?.getAttribute('href'), context.origin);
  // canonical 身份比对（2026-11-17 locale 无关化）：真页主形态 finalUrl 带尾斜杠而 canonical 不带，locale/dmNN 亦可能不同，
  // 严格字符串相等对主形态恒假；改为同源、无 query/hash、canonical 番号 slug 与页面路由 mainId 一致——番号不同/异域/canonical 缺失仍不通过。
  const canonicalSlug = canonical && canonical.origin === context.origin && !canonical.search && !canonical.hash
    ? extractMissavMovieSlug(canonical.pathname) : null;
  if (!titleNode || canonicalSlug !== context.route.mainId || !document.querySelector('video[data-poster]')
    || document.querySelector('meta[property="og:type"]')?.getAttribute('content') !== 'video.other') return unsupportedPage('missing-content');
  const root = titleNode.closest('.order-first');
  if (!root) return unsupportedPage('missing-content');
  const rows = [...root.querySelectorAll('div.text-secondary')].filter(n => n.firstElementChild?.tagName === 'SPAN');
  const find = (pattern: RegExp) => {
    const matches = rows.filter(row => pattern.test(sourceText(row.firstElementChild)));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const field = (pattern: RegExp) => sourceText(find(pattern)?.children[1]);
  const title = field(/^(?:标题|標題|Title)\s*[:：]?$/i) || sourceText(titleNode);
  if (!title || title.length > 4096) return unsupportedPage('missing-content');
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const movie: MovieSnapshot = { ref, url: context.url, title: { value: title, coverage: 'complete' } };
  const code = explicitCode(field(/^(?:番号|番號|Code|ID)\s*[:：]?$/i)); if (code) movie.code = code;
  const date = field(/^(?:发行日期|發行日期|Release Date)\s*[:：]?$/i);
  if (validCalendarDate(date)) movie.releaseDate = { value: date, coverage: 'complete' };
  const cover = safeHttpUrl(document.querySelector('meta[property="og:image"]')?.getAttribute('content'), context.origin);
  if (cover && !cover.search && !cover.hash) movie.coverUrl = { value: cover.href, coverage: 'complete' };
  const entities = (elements: (Element | undefined)[], kind: SourceEntity['ref']['kind']) => {
    const values = new Map<string, SourceEntity>();
    for (const node of elements.flatMap(row => [...(row?.querySelectorAll('a[href]') ?? [])])) {
      const url = safeHttpUrl(node.getAttribute('href'), context.origin);
      const target = url?.origin === context.origin ? resolveMissavEntityRef(url) : null;
      const name = sourceText(node);
      if (!url || target?.kind !== kind || !name || name.length > 1024) continue;
      const old = values.get(target.externalId);
      if (old && old.name !== name) return undefined;
      values.set(target.externalId, { ref: target, name, url: url.href });
    }
    return values.size > 0 && values.size <= 256 ? [...values.values()].sort((a,b) => a.ref.externalId < b.ref.externalId ? -1 : a.ref.externalId > b.ref.externalId ? 1 : 0) : undefined;
  };
  const actors = entities([find(/^(?:女优|女優|Actresses?)\s*[:：]?$/i), find(/^(?:男优|男優|Actors?)\s*[:：]?$/i)], 'actor');
  const directors = entities([find(/^(?:导演|導演|Director)\s*[:：]?$/i)], 'director');
  const genres = entities([find(/^(?:类型|類型|Genres?)\s*[:：]?$/i)], 'genre');
  if (actors) movie.actors = { value: actors, coverage: 'partial' };
  if (directors) movie.directors = { value: directors, coverage: 'partial' };
  if (genres) movie.genres = { value: genres, coverage: 'partial' };
  return { snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' }, bindings: { movies: [{ ref, root, badgeHost: titleNode }] } };
}
