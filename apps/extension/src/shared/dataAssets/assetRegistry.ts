import { STORAGE_KEYS } from '../../utils/config';

export type DataAssetClass =
  | 'account'
  | 'vault'
  | 'rebuildable'
  | 'local-only'
  | 'runtime'
  | 'cache'
  | 'diagnostic'
  | 'legacy-compat';

export type DataAssetStorageKind = 'chrome-storage' | 'dynamic-key' | 'idb-store' | 'settings-path';

/** idb-store 所属 IndexedDB 库；缺省 main（历史库 javdb_v1，向后兼容）。 */
export type DataAssetDatabase = 'main' | 'multisite' | 'sitedata';

export type RestoreMode = 'replace' | 'merge' | 'skip';

export type DataAssetPolicy = {
  id: string;
  storage: {
    kind: DataAssetStorageKind;
    key: string;
    match?: 'exact' | 'prefix';
    database?: DataAssetDatabase;
  };
  assetClass: DataAssetClass;
  webdav: {
    backup: boolean;
    restore: boolean;
    restoreMode?: RestoreMode;
  };
  cloud: {
    full: boolean;
    incremental: boolean;
    entityType?: string;
    allowDelete?: boolean;
  };
  sensitive?: boolean;
  sensitiveFieldsAllowedInCloud?: boolean;
  preserveLocalFields?: readonly string[];
  reason: string;
};

export type SettingsSensitivePathPolicy = {
  path: string;
  assetClass: 'vault';
  currentCloudPolicy: 'allowed';
  futurePolicy: 'vault-candidate';
  reason: string;
};

export const CLOUD_SETTINGS_STORAGE_KEY = 'cloud_sync_settings_v1';
export const CLOUD_AUTO_SYNC_STORAGE_KEY = 'cloud_auto_sync_settings_v1';

export const SETTINGS_SENSITIVE_PATH_POLICIES: readonly SettingsSensitivePathPolicy[] = [
  {
    path: 'webdav.password',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: 'WebDAV 密码当前随完整 settings 进入用户自建 Cloud，未来可迁移到 vault。',
  },
  {
    path: 'drive115.authToken',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: '115 凭据当前随完整 settings 同步，未来如需剥离再单独迁移。',
  },
  {
    path: 'drive115.v2AccessToken',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: '用户裁决（10-13 线）：115 会话有意跨设备云同步（与 emby 四键方向相反）；当前随完整 settings 进入用户自建 Cloud，未来如迁 vault 单独迁移。',
  },
  {
    path: 'drive115.v2RefreshToken',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: '用户裁决（10-13 线）：115 会话有意跨设备云同步（与 emby 四键方向相反）；当前随完整 settings 进入用户自建 Cloud，未来如迁 vault 单独迁移。',
  },
  {
    path: 'ai.providers.*.apiKey',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: 'AI key 当前允许进入用户自建 Cloud，registry 记录风险边界。',
  },
  {
    path: 'emby.mediaServers.*.password',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: 'Emby/Jellyfin 来源密码当前随完整 settings 备份和同步，未来迁移到凭据 vault。',
  },
  {
    path: 'privacy.privateMode.passwordHash',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: '隐私密码 hash 当前不剥离，未来可迁移到 vault。',
  },
  {
    path: 'privacy.privateMode.passwordSalt',
    assetClass: 'vault',
    currentCloudPolicy: 'allowed',
    futurePolicy: 'vault-candidate',
    reason: '隐私密码 salt 当前不剥离，未来可迁移到 vault。',
  },
] as const;

const chromeStorage = (
  id: string,
  key: string,
  assetClass: DataAssetClass,
  webdav: DataAssetPolicy['webdav'],
  cloud: DataAssetPolicy['cloud'],
  reason: string,
  extra: Pick<DataAssetPolicy, 'sensitive' | 'sensitiveFieldsAllowedInCloud' | 'preserveLocalFields'> = {},
): DataAssetPolicy => ({
  id,
  storage: { kind: 'chrome-storage', key, match: 'exact' },
  assetClass,
  webdav,
  cloud,
  reason,
  ...extra,
});

