/**
 * @file contentSiteRouting.ts
 * @description 应用层装配站点注册与独立媒体服务器入口
 * @module apps/content
 */
import type { SitePage } from '../../features/siteSupport';
import { createContentSiteRegistry, type ContentRuntimeSettings } from '../shared/siteRegistry';
export { createContentSiteRegistry, type ContentRuntimeSettings } from '../shared/siteRegistry';
import { getEffectiveEmbyMatchUrls, matchesEmbyUrlPattern } from '../../features/embyEnhancement';
import { isEmbyRecognitionEnabled } from '../../utils/config';

export interface SiteContentTarget { kind: 'site'; page: SitePage }
export type ContentRuntimeTarget =
  | { kind: 'javdb' | 'emby' }
  | SiteContentTarget
  | { kind: 'unsupported'; reason: string };

export function selectContentRuntime(
  settings: ContentRuntimeSettings,
  input: { url: string; document: Document; pageInstanceId: string },
): ContentRuntimeTarget {
  const registry = createContentSiteRegistry(settings);
  const match = registry.resolve(input.url);
  if ('snapshot' in match && match.snapshot.kind === 'unsupported'
    && match.snapshot.reason !== 'unregistered-origin') {
    return { kind: 'unsupported', reason: match.snapshot.reason };
  }
  const isEmby = isEmbyRecognitionEnabled(settings.emby)
    && getEffectiveEmbyMatchUrls(settings.emby).some(pattern => matchesEmbyUrlPattern(input.url, pattern));
  if ('snapshot' in match) return isEmby ? { kind: 'emby' } : { kind: 'unsupported', reason: 'unregistered-origin' };
  if (isEmby) return { kind: 'unsupported', reason: 'ambiguous-origin' };
  // 旧站登录页仍需跨线路提示；JavDB业务的既有细分门控继续由原入口负责。
  if (match.adapter.siteId === 'javdb') return { kind: 'javdb' };
  const page = registry.parse(input);
  return page.snapshot.kind === 'unsupported'
    ? { kind: 'unsupported', reason: page.snapshot.reason }
    : { kind: 'site', page };
}
