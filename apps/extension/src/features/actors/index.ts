/**
 * @file index.ts
 * @description 演员管理（CRUD、搜索、同步）统一导出
 * @module features/actors
 */
// src/features/actors/index.ts
// 演员库功能模块统一导出

export { ActorManager, actorManager } from './actorManager';
export { ActorSyncService, actorSyncService } from './actorSync';
export { syncActorFavoriteOnPage } from './favoriteSync';
export type {
  ActorFavoriteSyncDeps,
  ActorFavoriteSyncOutcome,
  ActorFavoriteSyncSiteId,
  ActorFavoriteSyncVia,
} from './favoriteSync';
export {
  actorSiteHasVideos,
  actorSourceLabel,
  canRequestActorEnhancement,
  canSubscribeNewWorks,
  findActorIdentity,
  indexIdentitiesBySite,
  isJavdbSourcedActor,
  mergeActorIdentities,
  resolveActorSource,
  unionFormerNames,
} from './actorIdentity';
export { JAVDB_ACTOR_SOURCE, LOCAL_ACTOR_SOURCE, matchesActorSourceSite } from '../../shared/records/actorSource';
export {
  ACTOR_SITE_GROUPS,
  ACTOR_SITE_GROUP_REGISTRY,
  DEFAULT_ACTOR_SITE_GROUP,
  actorSiteGroupLabel,
  actorSiteGroupOf,
  isActorSiteGroupId,
  matchesActorSiteGroup,
  matchesActorSourceFilter,
} from './actorSiteGroup';
export type { ActorSiteGroup } from './actorSiteGroup';
export {
  addPendingRenames,
  loadPendingRenames,
  removePendingRenames,
  renameReviewKey,
  savePendingRenames,
} from './renameReviewStore';
export type {
  ActorPagedSearchResult,
  ActorRecord,
  ActorSearchResult,
  ActorSyncConfig,
  ActorSyncProgress,
  ActorSyncResult,
} from '../../types';
export type { ActorIdentity, ActorSource } from '../../types';
export {
  applyConfirmedRename,
  applyRenameFollow,
  canLookupRename,
  createRenameLookupBudget,
  decideRenameFollow,
  DEFAULT_RENAME_BACKOFF_MS,
  DEFAULT_RENAME_DAILY_LOOKUP_LIMIT,
  recordRenameLookup,
  renameDayKey,
} from './identityRenameFollow';
export type {
  PendingRenameReview,
  RenameCandidate,
  RenameFollowInput,
  RenameFollowOutcome,
  RenameLookup,
  RenameLookupBudget,
} from './identityRenameFollow';