const dynamicKey = (
  id: string,
  keyPrefix: string,
  assetClass: DataAssetClass,
  webdav: DataAssetPolicy['webdav'],
  cloud: DataAssetPolicy['cloud'],
  reason: string,
): DataAssetPolicy => ({
  id,
  storage: { kind: 'dynamic-key', key: keyPrefix, match: 'prefix' },
  assetClass,
  webdav,
  cloud,
  reason,
});

const idbStore = (
  id: string,
  key: string,
  assetClass: DataAssetClass,
  webdav: DataAssetPolicy['webdav'],
  cloud: DataAssetPolicy['cloud'],
  reason: string,
  database?: DataAssetDatabase,
): DataAssetPolicy => ({
  id,
  storage: { kind: 'idb-store', key, match: 'exact', ...(database ? { database } : {}) },
  assetClass,
  webdav,
  cloud,
  reason,
});

export const DATA_ASSET_REGISTRY: readonly DataAssetPolicy[] = [
  chromeStorage(
    'storage.settings',
    STORAGE_KEYS.SETTINGS,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '完整扩展设置是可恢复账户资产；Cloud 当前信任用户自建实例。',
    { sensitiveFieldsAllowedInCloud: true },
  ),
  chromeStorage(
    'storage.viewed.legacy',
    STORAGE_KEYS.VIEWED_RECORDS,
    'legacy-compat',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '旧版 viewed map 仅作为备份兼容源；结构化 IDB 是主来源。',
  ),
  chromeStorage(
    'storage.logs.legacy',
    STORAGE_KEYS.LOGS,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '旧版持久日志 key 保留跨端同步兼容，IDB logs 是结构化主来源。',
  ),
  chromeStorage(
    'storage.drive115Logs.legacy',
    'drive115_logs',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '旧版 115 日志 key 保留跨端同步兼容。',
  ),
  chromeStorage(
    'storage.magnetPushLogsBackup.legacy',
    'magnetPushLogs_backup',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '旧版磁力推送日志备份 key 保留跨端同步兼容。',
  ),
  chromeStorage(
    'storage.lastImportStats',
    STORAGE_KEYS.LAST_IMPORT_STATS,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '最近导入结果是用户可见状态，可备份恢复。',
  ),
  chromeStorage(
    'storage.userProfile.legacy',
    STORAGE_KEYS.USER_PROFILE,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: false, incremental: false },
    '用户资料由 user_profile entity 同步，storage key 保留 WebDAV 兼容。',
  ),
  chromeStorage(
    'storage.actorRecords.legacy',
    STORAGE_KEYS.ACTOR_RECORDS,
    'legacy-compat',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '旧版演员 map 仅作为备份兼容源；结构化 IDB 是主来源。',
  ),
  chromeStorage(
    'storage.restoreBackup.base',
    STORAGE_KEYS.RESTORE_BACKUP,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '恢复点索引需要跨端保留。',
  ),
  chromeStorage(
    'storage.webdavLastSelectedBackup',
    STORAGE_KEYS.WEBDAV_LAST_SELECTED_BACKUP,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '上次选择的备份可帮助恢复流程续接。',
  ),
  chromeStorage(
    'storage.privacyState',
    STORAGE_KEYS.PRIVACY_STATE,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '隐私运行态使用本机密钥；用户隐私配置由settings保存。',
    { sensitive: true },
  ),
  chromeStorage(
    'storage.dashboardImageDisplay',
    STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '控制面板图片显示开关是设备本地偏好：只影响本机浏览器面板，禁止跨端同步或备份。',
  ),
  chromeStorage(
    'storage.privacySession',
    STORAGE_KEYS.PRIVACY_SESSION,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '隐私解锁会话只属于当前设备运行态。',
  ),
  chromeStorage(
    'storage.newWorksSubscriptions.legacy',
    STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '订阅由 new_work_subscription entity 同步，storage key 保留 WebDAV 兼容。',
  ),
  chromeStorage(
    'storage.actorRenameReviews',
    STORAGE_KEYS.ACTOR_RENAME_REVIEWS,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '待确认的改名属于用户还没表态的线索：单独一个键，不住在 settings 里（设置页保存会按表单重建整个对象，会把它们抹掉）。'
      + '备份与恢复按并集合并，确认或取消时才清除；不设过期、不设条数上限、不静默淘汰。',
  ),
  chromeStorage(
    'storage.imageSearchHistory',
    'imageSearchHistory',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'image_search_record', allowDelete: true },
    '识图历史按条实体同步（一条一个实体、单条 ≤ ~64KB 含缩略图）；WebDAV 仍整份备份（merge）。',
  ),
  chromeStorage(
    'storage.newWorksRecords.legacy',
    STORAGE_KEYS.NEW_WORKS_RECORDS,
    'legacy-compat',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '旧版新作品 map 仅作为备份兼容源；结构化 IDB 是主来源。',
  ),
  chromeStorage(
    'storage.newWorksConfig',
    STORAGE_KEYS.NEW_WORKS_CONFIG,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '新作品全局配置需要随用户迁移。',
  ),
  chromeStorage(
    'storage.advancedSearchPresets.legacy',
    STORAGE_KEYS.ADV_SEARCH_PRESETS,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '高级搜索方案由 search_preset entity 同步，storage key 保留 WebDAV 兼容。',
  ),
  chromeStorage(
    'storage.idbMigrated',
    STORAGE_KEYS.IDB_MIGRATED,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '迁移完成标记只描述本机存储状态。',
  ),
  chromeStorage(
    'storage.idbLogsMigrated',
    STORAGE_KEYS.IDB_LOGS_MIGRATED,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '日志迁移完成标记只描述本机存储状态。',
  ),
  chromeStorage(
    'storage.idbActorsMigrated',
    STORAGE_KEYS.IDB_ACTORS_MIGRATED,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '演员迁移完成标记只描述本机存储状态。',
  ),
  chromeStorage(
    'storage.embyLibraryState',
    STORAGE_KEYS.EMBY_LIBRARY_STATE,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '媒体库命中状态是用户跨端可恢复资产，不属于本地运行态。',
  ),
  chromeStorage(
    'storage.drive115LibraryState',
    STORAGE_KEYS.DRIVE115_LIBRARY_STATE,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '115 片库浅层索引是跨端可恢复资产，与 settings.drive115 凭据分离。',
  ),
  chromeStorage(
    'storage.localMediaLibraryState',
    STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE,
    'rebuildable',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'Cloud 本地文件聚合仅入站消费；不作为设备贡献或备份回推。',
  ),
  chromeStorage(
    'storage.localMediaIndexMigration',
    STORAGE_KEYS.CLOUD_LOCAL_MEDIA_INDEX_MIGRATION,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '本机本地媒体索引首次补拉完成标记，不参与跨端同步。',
  ),
  chromeStorage(
    'storage.localMediaIndexReplayArmed',
    STORAGE_KEYS.CLOUD_LOCAL_MEDIA_INDEX_REPLAY_ARMED,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '本机补拉游标回拨一次性标记，保证全量补拉至多发生一次，不参与跨端同步。',
  ),
  chromeStorage(
    'storage.drive115LibraryIndexProgress',
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 片库索引进行中进度只服务当前设备 Dashboard 实时展示。',
  ),
  chromeStorage(
    'storage.drive115AccountGate',
    STORAGE_KEYS.DRIVE115_ACCOUNT_GATE,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 账号级请求闸门状态（冷却/桶额度）只在本机持久化，Cloud 另有权威账本并通过闸门接口合并。',
  ),
  chromeStorage(
    'storage.drive115AccountGateCloudOutbox',
    STORAGE_KEYS.DRIVE115_ACCOUNT_GATE_CLOUD_OUTBOX,
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 请求闸门向 Cloud 补报的待发送队列只在本机保留，Cloud 账本由闸门接口维护。',
  ),
  chromeStorage(
    'storage.drive115LibraryIndexCheckpoint',
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_CHECKPOINT,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 片库限流暂停后的恢复位置只在当前设备有效，恢复后会自动清除。',
  ),
  chromeStorage(
    'storage.drive115LibraryIndexReport',
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_REPORT,
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 片库上一轮索引报告用于本机排查，可重新索引生成。',
  ),
  chromeStorage(
    'storage.drive115LibraryIndexHistory',
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_HISTORY,
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 片库索引记录用于本机回看完成、暂停与失败原因，不参与跨端同步。',
  ),
  chromeStorage(
    'storage.drive115LibraryIndexDirManifest',
    STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_DIR_MANIFEST,
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 目录结构缓存可重新扫描再生成。',
  ),
  chromeStorage(
    'storage.media115CleanupList',
    STORAGE_KEYS.MEDIA_115_CLEANUP_LIST,
    'legacy-compat',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '旧版 115 单来源清理清单保留迁移和备份兼容，新写入使用通用清理状态。',
  ),
  chromeStorage(
    'storage.mediaWatchEvidence',
    STORAGE_KEYS.MEDIA_WATCH_EVIDENCE,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '真实观看证据是跨端业务状态。',
  ),
  chromeStorage(
    'storage.mediaCleanupState',
    STORAGE_KEYS.MEDIA_CLEANUP_STATE,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '跨来源待清理队列包含用户确认状态，需要跨端备份与续接。',
  ),
  chromeStorage(
    'storage.mediaDeletionHistory',
    STORAGE_KEYS.MEDIA_DELETION_HISTORY,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '已看副本的删除历史是持久审计账本，用于找回记录而非恢复视频文件。',
  ),
  chromeStorage(
    'storage.dashboardLastPage',
    STORAGE_KEYS.DASHBOARD_LAST_PAGE,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    'Dashboard 恢复位置是轻量用户偏好。',
  ),
  chromeStorage(
    'storage.cloudSettings',
    CLOUD_SETTINGS_STORAGE_KEY,
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: false },
    'Cloud 连接地址、设备名与登录凭据可备份和同步；应用时必须保护本机 deviceId，会话令牌保持本机。',
    { preserveLocalFields: ['deviceId'] },
  ),
  chromeStorage(
    'storage.cloudAutoSyncSettings',
    CLOUD_AUTO_SYNC_STORAGE_KEY,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    'Cloud 自动同步偏好是可恢复用户设置。',
  ),
  chromeStorage(
    'storage.siteLastSync',
    STORAGE_KEYS.SITE_LAST_SYNC,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '各站点最近一次同步完成的时刻只回答"这一台机器替这一站跑完过一次没有"：换设备或恢复备份后这台机器并没有跑过，把它搬过去就是给没做过的事记时间。界面按缺席显示"从未同步"，所以不备份、不进云端、恢复时跳过。',
  ),
  chromeStorage(
    'storage.syncHistory',
    STORAGE_KEYS.SYNC_HISTORY,
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '数据同步历史只回答"这一台机器什么时候同步过、结果如何、断在哪里"：换设备或恢复备份后这台机器并没有同步过这些站点，搬过去就是把没发生的事写进历史，所以不备份、不进云端、恢复时跳过。',
  ),
  chromeStorage(
    'storage.sourceSubscriptionScheduling',
    'source_subscription_scheduling_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '本机来源检查授权及运行信息，备份或云端接收不得启动扫描。',
  ),
  chromeStorage(
    'storage.cloudSession',
    'cloud_sync_session_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'Cloud 会话状态只属于本机运行态。',
  ),
  chromeStorage(
    'storage.cloudPending',
    'cloud_sync_pending_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'Cloud pending 队列不能跨端复制。',
  ),
  chromeStorage(
    'storage.cloudCursors',
    'cloud_sync_cursors_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'Cloud 游标是本机同步进度。',
  ),
  chromeStorage(
    'storage.telemetryClientState',
    'telemetry_client_state',
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '遥测客户端状态只描述本机。',
  ),
  chromeStorage(
    'storage.serverEndpointState',
    'server_endpoint_state',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '服务端端点探测状态是运行态。',
  ),
  chromeStorage(
    'storage.alarmDiagnostics',
    'alarmDiagnostics:v1',
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '闹钟诊断数据不应跨端恢复。',
  ),
  chromeStorage(
    'storage.performanceOptimizerSnapshot',
    'performanceOptimizerSnapshot',
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '性能快照属于诊断数据。',
  ),
  chromeStorage(
    'storage.routesUpdateStatus',
    'routes_update_status',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '线路更新状态可重新计算。',
  ),
  chromeStorage(
    'storage.actorRemarksCache',
    'actor_remarks_cache',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '演员备注缓存可重建。',
  ),
  chromeStorage(
    'storage.aiModelsCache',
    'ai_models_cache',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'AI 模型列表缓存可重新拉取。',
  ),
  chromeStorage(
    'storage.drive115QuotaCache',
    'drive115_quota_cache',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '115 空间配额缓存可重新拉取。',
  ),
  chromeStorage(
    'storage.webdavWarnLastAt',
    'webdav-warn-last-at',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'WebDAV 提醒节流时间只属于本机。',
  ),

  // 以下运行态 / 缓存 / 诊断 / 本机开关键显式登记但不跨端：此前依赖默认排除，现把理由落到台账。
  chromeStorage(
    'storage.recordsBatchImportTask',
    'records_batch_import_task_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '批量导入任务的进度快照（游标、条目状态）只描述本机进行中的任务，跨端复制会把别的设备未完成的任务当成本机进度，不备份也不上云。',
  ),
  chromeStorage(
    'storage.resourceTagIndex',
    'resourceTagIndex',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '详情页资源标签索引是 7 天 TTL 的可重建缓存，按本机已验证磁力结果累积，换端重算即可，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataReplay',
    'site_data_replay_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据冷窗口丢弃的待补做名单只记录本机运行时上下文缺失的引用，补做时读取本机当前真值，属于设备运行态，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataDropCounters',
    'site_data_drop_counters_v1',
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据写钩子的丢弃计数是本机诊断仪表，配合本机运行日志排查，不构成业务数据，不备份也不上云。',
  ),
  chromeStorage(
    'storage.jdbLegacyInheritDisabled',
    'jdb.legacyInheritDisabled',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '旧库继承扫描的本机 kill-switch，只控制这一台设备是否执行一次性继承；跨端同步会让一台机器的回退影响其他设备，不备份也不上云。',
  ),
  chromeStorage(
    'storage.jdbLegacyInheritState',
    'jdb.legacyInheritState_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '旧库继承扫描的游标检查点描述本机扫描进度，属于设备运行态，换端后需按本机数据重扫，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataBackfillState',
    'siteDataBackfillState_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据历史回填的完成标记与游标只对本机有效，换端后按本机库重新回填，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteMovieEntityBackfillState',
    'siteMovieEntityBackfillState_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'site_movie 实体回填的完成标记与游标描述本机已入队进度，换端后需重新扫描本机行，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataRuntimeCache',
    'site_data_runtime_cache_v1',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据运行时 capabilities/datasetEpoch 缓存有 TTL、可由同步周期重新协商，属于本机可重建缓存，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataStreamCache',
    'site_data_stream_cache_v1',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据 producer stream id 缓存依附本机 endpoint/epoch 与本地流注册，可由同步周期重建，不备份也不上云。',
  ),
  chromeStorage(
    'storage.siteDataLastPurge',
    'site_data_last_purge_v1',
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '站点数据失效服务端身份的清理留痕是本机历史提示，只说明这一台机器清理过什么，不备份也不上云。',
  ),
  chromeStorage(
    'storage.sourceSubscriptionOwnedPage',
    'source_subscription_owned_page',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '来源检查临时占用后台标签页的 tabId/url 只在这台浏览器里有效，用于恢复时关闭遗留标签，换端无意义，不备份也不上云。',
  ),
  chromeStorage(
    'storage.scoutRegisteredDomains',
    'scout_registered_domains',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '新站侦察已注册域名对应本机动态注册的内容脚本，只描述这台浏览器的注册状态，换端需重新发现，不备份也不上云。',
  ),
  chromeStorage(
    'storage.settingsChangeLog',
    'settings_change_log_v1',
    'diagnostic',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '增强设置页的最近变更环形日志是本机版（最多 50 条），只用于本机回看设置变化，不备份也不上云。',
  ),
  chromeStorage(
    'storage.newworkLocalDeletes',
    'newwork_local_deletes_v1',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '新作品本机删除痕迹只在一台设备上压制重拉复活，源码明确不上云不跨设备；跨端复制会压制其他设备正常的新作品，不备份也不上云。',
  ),

  dynamicKey(
    'storage.restoreBackup.dynamic',
    `${STORAGE_KEYS.RESTORE_BACKUP}_`,
    'account',
    { backup: true, restore: true, restoreMode: 'replace' },
    { full: true, incremental: true, entityType: 'storage_item', allowDelete: true },
    '具体恢复点 key 使用 restore_backup_* 前缀。',
  ),
  dynamicKey(
    'storage.taskCenter.dynamic',
    'taskCenter:',
    'runtime',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '任务中心快照和去重索引是运行态。',
  ),
  dynamicKey(
    'storage.cache.dynamic',
    'cache_',
    'cache',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'cache_* 均视为可重建缓存。',
  ),
  dynamicKey(
    'storage.idbMigrated.dynamic',
    'idb_',
    'local-only',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    'idb_*_migrated 标记描述本机迁移状态。',
  ),

  idbStore(
    'idb.viewedRecords',
    'viewedRecords',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'video', allowDelete: true },
    '核心番号记录。',
  ),
  idbStore(
    'idb.viewedByTag',
    'viewedByTag',
    'rebuildable',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '标签反查索引可从 viewedRecords 重建。',
  ),
  idbStore(
    'idb.viewedByList',
    'viewedByList',
    'rebuildable',
    { backup: false, restore: false, restoreMode: 'skip' },
    { full: false, incremental: false },
    '清单反查索引可从 viewedRecords 重建。',
  ),
  idbStore(
    'idb.lists',
    'lists',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'list', allowDelete: true },
    '本地清单、系列和标签记录。',
  ),
  idbStore(
    'idb.logs',
    'logs',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: true, entityType: 'log', allowDelete: false },
    '不再参与 Cloud 同步（运行时 UNSYNCABLE_LOG_TYPES 过滤弃用）；WebDAV 备份/恢复语义不变。',
  ),
  idbStore(
    'idb.actors',
    'actors',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'actor', allowDelete: true },
    '演员库记录。',
  ),
  idbStore(
    'idb.newWorks',
    'newWorks',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'new_work', allowDelete: true },
    '新作品发现记录。',
  ),
  idbStore(
    'idb.magnets',
    'magnets',
    'cache',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'magnet', allowDelete: true },
    '磁力搜索缓存当前作为可迁移辅助资产保留。',
  ),
  idbStore(
    'idb.magnetPushLogs',
    'magnetPushLogs',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: true, entityType: 'magnet_push_log', allowDelete: false },
    '不再参与 Cloud 同步（运行时 UNSYNCABLE_LOG_TYPES 过滤弃用）；WebDAV 备份/恢复语义不变。',
  ),
  idbStore(
    'idb.insightsViews',
    'insightsViews',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'insights_view', allowDelete: true },
    'Insights 每日视图统计。',
  ),
  idbStore(
    'idb.insightsReports',
    'insightsReports',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'insights_report', allowDelete: true },
    'Insights 月报。',
  ),
  idbStore(
    'idb.newWorksDailyStats',
    'newWorksDailyStats',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'new_work_daily_stat', allowDelete: true },
    '新作品每日统计快照。',
  ),

  // 以下为 3.0 新增两库：javdb_multisite_v1（来源资料）与 javdb_sitedata_v1（站点数据本地镜像）。
  // WebDAV 分别经完整备份的 sourceLibrary / siteDataLibrary 段；Cloud 通道按数据语义各自独立，
  // 不统一的都归 storage_item，也不都走 /v1/sync 实体。

  // --- javdb_multisite_v1 ---
  idbStore(
    'idb.multisite.movieStates',
    'movieStates',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'site_movie', allowDelete: true },
    '站点番号状态（纯站点行）：Cloud 走 site_movie 实体（/v1/sync），带 legacyRecordId 的继承行权威在 video 实体；WebDAV 经 sourceLibrary 段备份与补充恢复。',
    'multisite',
  ),
  idbStore(
    'idb.multisite.sourceSubscriptions',
    'sourceSubscriptions',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true },
    '来源订阅配置：WebDAV 经 sourceLibrary 段备份恢复；云经 site-data 独立通道（/v1/site-data 的 put-subscription），不占 /v1/sync 实体，cloud.entityType 留空。',
    'multisite',
  ),
  idbStore(
    'idb.multisite.sourceWorks',
    'sourceWorks',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true },
    '来源发现作品及已读/隐藏状态：WebDAV 经 sourceLibrary 段备份恢复；云经 site-data 独立通道（/v1/site-data 的 ensure-discovery/set-discovery-state），不占 /v1/sync 实体，cloud.entityType 留空。',
    'multisite',
  ),
  idbStore(
    'idb.multisite.sourceHeads',
    'sourceHeads',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: true },
    '来源影片头：WebDAV 经 sourceLibrary 段备份恢复；云经 site-data 独立通道的 observe 通道（字段级观察），不是 /v1/sync 实体，cloud.entityType 留空。',
    'multisite',
  ),
  idbStore(
    'idb.multisite.sourceObservations',
    'sourceObservations',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '来源字段观察历史：用户已决定不跨端，Cloud 关闭；仅 WebDAV 经 sourceLibrary 段备份恢复。',
    'multisite',
  ),
  idbStore(
    'idb.multisite.nativeWriteJournal',
    'nativeWriteJournal',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true, entityType: 'native_write_journal', allowDelete: true },
    '原站写操作记录（含未确认项，跨设备重复写守卫）：Cloud 走 native_write_journal 实体（/v1/sync）；WebDAV 经 sourceLibrary 段备份恢复。',
    'multisite',
  ),

  // --- javdb_sitedata_v1 ---
  idbStore(
    'idb.sitedata.endpoints',
    'endpoints',
    'rebuildable',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '站点数据 endpoint 绑定与 outbox 计数行：可由当前 Cloud 身份重建；WebDAV 经 siteDataLibrary 段（身份由段内 source 承载）；云经 /v1/site-data 独立通道。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.partitions',
    'partitions',
    'rebuildable',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '站点数据分区/epoch 行：随 /v1/site-data 的 bootstrap 与 epoch 切换维护；WebDAV 经 siteDataLibrary 段备份恢复；云经 /v1/site-data 独立通道。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.records',
    'records',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true },
    '站点数据规范记录：Cloud 权威镜像，云经 /v1/site-data 独立通道（bootstrap/changes/mutation），不占 /v1/sync 实体；WebDAV 经 siteDataLibrary 段备份恢复。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.opaque',
    'opaque',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: true, incremental: true },
    '未适配站点的完整规范记录（opaque 区）：云经 /v1/site-data 独立通道同步，不占 /v1/sync 实体；WebDAV 经 siteDataLibrary 段备份恢复。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.outbox',
    'outbox',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: true },
    '站点数据待发变更队列：云经 /v1/site-data 独立通道上行，确认后移除；WebDAV 经 siteDataLibrary 段保全尚未送达的变更（含隔离队列）。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.cursors',
    'cursors',
    'rebuildable',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '站点数据同步游标/完成标记：本机进度，可经 /v1/site-data 的 bootstrap 重建；WebDAV 经 siteDataLibrary 段随镜像备份恢复。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.receipts',
    'receipts',
    'rebuildable',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '站点数据 action 回执：/v1/site-data 投递确认的本地留痕，非独立云端资产；WebDAV 经 siteDataLibrary 段随镜像备份恢复。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.producerStreams',
    'producerStreams',
    'rebuildable',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: false },
    '站点数据生产流注册：绑定 account+device+epoch，可重新注册；WebDAV 经 siteDataLibrary 段随镜像备份恢复，云侧经 /v1/site-data 独立通道。',
    'sitedata',
  ),
  idbStore(
    'idb.sitedata.observationSlots',
    'observationSlots',
    'account',
    { backup: true, restore: true, restoreMode: 'merge' },
    { full: false, incremental: true },
    '站点数据观察槽本地态：云经 /v1/site-data 独立通道的 observe 上行并按回执校准；WebDAV 经 siteDataLibrary 段随镜像备份恢复。',
    'sitedata',
  ),
] as const;

