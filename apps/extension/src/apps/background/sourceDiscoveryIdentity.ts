/** 发现复用来源身份解析；平台只接收纯解析与规范摘要回调。 */
import { readProvenSourceMembers } from '../../features/workMetadata/provenSourceMembers';
import { canonicalSourceStateSnapshot, sourceStateToken } from '../../features/workMetadata/automaticMovieState';
import { createSourceIdentityProfile } from '../shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import type { DiscoveryAutomaticResolver } from '../../platform/storage/sourceDiscoveryGroupStore';
export async function createDiscoveryAutomaticResolver(): Promise<DiscoveryAutomaticResolver> {
  const profile = createSourceIdentityProfile(createContentSiteRegistry(await getSettings()));
  return { resolve: (head, reader) => readProvenSourceMembers(head, reader, profile), canonical: canonicalSourceStateSnapshot, token: sourceStateToken };
}
