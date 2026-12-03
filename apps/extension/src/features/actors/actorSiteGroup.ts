/**
 * @file actorSiteGroup.ts
 * @description 演员库两大类别（JP-AV / AV-LIVE）在界面侧的入口：转出登记表与判断，补上显示名
 * @module features/actors
 *
 * 站点 → 类别的登记表只有 `shared/records/actorSiteGroup.ts` 一张（IndexedDB 查询层要用同一份），
 * 这里只负责转出去并给界面一句显示名，不再抄第二份站点名单。
 */
import type { ActorSiteGroup } from '../../shared/records/actorSiteGroup';

export type { ActorSiteGroup } from '../../shared/records/actorSiteGroup';
export {
  ACTOR_SITE_GROUP_REGISTRY,
  ACTOR_SITE_GROUPS,
  DEFAULT_ACTOR_SITE_GROUP,
  actorSiteGroupOf,
  isActorSiteGroupId,
  matchesActorSiteGroup,
  matchesActorSourceFilter,
} from '../../shared/records/actorSiteGroup';

/** 类别在界面上的写法：就用这两个词，不翻译、不改大小写。 */
export function actorSiteGroupLabel(group: ActorSiteGroup): string {
  return group === 'av-live' ? 'AV-LIVE' : 'JP-AV';
}
