/** 只有受信任注册站点的准确详情来源可以解释身份事实。 */
import type { createSiteRegistry } from '../../features/siteSupport';
import type { SourceIdentityProfile } from '../../features/workMetadata/provenSourceMembers';
export function createSourceIdentityProfile(registry: ReturnType<typeof createSiteRegistry>): SourceIdentityProfile {
  return source => {
    const match = registry.resolve(source.sourceUrl);
    if ('snapshot' in match || match.adapter.siteId !== source.ref.siteId) return undefined;
    const route = match.adapter.classifyRoute(match.url);
    return route?.kind === 'detail' && route.mainId === source.ref.externalId && source.identity
      ? match.adapter.identityClass?.(source.identity, source.ref) : undefined;
  };
}
