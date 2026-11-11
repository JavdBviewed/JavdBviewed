/** 准确页面身份可以连接同一原站记录，不能将番号或其他站点URL当作证明。 */
import type { createSiteRegistry } from '../siteSupport';
import type { SiteMovieRecord, SiteMovieRef } from '../../shared/protocols/siteMovie';
export function exactLegacySourceRef(value: unknown, registry: ReturnType<typeof createSiteRegistry>): SiteMovieRef | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || !/^\/v\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return undefined;
    const target = registry.resolve(url.href);
    if ('snapshot' in target || target.adapter.siteId !== 'javdb') return undefined;
    const route = target.adapter.classifyRoute(url);
    return route?.kind === 'detail' ? { siteId: 'javdb', kind: 'movie', externalId: route.mainId } : undefined;
  } catch { return undefined; }
}

/** 已经解除或手动指向的关系不被派生规则重新接管。 */
export function canResolveExactSource(record: SiteMovieRecord): boolean {
  return record.ref.siteId === 'javdb' && record.bindingRevision === 0 && !record.legacyRecordId && !record.sourceTarget;
}
