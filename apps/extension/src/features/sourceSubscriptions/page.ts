/** 检查响应再次核对演员、分页及每部影片的准确来源身份。 */
import { createSiteRegistry } from '../siteSupport';
import { SourceSubscriptionError, actorKey, sourceSubscriptionObject, validateActorRef, type ActorRef } from '../../shared/protocols/sourceSubscription';
import { parseSourceMovieCapture, sourcePublicUrl, SOURCE_FIELD_NAMES, type SourceMovieInput } from '../../shared/protocols/sourceMovie';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
export type SourceRegistry = ReturnType<typeof createSiteRegistry>;
export interface SourceActorPage { url: string; ref: ActorRef; movies: SourceMovieInput[]; nextUrl?: string }

export function validateActorUrl(url: string, ref: ActorRef, registry: SourceRegistry): void {
  if (!sourcePublicUrl(url)) throw new SourceSubscriptionError('演员页面地址无效');
  const match = registry.resolve(url);
  if ('snapshot' in match || match.adapter.siteId !== ref.siteId) throw new SourceSubscriptionError('当前站点不支持此订阅检查');
  const route = match.adapter.classifyRoute(match.url);
  if (route?.kind !== 'actor' || route.mainId !== ref.externalId) throw new SourceSubscriptionError('演员页面身份不匹配');
}
function movieSignature(movie: SourceMovieInput): string {
  return JSON.stringify([movie.sourceUrl, movie.localeHint, SOURCE_FIELD_NAMES.map(name => {
    const field = movie.fields[name];
    return [name, field?.coverage, Array.isArray(field?.value) ? field.value.map(entity => [entity.ref.siteId, entity.ref.kind, entity.ref.externalId, entity.name, entity.url]) : field?.value];
  })]);
}
export function validateActorPage(value: unknown, ref: ActorRef, expectedUrl: string, registry: SourceRegistry): SourceActorPage {
  const page = sourceSubscriptionObject(value, ['url', 'ref', 'movies'], ['nextUrl']);
  validateActorRef(page.ref); validateActorUrl(expectedUrl, ref, registry);
  if (page.url !== expectedUrl || actorKey(page.ref) !== actorKey(ref) || !Array.isArray(page.movies) || !page.movies.length || page.movies.length > 200 || new TextEncoder().encode(JSON.stringify(page)).length > 512 * 1024) {
    throw new SourceSubscriptionError('未取得有效演员作品页，已保留检查进度');
  }
  const origin = new URL(expectedUrl).origin;
  if (page.nextUrl !== undefined) {
    validateActorUrl(String(page.nextUrl), ref, registry);
    if (new URL(String(page.nextUrl)).origin !== origin) throw new SourceSubscriptionError('分页不能跨来源');
  }
  const movies: SourceMovieInput[] = [];
  const keys = new Map<string, string>();
  for (const raw of page.movies) {
    const movie = parseSourceMovieCapture({ type: 'SOURCE_MOVIE:CAPTURE', movies: [raw] }).movies[0];
    if (Object.values(movie.fields).some(field => field.coverage === 'complete')) throw new SourceSubscriptionError('演员列表不能声明完整详情字段');
    const match = registry.resolve(movie.sourceUrl);
    if ('snapshot' in match || match.url.origin !== origin || match.adapter.siteId !== ref.siteId || movie.ref.siteId !== ref.siteId) throw new SourceSubscriptionError('作品来源不匹配');
    const route = match.adapter.classifyRoute(match.url);
    if (route?.kind !== 'detail' || route.mainId !== movie.ref.externalId) throw new SourceSubscriptionError('作品地址与身份不匹配');
    const key = siteMovieKey(movie.ref);
    const signature = movieSignature(movie);
    if (keys.has(key) && keys.get(key) !== signature) throw new SourceSubscriptionError('同页作品身份存在矛盾，检查进度保留');
    if (!keys.has(key)) { keys.set(key, signature); movies.push(movie); }
  }
  return { url: expectedUrl, ref, movies, ...(page.nextUrl ? { nextUrl: String(page.nextUrl) } : {}) };
}
