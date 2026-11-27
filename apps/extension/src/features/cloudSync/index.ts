/**
 * @file index.ts
 * @description Cloud 同步扩展侧入口（配置/会话/API/本地实体适配/立即同步/自动入队）
 * @module features/cloudSync
 */
export {
  CLOUD_SETTINGS_STORAGE_KEY,
  loadCloudSettings,
  saveCloudSettings,
  normalizeCloudBaseUrl,
  createDefaultCloudSettings,
  type CloudConnectionSettings,
} from './cloudSettingsStorage';
export {
  CLOUD_SESSION_STORAGE_KEY,
  createChromeTokenStore,
  loadCloudSession,
  type CloudSessionRecord,
} from './chromeTokenStore';
export {
  createExtensionCloudClient,
  type ExtensionCloudClientOptions,
} from './createExtensionCloudClient';
export type { CloudScanConfigReadback } from '@javdb/sync-client';
export {
  recoverCloudAuthSession,
  resetCloudAuthRecoveryState,
  loadCloudAuthRecoveryBackoff,
  CREDENTIALS_INVALID_MESSAGE,
  type CloudAuthRecoveryOutcome,
  type CloudAuthRecoveryResult,
  type CloudAuthRecoveryBackoff,
} from './cloudAuthRecovery';
export { createChromeCursorStore, clearCloudSyncCursors, CLOUD_CURSORS_STORAGE_KEY, readCloudCursors, writeCloudCursors, serializeCloudCursors, setCloudCursorOwner, getCloudCursorOwner, getEffectiveCloudCursorOwner, peekCloudCursorState, type CloudCursorReadout } from './chromeCursorStore';
export {
  createExtensionEntityStore,
  collectLocalSyncEntities,
  preparePushQueueStats,
  assertExtensionCloudAdapterCoverage,
  EXTENSION_SYNC_ENTITY_TYPES,
} from './extensionEntityStore';
export {
  runCloudSyncNow,
  type CloudSyncNowOptions,
  type CloudSyncNowResult,
  type CloudSyncProgress,
} from './runCloudSyncNow';
export {
  createExtensionCloudFacade,
  extensionCloudFacade,
  getCloudScanConfig,
  type CloudFacadeState,
  type CloudHealthResult,
  type CloudHealthAuthState,
  type CloudVersionInfo,
  type CloudLoginInput,
  type CloudConnectionInput,
  type ExtensionCloudFacade,
  type ExtensionCloudFacadeOptions,
} from './extensionCloudFacade';
export {
  clearCloudAutoSyncFailure,
  loadCloudAutoSyncFailure,
  recordCloudAutoSyncFailure,
  writeCloudAutoSyncFailure,
  CLOUD_AUTO_SYNC_LAST_FAILURE_KEY,
  type CloudAutoSyncFailure,
} from './autoSyncFailureStore';
export {
  countByType,
  fillTypeCounts,
  formatTypeCounts,
  humanizeCloudError,
  SYNC_TYPE_LABELS,
  type TypeCountMap,
} from './syncStats';
export {
  loadCloudAutoSyncSettings,
  saveCloudAutoSyncSettings,
  CLOUD_AUTO_SYNC_STORAGE_KEY,
  DEFAULT_CLOUD_AUTO_SYNC,
  type CloudAutoSyncSettings,
} from './autoSyncSettings';
export {
  enqueueVideoChange,
  enqueueVideoChanges,
  enqueueActorChange,
  enqueueActorChanges,
  enqueueListChange,
  enqueueListChanges,
  enqueueNewWorkChange,
  enqueueNewWorkChanges,
  enqueueMagnetChanges,
  enqueueInsightsViewChange,
  enqueueInsightsViews,
  enqueueInsightsReportChange,
  enqueueNewWorkDailyStatChange,
  enqueueStorageItemChange,
  scheduleEnqueue,
} from './enqueueLocalChange';
export {
  CLOUD_AUTO_SYNC_ALARM,
  setupCloudAutoSyncAlarm,
  runCloudSyncExclusive,
  CLOUD_PENDING_DRAIN_ALARM,
  handleCloudPendingDrainAlarm,
  scheduleCloudSyncAfterLocalChange,
} from './backgroundCloudSync';
export { enqueueSubscriptionDeletion } from './enqueueLocalChange';
export {
  JAVDB_SESSION_VAULT_ITEM_ID,
  JAVDB_SESSION_VAULT_KIND,
  JAVDB_SESSION_SALT,
  JAVDB_SESSION_PBKDF2_ITERATIONS,
  JAVDB_SESSION_KEY_LENGTH_BYTES,
  JAVDB_SESSION_COOKIE_WHITELIST,
  JAVDB_MIRROR_HOSTS,
  hostMatchesJavdbFamily,
  filterJavdbSessionCookies,
  deriveJavdbSessionBits,
  encryptJavdbSessionPayload,
  decryptJavdbSessionCiphertext,
  readCloudScanConfig,
  collectJavdbSessionCookies,
  pushJavdbSessionVault,
  pushJavdbSessionVaultIfEnabled,
  pushJavdbSessionVaultManual,
  fetchJavdbSessionVaultStatus,
  deleteJavdbSessionVault,
  initJavdbSessionCookieWatcher,
  type JavdbSessionPayload,
  type JavdbSessionCookieSnapshot,
  type JavdbSessionVaultStatus,
  type PushJavdbSessionVaultResult,
  type PushJavdbSessionVaultManualResult,
  type JavdbSessionVaultOptions,
} from './javdbSessionVault';