function isPolicyForStorageKind(
  asset: DataAssetPolicy,
  kind: DataAssetStorageKind,
): boolean {
  return asset.storage.kind === kind;
}

function matchesAssetKey(asset: DataAssetPolicy, key: string): boolean {
  if (asset.storage.match === 'prefix') {
    if (asset.id === 'storage.idbMigrated.dynamic') {
      return key.startsWith(asset.storage.key) && key.endsWith('_migrated');
    }
    return key.startsWith(asset.storage.key);
  }
  return asset.storage.key === key;
}

export function resolveChromeStorageAssetPolicy(key: string): DataAssetPolicy | undefined {
  if (!key) return undefined;
  return DATA_ASSET_REGISTRY.find(
    asset =>
      (isPolicyForStorageKind(asset, 'chrome-storage') ||
        isPolicyForStorageKind(asset, 'dynamic-key')) &&
      matchesAssetKey(asset, key),
  );
}

export function getCloudStorageAssetPolicy(key: string): DataAssetPolicy | undefined {
  const policy = resolveChromeStorageAssetPolicy(key);
  if (!policy?.cloud.full && !policy?.cloud.incremental) return undefined;
  return policy;
}

export function resolveIdbStoreAssetPolicy(storeName: string): DataAssetPolicy | undefined {
  if (!storeName) return undefined;
  return DATA_ASSET_REGISTRY.find(
    asset => isPolicyForStorageKind(asset, 'idb-store') && matchesAssetKey(asset, storeName),
  );
}

