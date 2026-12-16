import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '../../utils/config';
import {
  DATA_ASSET_REGISTRY,
  SETTINGS_SENSITIVE_PATH_POLICIES,
  getCloudFullIdbStoreNames,
  getCloudIncrementalIdbStoreNames,
  getCloudStorageAssetPolicy,
  getIdbStoreAssetPolicy,
  getWebDAVBackupIdbStoreNames,
  getWebDAVRestorableStorageKeys,
  resolveChromeStorageAssetPolicy,
  resolveIdbStoreAssetPolicy,
  resolveIdbStoreAssetPolicyForDatabase,
  type DataAssetDatabase,
} from './assetRegistry';

const root = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

const IDB_SCHEMA_SOURCES: ReadonlyArray<{ database: DataAssetDatabase; relativePath: string }> = [
  { database: 'main', relativePath: 'apps/extension/src/platform/storage/indexedDbConnection.ts' },
  { database: 'multisite', relativePath: 'apps/extension/src/platform/storage/multisiteDatabase.ts' },
  { database: 'sitedata', relativePath: 'apps/extension/src/platform/storage/siteDataDatabase.ts' },
];

function collectIdbObjectStores(): Array<{ database: DataAssetDatabase; store: string }> {
  const collected: Array<{ database: DataAssetDatabase; store: string }> = [];
  const seen = new Set<string>();
  for (const { database, relativePath } of IDB_SCHEMA_SOURCES) {
    const source = readSource(relativePath);
    for (const match of source.matchAll(/createObjectStore\(\s*['"]([^'"]+)['"]/g)) {
      const store = match[1];
      if (!store) continue;
      const ref = `${database}/${store}`;
      if (seen.has(ref)) continue;
      seen.add(ref);
      collected.push({ database, store });
    }
  }
  return collected;
}

describe('data asset registry guard', () => {
  it('registers every STORAGE_KEYS value or a matching dynamic key pattern', () => {
    const missing = Object.values(STORAGE_KEYS)
      .filter(key => !resolveChromeStorageAssetPolicy(key))
      .sort();

    expect(missing).toEqual([]);
  });

  it('registers every IndexedDB object store declared by schema migrations across main / multisite / sitedata', () => {
    const missing = collectIdbObjectStores()
      .filter(({ database, store }) => !resolveIdbStoreAssetPolicyForDatabase(store, database))
      .map(({ database, store }) => `${database}/${store}`)
      .sort();

    expect(missing).toEqual([]);
  });

  it('keeps every registered idb-store entry pointing at a schema-declared store in its own database', () => {
    const declared = new Set(collectIdbObjectStores().map(({ database, store }) => `${database}/${store}`));
    const stale = DATA_ASSET_REGISTRY
      .filter(asset => asset.storage.kind === 'idb-store')
      .filter(asset => !declared.has(`${asset.storage.database ?? 'main'}/${asset.storage.key}`))
      .map(asset => asset.id)
      .sort();

    expect(stale).toEqual([]);
  });

  it('resolves new-database stores by store name while keeping per-database lookup exact', () => {
    expect(resolveIdbStoreAssetPolicy('movieStates')?.storage.database).toBe('multisite');
    expect(resolveIdbStoreAssetPolicy('records')?.storage.database).toBe('sitedata');
    expect(resolveIdbStoreAssetPolicyForDatabase('movieStates', 'multisite')?.storage.key).toBe('movieStates');
    expect(resolveIdbStoreAssetPolicyForDatabase('movieStates', 'main')).toBeUndefined();
    expect(resolveIdbStoreAssetPolicyForDatabase('viewedRecords', 'main')?.storage.database).toBeUndefined();
  });

  it('registers javdb_multisite_v1 stores with the real WebDAV and Cloud channels', () => {
    const multisiteStores = collectIdbObjectStores()
      .filter(({ database }) => database === 'multisite')
      .map(({ store }) => store);
    expect(multisiteStores.sort()).toEqual([
      'movieStates',
      'nativeWriteJournal',
      'sourceHeads',
      'sourceObservations',
      'sourceSubscriptions',
      'sourceWorks',
    ]);
    for (const store of multisiteStores) {
      const policy = resolveIdbStoreAssetPolicyForDatabase(store, 'multisite');
      expect(policy, store).toBeDefined();
      expect(policy?.assetClass, store).toBe('account');
      expect(policy?.webdav, store).toEqual({ backup: true, restore: true, restoreMode: 'merge' });
      expect(policy?.reason, store).toContain('sourceLibrary');
    }

    const movieStates = resolveIdbStoreAssetPolicyForDatabase('movieStates', 'multisite');
    expect(movieStates?.cloud).toMatchObject({ full: true, incremental: true, entityType: 'site_movie' });

    for (const store of ['sourceSubscriptions', 'sourceWorks']) {
      const policy = resolveIdbStoreAssetPolicyForDatabase(store, 'multisite');
      expect(policy?.cloud, store).toMatchObject({ full: true, incremental: true });
      expect(policy?.cloud.entityType, store).toBeUndefined();
      expect(policy?.reason, store).toContain('site-data 独立通道');
    }

    const sourceHeads = resolveIdbStoreAssetPolicyForDatabase('sourceHeads', 'multisite');
    expect(sourceHeads?.cloud).toMatchObject({ full: false, incremental: true });
    expect(sourceHeads?.cloud.entityType).toBeUndefined();
    expect(sourceHeads?.reason).toContain('observe');

    const sourceObservations = resolveIdbStoreAssetPolicyForDatabase('sourceObservations', 'multisite');
    expect(sourceObservations?.cloud).toMatchObject({ full: false, incremental: false });
    expect(sourceObservations?.cloud.entityType).toBeUndefined();
    expect(sourceObservations?.reason).toContain('不跨端');

    const journal = resolveIdbStoreAssetPolicyForDatabase('nativeWriteJournal', 'multisite');
    expect(journal?.cloud).toMatchObject({ full: true, incremental: true, entityType: 'native_write_journal' });
  });

  it('registers all javdb_sitedata_v1 stores with siteDataLibrary WebDAV and /v1/site-data Cloud channels', () => {
    const sitedataStores = collectIdbObjectStores()
      .filter(({ database }) => database === 'sitedata')
      .map(({ store }) => store);
    expect(sitedataStores.sort()).toEqual([
      'cursors',
      'endpoints',
      'observationSlots',
      'opaque',
      'outbox',
      'partitions',
      'producerStreams',
      'receipts',
      'records',
    ]);
    for (const store of sitedataStores) {
      const policy = resolveIdbStoreAssetPolicyForDatabase(store, 'sitedata');
      expect(policy, store).toBeDefined();
      expect(policy?.webdav, store).toEqual({ backup: true, restore: true, restoreMode: 'merge' });
      expect(policy?.reason, store).toContain('siteDataLibrary');
      expect(policy?.reason, store).toContain('/v1/site-data');
      expect(policy?.cloud.entityType, store).toBeUndefined();
    }

    const records = resolveIdbStoreAssetPolicyForDatabase('records', 'sitedata');
    expect(records?.assetClass).toBe('account');
    expect(records?.cloud).toMatchObject({ full: true, incremental: true });

    const outbox = resolveIdbStoreAssetPolicyForDatabase('outbox', 'sitedata');
    expect(outbox?.assetClass).toBe('account');
    expect(outbox?.cloud).toMatchObject({ full: false, incremental: true });
  });

  it('classifies known dynamic storage key patterns and hard-fails unknown keys', () => {
    expect(resolveChromeStorageAssetPolicy('restore_backup_2026-07-20')?.assetClass).toBe('account');
    expect(resolveChromeStorageAssetPolicy('taskCenter:snapshot')?.assetClass).toBe('runtime');
    expect(resolveChromeStorageAssetPolicy('cache_actor_ABC')?.assetClass).toBe('cache');
    expect(resolveChromeStorageAssetPolicy('unknown_future_feature_key')).toBeUndefined();
  });

  it('exposes channel policy lists from one registry source', () => {
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.SETTINGS)?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy('cloud_sync_settings_v1')?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.DRIVE115_LIBRARY_STATE)?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE)?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE)?.cloud.incremental).toBe(true);
    expect(resolveChromeStorageAssetPolicy(STORAGE_KEYS.MEDIA_WATCH_EVIDENCE)?.webdav.restoreMode).toBe('merge');
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_CLEANUP_STATE)?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_CLEANUP_STATE)?.cloud.incremental).toBe(true);
    expect(resolveChromeStorageAssetPolicy(STORAGE_KEYS.MEDIA_CLEANUP_STATE)?.webdav.restoreMode).toBe('merge');
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_DELETION_HISTORY)?.cloud.full).toBe(true);
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.MEDIA_DELETION_HISTORY)?.cloud.incremental).toBe(true);
    expect(resolveChromeStorageAssetPolicy(STORAGE_KEYS.MEDIA_DELETION_HISTORY)?.webdav.restoreMode).toBe('merge');
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_PROGRESS)).toBeUndefined();
    expect(getCloudStorageAssetPolicy('cloud_sync_session_v1')).toBeUndefined();

    expect(getWebDAVRestorableStorageKeys()).not.toContain(STORAGE_KEYS.PRIVACY_STATE);
    expect(getWebDAVRestorableStorageKeys()).toEqual(
      expect.arrayContaining([
        STORAGE_KEYS.EMBY_LIBRARY_STATE,
        STORAGE_KEYS.DRIVE115_LIBRARY_STATE,
        STORAGE_KEYS.MEDIA_WATCH_EVIDENCE,
        STORAGE_KEYS.MEDIA_CLEANUP_STATE,
        STORAGE_KEYS.MEDIA_DELETION_HISTORY,
        STORAGE_KEYS.MEDIA_115_CLEANUP_LIST,
        STORAGE_KEYS.DASHBOARD_LAST_PAGE,
        'cloud_sync_settings_v1',
        'cloud_auto_sync_settings_v1',
        STORAGE_KEYS.WEBDAV_LAST_SELECTED_BACKUP,
      ]),
    );

    expect(getWebDAVBackupIdbStoreNames()).toEqual(
      expect.arrayContaining([
        'viewedRecords',
        'actors',
        'lists',
        'newWorks',
        'magnets',
        'logs',
        'magnetPushLogs',
        'insightsViews',
        'insightsReports',
        'newWorksDailyStats',
      ]),
    );

    expect(getCloudIncrementalIdbStoreNames()).toEqual(
      expect.arrayContaining(['logs', 'magnetPushLogs']),
    );
  });

  it('logs / magnetPushLogs：Cloud full 旗标纠错为 false（10-24 旗标项：运行时弃用实际不同步）', () => {
    expect(resolveIdbStoreAssetPolicy('logs')?.cloud.full).toBe(false);
    expect(resolveIdbStoreAssetPolicy('magnetPushLogs')?.cloud.full).toBe(false);
    const fullStores = getCloudFullIdbStoreNames();
    expect(fullStores).not.toContain('logs');
    expect(fullStores).not.toContain('magnetPushLogs');
    // 弃用面仅裁 full 旗标：incremental 旗标与 WebDAV 备份语义保持既有锁（本线不擅扩）
    expect(resolveIdbStoreAssetPolicy('logs')?.cloud.incremental).toBe(true);
    expect(resolveIdbStoreAssetPolicy('logs')?.webdav.backup).toBe(true);
  });

  it('keeps settings sensitive paths documented while allowing full Cloud sync for now', () => {
    const settingsPolicy = resolveChromeStorageAssetPolicy(STORAGE_KEYS.SETTINGS);

    expect(settingsPolicy?.cloud.full).toBe(true);
    expect(settingsPolicy?.sensitiveFieldsAllowedInCloud).toBe(true);
    expect(SETTINGS_SENSITIVE_PATH_POLICIES).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'webdav.password', currentCloudPolicy: 'allowed' }),
        expect.objectContaining({ path: 'drive115.authToken', currentCloudPolicy: 'allowed' }),
        // 10-13 线：v2 会话键补登记（用户裁决：115 会话有意跨设备云同步，与 emby 方向相反）
        expect.objectContaining({
          path: 'drive115.v2AccessToken',
          currentCloudPolicy: 'allowed',
          futurePolicy: 'vault-candidate',
        }),
        expect.objectContaining({
          path: 'drive115.v2RefreshToken',
          currentCloudPolicy: 'allowed',
          futurePolicy: 'vault-candidate',
        }),
        expect.objectContaining({ path: 'ai.providers.*.apiKey', currentCloudPolicy: 'allowed' }),
        expect.objectContaining({
          path: 'emby.mediaServers.*.password',
          currentCloudPolicy: 'allowed',
        }),
        expect.objectContaining({ path: 'privacy.privateMode.passwordHash', currentCloudPolicy: 'allowed' }),
        expect.objectContaining({ path: 'privacy.privateMode.passwordSalt', currentCloudPolicy: 'allowed' }),
      ]),
    );
  });

  it('does not contain duplicate asset ids', () => {
    const ids = DATA_ASSET_REGISTRY.map(asset => asset.id);
    const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);

    expect(duplicateIds).toEqual([]);
  });

  it('imageSearchHistory 按条实体走 Cloud，同时保留 WebDAV 整份并集恢复', () => {
    const policy = resolveChromeStorageAssetPolicy('imageSearchHistory');

    expect(policy).toMatchObject({
      assetClass: 'account',
      webdav: { backup: true, restore: true, restoreMode: 'merge' },
      cloud: { full: true, incremental: true, entityType: 'image_search_record', allowDelete: true },
    });
    expect(policy?.reason).toContain('按条实体同步');
    expect(getWebDAVRestorableStorageKeys()).toContain('imageSearchHistory');
    expect(getCloudStorageAssetPolicy('imageSearchHistory')?.cloud.entityType).toBe('image_search_record');
  });

  it('actorRenameReviews 开放 Cloud 同步且保留 WebDAV 设置', () => {
    const policy = resolveChromeStorageAssetPolicy(STORAGE_KEYS.ACTOR_RENAME_REVIEWS);

    expect(policy?.webdav).toEqual({ backup: true, restore: true, restoreMode: 'merge' });
    expect(policy?.cloud).toMatchObject({
      full: true,
      incremental: true,
      entityType: 'storage_item',
    });
    expect(getCloudStorageAssetPolicy(STORAGE_KEYS.ACTOR_RENAME_REVIEWS)).toBe(policy);
  });

  it('15 个本机运行态 / 缓存 / 诊断键显式登记但不备份、不上云', () => {
    const keys: ReadonlyArray<readonly [string, string]> = [
      ['records_batch_import_task_v1', 'runtime'],
      ['resourceTagIndex', 'cache'],
      ['site_data_replay_v1', 'runtime'],
      ['site_data_drop_counters_v1', 'diagnostic'],
      ['jdb.legacyInheritDisabled', 'runtime'],
      ['jdb.legacyInheritState_v1', 'runtime'],
      ['siteDataBackfillState_v1', 'runtime'],
      ['siteMovieEntityBackfillState_v1', 'runtime'],
      ['site_data_runtime_cache_v1', 'cache'],
      ['site_data_stream_cache_v1', 'cache'],
      ['site_data_last_purge_v1', 'diagnostic'],
      ['source_subscription_owned_page', 'runtime'],
      ['scout_registered_domains', 'runtime'],
      ['settings_change_log_v1', 'diagnostic'],
      ['newwork_local_deletes_v1', 'runtime'],
    ];

    for (const [key, assetClass] of keys) {
      const policy = resolveChromeStorageAssetPolicy(key);
      expect(policy, key).toBeDefined();
      expect(policy?.assetClass, key).toBe(assetClass);
      expect(policy?.webdav.backup, key).toBe(false);
      expect(policy?.webdav.restore, key).toBe(false);
      expect(policy?.cloud.full, key).toBe(false);
      expect(policy?.cloud.incremental, key).toBe(false);
      expect(policy?.reason.trim().length ?? 0, key).toBeGreaterThan(0);
      expect(getCloudStorageAssetPolicy(key), key).toBeUndefined();
    }
  });
});
