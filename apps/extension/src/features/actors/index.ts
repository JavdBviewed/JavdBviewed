/**
 * @file index.ts
 * @description 演员管理（CRUD、搜索、同步）统一导出
 * @module features/actors
 */
// src/features/actors/index.ts
// 演员库功能模块统一导出

export { ActorManager, actorManager } from './actorManager';
export { ActorSyncService, actorSyncService } from './actorSync';
export {
  actorSourceLabel,
  canRequestActorEnhancement,
  canSubscribeNewWorks,
  findActorIdentity,
  indexIdentitiesBySite,
  isJavdbFamilyActor,
  isStreamerActor,
  mergeActorIdentities,
  resolveActorSource,
  unionFormerNames,
} from './actorIdentity';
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
  decideRenameFollow,
  DEFAULT_RENAME_BACKOFF_MS,
} from './streamerRenameFollow';
export type {
  PendingRenameReview,
  RenameCandidate,
  RenameFollowInput,
  RenameFollowOutcome,
  RenameLookup,
} from './streamerRenameFollow';
