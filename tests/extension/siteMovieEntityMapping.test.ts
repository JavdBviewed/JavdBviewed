/**
 * @file siteMovieEntityMapping.test.ts
 * @description 3b：site_movie 实体工厂纯函数契约（映射/null 分支/墓碑/id 稳定/枚举一致性）
 * @module tests/extension
 */
import { describe, expect, it } from 'vitest';
import {
  siteMovieKey,
  siteMovieRefFromKey,
  type SiteMovieRecord,
  type SiteMovieRef,
} from '../../apps/extension/src/shared/protocols/siteMovie';
import { siteMovieToSyncEntity } from '../../apps/extension/src/features/cloudSync/toSyncEntity';

const ref: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ghv' };

function row(overrides: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  return {
    key: siteMovieKey(ref),
    schemaVersion: 2,
    ref,
    status: 'viewed',
    updatedAt: 1700000000000,
    bindingRevision: 3,
    statusChoice: 'seen',
    stateRevision: 9,
    listChoices: { '42': 'keep' },
    isFavorite: true,
    favoritedAt: 1,
    listIds: ['42'],
    title: '标题',
    categories: ['C'],
    tags: [{ id: 't', name: '标签', category: false }],
    userTags: ['u'],
    userNotes: 'n',
    userRating: 8,
    mediaStateOverrides: { positionMs: 1000 },
    sourceType: 'magnet',
    sourceId: 'm1',
    positionMs: 900,
    durationMs: 7200000,
    completed: false,
    actors: [{ name: 'A' }],
    createdAt: 1600000000000,
    ...overrides,
  } as SiteMovieRecord;
}

describe('siteMovieToSyncEntity 工厂', () => {
  it('type/id/payload 全字段透传（payload=整条行对象含 sv2 字段）', () => {
    const source = row();
    const e = siteMovieToSyncEntity(source);
    expect(e).not.toBeNull();
    expect(e!.type).toBe('site_movie');
    expect(e!.id).toBe(siteMovieKey(ref));
    expect(e!.payload).toBe(source); // 不裁剪不 stringify
    expect((e!.payload as SiteMovieRecord).inheritedAt).toBeUndefined();
    expect(e!.updatedAt).toBe(1700000000000);
    expect(e!.revision).toBe(1);
    expect(e!.deletedAt).toBeUndefined();
  });

  it('inheritedAt 继承标记行进 payload（纯行=无 legacyRecordId 仍上实体）', () => {
    const e = siteMovieToSyncEntity(row({ inheritedAt: 123 }));
    expect(e).not.toBeNull();
    expect((e!.payload as SiteMovieRecord).inheritedAt).toBe(123);
  });

  it('updatedAt 回退 createdAt，再回退 now', () => {
    const viaCreated = siteMovieToSyncEntity({ ...row(), updatedAt: 0, createdAt: 5 } as SiteMovieRecord);
    expect(viaCreated!.updatedAt).toBe(5);
    const before = Date.now();
    const viaNow = siteMovieToSyncEntity({ ...row(), updatedAt: 0, createdAt: undefined } as SiteMovieRecord);
    expect(viaNow!.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it('墓碑语义对齐 videoToSyncEntity：行内 deletedAt>0 提升到实体顶层', () => {
    const e = siteMovieToSyncEntity(row({ deletedAt: 55 } as Partial<SiteMovieRecord>));
    expect(e!.deletedAt).toBe(55);
  });

  it('legacyRecordId 行返回 null（继承/BIND 行单一权威=video，防双写双计）', () => {
    expect(siteMovieToSyncEntity(row({ legacyRecordId: 'ABC-1' }))).toBeNull();
    expect(siteMovieToSyncEntity(row({ legacyRecordId: 'ABC-1', inheritedAt: 1 }))).toBeNull();
  });

  it('缺 key 或缺 ref 返回 null', () => {
    expect(siteMovieToSyncEntity({ ...row(), key: '' } as SiteMovieRecord)).toBeNull();
    expect(siteMovieToSyncEntity({ ...row(), ref: undefined } as unknown as SiteMovieRecord)).toBeNull();
  });

  it('id 稳定性：同一 ref 二次上行 key 相同且=siteMovieKey(ref)；siteMovieRefFromKey 回环', () => {
    const a = siteMovieToSyncEntity(row());
    const b = siteMovieToSyncEntity(row({ status: 'want' }));
    expect(a!.id).toBe(b!.id);
    expect(a!.id).toBe(JSON.stringify(['site', 1, 'javbus', 'movie', 'ghv']));
    expect(siteMovieRefFromKey(a!.id)).toEqual(ref);
  });

  it('siteMovieRefFromKey 拒绝非法形状', () => {
    expect(siteMovieRefFromKey('')).toBeNull();
    expect(siteMovieRefFromKey('not-json')).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['site', 1, 'javbus', 'movie']))).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['other', 1, 'javbus', 'movie', 'x']))).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['site', 2, 'javbus', 'movie', 'x']))).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['site', 1, 'javbus', 'actor', 'x']))).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['site', 1, 'JAVBUS', 'movie', 'x']))).toBeNull();
    expect(siteMovieRefFromKey(JSON.stringify(['site', 1, 'javbus', 'movie', '']))).toBeNull();
    expect(siteMovieRefFromKey(123)).toBeNull();
  });

  it('与旧域 video 实体不同 id 空间（canonical JSON key 不是旧库记录 id）', async () => {
    const { videoToSyncEntity } = await import('../../apps/extension/src/features/cloudSync/toSyncEntity');
    const v = videoToSyncEntity({ id: 'ABC-123', status: 'viewed', updatedAt: 1 } as never);
    const s = siteMovieToSyncEntity(row());
    expect(v!.id).not.toBe(s!.id);
    expect(v!.type).toBe('video');
  });
});

describe('site_movie 枚举一致性（契约 1/5）', () => {
  it('SYNC_ENTITY_TYPES / EXTENSION_SYNC_ENTITY_TYPES 均含 site_movie 且适配器覆盖断言不抛', async () => {
    const protocol = await import('@javdb/sync-protocol');
    expect(protocol.SYNC_ENTITY_TYPES).toContain('site_movie');
    const { EXTENSION_SYNC_ENTITY_TYPES, assertExtensionCloudAdapterCoverage } = await import(
      '../../apps/extension/src/features/cloudSync/extensionEntityStore'
    );
    expect(EXTENSION_SYNC_ENTITY_TYPES).toContain('site_movie');
    expect(() => assertExtensionCloudAdapterCoverage()).not.toThrow();
    const matrix = protocol.accountEntityTypesFromMatrix();
    expect(matrix).toContain('site_movie');
    expect(new Set(EXTENSION_SYNC_ENTITY_TYPES)).toEqual(new Set(matrix.concat(['log', 'magnet_push_log'])));
  });
});
