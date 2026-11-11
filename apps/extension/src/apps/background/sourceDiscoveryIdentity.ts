/** 发现复用来源作品组解析（含固定目标与附件）；平台只接收纯解析与规范摘要回调。 */
import { readSourceWorkGroup } from '../../features/workMetadata/sourceWorkGroup';
import { canonicalSourceStateSnapshot, sourceStateToken } from '../../features/workMetadata/automaticMovieState';
import { createSourceIdentityProfile } from '../shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import type { DiscoveryAutomaticResolver } from '../../platform/storage/sourceDiscoveryGroupStore';
export async function createDiscoveryAutomaticResolver(): Promise<DiscoveryAutomaticResolver> {
  const profile = createSourceIdentityProfile(createContentSiteRegistry(await getSettings()));
  return { resolve: (ref, reader) => readSourceWorkGroup(ref, reader, profile), canonical: canonicalSourceStateSnapshot, token: sourceStateToken };
}
