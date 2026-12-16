/**
 * @file assetMatrix.test.ts
 * @description Asset matrix completeness and settings path guards.
 */
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_ENTITY_TYPES,
  ASSET_MATRIX,
  accountEntityTypesFromMatrix,
  assertAccountEntityTypesComplete,
  assertNoSecretMarkedSyncable,
  assetsByClass,
  classifySettingsPath,
} from './assetMatrix';
import { SYNC_ENTITY_TYPES } from './types';

describe('assetMatrix', () => {
  it('lists all account entity types required by contract', () => {
    expect(ACCOUNT_ENTITY_TYPES).toEqual([...SYNC_ENTITY_TYPES]);
    assertAccountEntityTypesComplete();
    expect(accountEntityTypesFromMatrix().sort()).toEqual([...SYNC_ENTITY_TYPES].sort());
    expect([...SYNC_ENTITY_TYPES]).toEqual(
      expect.arrayContaining([
        'magnet',
        'insights_view',
        'insights_report',
        'new_work_daily_stat',
        'native_write_journal',
        'storage_item',
        'log',
        'magnet_push_log',
      ]),
    );
  });

  it('has account, vault, rebuildable, and local rows', () => {
    expect(assetsByClass('account').length).toBeGreaterThan(0);
    expect(assetsByClass('vault').length).toBeGreaterThan(0);
    expect(assetsByClass('rebuildable').length).toBeGreaterThan(0);
    expect(assetsByClass('local').length).toBeGreaterThan(0);
  });

  it('never assigns entityType to local or rebuildable rows', () => {
    for (const row of ASSET_MATRIX) {
      if (row.cloudClass === 'local' || row.cloudClass === 'rebuildable') {
        expect(row.entityType).toBe('-');
      }
    }
  });

  it('marks emby and telemetry as local', () => {
    const localAssets = new Set(assetsByClass('local').map((r) => r.asset));
    expect(localAssets.has('telemetry_client_state')).toBe(true);
    expect(localAssets.has('cloud_device_tokens')).toBe(true);
  });

  it('marks site_movies as aligned with WebDAV sourceLibrary backup', () => {
    const siteMovies = ASSET_MATRIX.find((row) => row.asset === 'site_movies');
    expect(siteMovies?.webdavAlign).toBe(true);
    expect(siteMovies?.notes).toContain('sourceLibrary');
  });

  it('syncs native_write_journal as an account entity', () => {
    const journal = ASSET_MATRIX.find((row) => row.asset === 'native_write_journal');
    expect(journal?.cloudClass).toBe('account');
    expect(journal?.entityType).toBe('native_write_journal');
    expect(journal?.webdavAlign).toBe(true);
    expect(accountEntityTypesFromMatrix()).toContain('native_write_journal');
  });

  it('describes source library stores with their real site-data channels', () => {
    for (const asset of ['source_subscriptions', 'source_works', 'source_heads']) {
      const row = ASSET_MATRIX.find((candidate) => candidate.asset === asset);
      expect(row, asset).toBeDefined();
      expect(row?.cloudClass, asset).toBe('account');
      expect(row?.entityType, asset).toBe('-');
      expect(row?.webdavAlign, asset).toBe(true);
      expect(row?.notes, asset).toContain('/v1/site-data');
    }
    expect(ASSET_MATRIX.find((row) => row.asset === 'source_heads')?.notes).toContain('observe');

    const observations = ASSET_MATRIX.find((row) => row.asset === 'source_observations');
    expect(observations?.cloudClass).toBe('local');
    expect(observations?.entityType).toBe('-');
    expect(observations?.webdavAlign).toBe(true);
    expect(observations?.notes).toContain('sourceLibrary');
  });

  it('describes the sitedata local mirror with WebDAV siteDataLibrary and Cloud /v1/site-data', () => {
    const mirror = ASSET_MATRIX.find((row) => row.asset === 'site_data_local_mirror');
    expect(mirror?.cloudClass).toBe('account');
    expect(mirror?.entityType).toBe('-');
    expect(mirror?.webdavAlign).toBe(true);
    expect(mirror?.notes).toContain('siteDataLibrary');
    expect(mirror?.notes).toContain('/v1/site-data');
  });

  it('syncs logs and portable cloud settings as account assets', () => {
    const accountAssets = new Set(assetsByClass('account').map((r) => r.asset));
    expect([...accountAssets]).toEqual(
      expect.arrayContaining([
        'magnets',
        'insights_views',
        'insights_reports',
        'new_works_daily_stats',
        'storage_items',
        'emby_library_state',
        'drive115_library_state',
        'media_watch_evidence',
        'media_cleanup_state',
        'media_deletion_history',
        'dashboard_last_page',
        'restore_backup',
        'logs',
        'magnet_push_logs',
        'cloud_connection_settings',
        'cloud_auto_sync_settings',
      ]),
    );

    const localAssets = new Set(assetsByClass('local').map((r) => r.asset));
    expect(localAssets.has('logs')).toBe(false);
    expect(localAssets.has('cloud_device_tokens')).toBe(true);
    expect(localAssets.has('cloud_runtime_queue')).toBe(true);
    expect(localAssets.has('drive115_library_index_progress')).toBe(true);
    expect(localAssets.has('idb_migration_flags')).toBe(true);
  });
});

describe('classifySettingsPath', () => {
  it('classifies secrets', () => {
    expect(classifySettingsPath('webdav.password')).toBe('secret');
    expect(classifySettingsPath('ai.apiKey')).toBe('secret');
    expect(classifySettingsPath('drive115.cookie')).toBe('secret');
  });

  it('classifies local runtime paths', () => {
    expect(classifySettingsPath('dashboard_last_page')).toBe('syncable');
    expect(classifySettingsPath('privacy.session')).toBe('local');
  });

  it('defaults pure prefs to syncable', () => {
    expect(classifySettingsPath('display.theme')).toBe('syncable');
    expect(classifySettingsPath('features.enableFoo')).toBe('syncable');
  });

  it('assertNoSecretMarkedSyncable catches mistakes', () => {
    expect(() =>
      assertNoSecretMarkedSyncable([
        { path: 'webdav.password', class: 'syncable' },
      ]),
    ).toThrow(/secret path/);
  });
});