/** 按库名 + store 名精确查询；runtime 用这个避免同名 store 跨库误命中。 */
export function resolveIdbStoreAssetPolicyForDatabase(
  storeName: string,
  database: DataAssetDatabase,
): DataAssetPolicy | undefined {
  if (!storeName) return undefined;
  return DATA_ASSET_REGISTRY.find(
    asset =>
      isPolicyForStorageKind(asset, 'idb-store') &&
      (asset.storage.database ?? 'main') === database &&
      matchesAssetKey(asset, storeName),
  );
}

export function getIdbStoreAssetPolicy(storeName: string): DataAssetPolicy | undefined {
  const policy = resolveIdbStoreAssetPolicy(storeName);
  if (!policy?.cloud.full && !policy?.webdav.backup && !policy?.webdav.restore) return undefined;
  return policy;
}

export function getWebDAVRestorableStorageKeys(): string[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'chrome-storage')
    .filter(asset => asset.webdav.restore)
    .map(asset => asset.storage.key)
    .sort();
}

export function getWebDAVBackupStoragePolicies(): DataAssetPolicy[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'chrome-storage' || asset.storage.kind === 'dynamic-key')
    .filter(asset => asset.webdav.backup);
}

export function getWebDAVBackupIdbStoreNames(): string[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'idb-store' && (asset.storage.database ?? 'main') === 'main')
    .filter(asset => asset.webdav.backup)
    .map(asset => asset.storage.key)
    .sort();
}

export function getWebDAVRestorableIdbStoreNames(): string[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'idb-store' && (asset.storage.database ?? 'main') === 'main')
    .filter(asset => asset.webdav.restore)
    .map(asset => asset.storage.key)
    .sort();
}

export function getCloudFullIdbStoreNames(): string[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'idb-store' && (asset.storage.database ?? 'main') === 'main')
    .filter(asset => asset.cloud.full)
    .map(asset => asset.storage.key)
    .sort();
}

export function getCloudIncrementalIdbStoreNames(): string[] {
  return DATA_ASSET_REGISTRY
    .filter(asset => asset.storage.kind === 'idb-store' && (asset.storage.database ?? 'main') === 'main')
    .filter(asset => asset.cloud.incremental)
    .map(asset => asset.storage.key)
    .sort();
}
