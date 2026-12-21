/**
 * @file sourceBackupStoreCategories.test.ts
 * @description 来源资料备份导出清理历史类别重复项，但不改本机存储
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ movieStates: [] as unknown[] }));

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: async () => ({
    transaction: () => ({
      objectStore: (name: string) => ({ getAll: async () => name === 'movieStates' ? h.movieStates : [] }),
      done: Promise.resolve(),
    }),
  }),
}));
vi.mock('../../apps/extension/src/platform/storage/sourceMovieRelationLock', () => ({
  withSourceMovieRelationWrite: (work: () => unknown) => work(),
}));
vi.mock('../../apps/extension/src/features/cloudSync/enqueueLocalChange', () => ({
  scheduleEnqueue: (work: () => unknown) => work(),
  enqueueSiteMovieChanges: () => undefined,
}));
vi.mock('../../apps/extension/src/features/siteData/siteDataWriteHook', () => ({
  noteSourceDiscoveryStateChanges: () => undefined,
  noteSourceDiscoveryWorks: () => undefined,
  noteSourceSubscriptionChange: () => undefined,
}));

import { readSourceLibraryBackup } from '../../apps/extension/src/platform/storage/sourceBackupStore';
import { validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';

describe('readSourceLibraryBackup 类别重复项兼容', () => {
  it('导出时按首次出现顺序去重，源行保持不变，结果可通过完整校验', async () => {
    const row = {
      key: '["site",1,"javbus","movie","ABC-001"]',
      schemaVersion: 1,
      ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' },
      status: 'viewed',
      updatedAt: 1700000000000,
      bindingRevision: 0,
      categories: ['VR', '巨乳', 'VR', '美臀', '巨乳'],
    };
    h.movieStates = [row];

    const backup = await readSourceLibraryBackup();

    expect(backup.movieStates[0]?.categories).toEqual(['VR', '巨乳', '美臀']);
    expect(row.categories).toEqual(['VR', '巨乳', 'VR', '美臀', '巨乳']);
    expect(() => validateSourceLibraryBackup(backup)).not.toThrow();
  });

  it('类别字段形状异常时保留原行交给校验器报告，不静默丢值', async () => {
    const row = {
      key: '["site",1,"javbus","movie","ABC-002"]',
      schemaVersion: 1,
      ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-002' },
      status: 'viewed',
      updatedAt: 1700000000000,
      bindingRevision: 0,
      categories: ['VR', 42],
    };
    h.movieStates = [row];

    const backup = await readSourceLibraryBackup();

    expect(backup.movieStates[0]).toBe(row);
    expect(() => validateSourceLibraryBackup(backup)).toThrow();
  });

  it('继承行标题超长或带控制字符时仅从来源段快照省略标题', async () => {
    const title = `${'x'.repeat(5000)}\u0001`;
    const row = {
      key: '["site",1,"javbus","movie","ABC-003"]',
      schemaVersion: 2,
      ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-003' },
      status: 'viewed',
      updatedAt: 1700000000000,
      bindingRevision: 0,
      legacyRecordId: 'ABC-003',
      inheritedAt: 1700000000001,
      title,
    };
    h.movieStates = [row];

    const backup = await readSourceLibraryBackup();

    expect(backup.movieStates[0]).not.toHaveProperty('title');
    expect(row.title).toBe(title);
    expect(() => validateSourceLibraryBackup(backup)).not.toThrow();
  });
});
