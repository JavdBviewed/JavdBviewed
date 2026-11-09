/** @file javdbSourceContent.ts @description 在JavDB正常页复用来源采集，不接管旧状态功能 @module apps/content */
import type { ExtensionSettings } from '../../types';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getPageInstanceId } from '../../platform/browser/pageContext';
import { startSiteContent } from './siteContent';
export function startJavdbSourceContent(settings: ExtensionSettings): (() => void) | undefined {
  const page = createContentSiteRegistry(settings).parse({ url: location.href, document, pageInstanceId: getPageInstanceId() });
  if (page.snapshot.kind === 'unsupported' || page.snapshot.context.siteId !== 'javdb') return undefined;
  return startSiteContent(settings, { kind: 'site', page }, { stateControls: false });
}
