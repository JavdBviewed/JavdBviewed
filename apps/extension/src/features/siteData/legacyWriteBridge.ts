/**
 * @file legacyWriteBridge.ts
 * @description 逻辑合并第3批 3a：旧库写点 → 继承行联动桥（关「复活」窗口）。
 * 旧库 viewedDelete/viewedBulkDelete（打墓碑）→ 删除对应继承行（新库无墓碑形状）；
 * 旧库 status/收藏变更（patchExistingViewedRecord）→ 用最新值跟进继承行
 * （updatedAt=now、schemaVersion 保持 2、其余继承字段保留），防读并库让旧值复活。
 *
 * 纪律（=siteDataWriteHook 接线纪律）：fire-and-forget、吞掉一切异常、
 * 绝不影响旧库写的返回值与事务。只作用于「纯继承行」：typeof inheritedAt==='number'
 * 且 bindingRevision===0 双条件与门 —— 手工/派生行（无 inheritedAt）与 BIND 行
 * （bindingRevision≥1）永不触碰；media: 别名键与墓碑行本就未被继承，不联动。
 * 恢复（viewedRestore/viewedBulkRestore）不接线：墓碑→桥已删行；恢复由第2批
 * 读并库（旧库为真源）覆盖，importer 是一次性动作，无需复活继承行。
 */
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
import { SITE_MOVIE_STATUSES, siteMovieKey, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { VideoRecord, VideoStatus } from '../../types';

const LEGACY_SITE_ID = 'javbus';
const MEDIA_ALIAS_PREFIX = 'media:';

function bridgeableLegacyId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && !id.startsWith(MEDIA_ALIAS_PREFIX);
}

function isPureInheritedRow(row: SiteMovieRecord | undefined): row is SiteMovieRecord {
  return !!row && typeof row.inheritedAt === 'number' && Number(row.bindingRevision) === 0;
}

/** 旧库删除（墓碑化）联动：删对应继承行。吞掉一切异常。 */
export async function legacyInheritOnDeleted(legacyIds: string[]): Promise<void> {
  try {
    const keys = Array.from(new Set(legacyIds
      .filter(bridgeableLegacyId)
      .map(id => siteMovieKey({ siteId: LEGACY_SITE_ID, kind: 'movie', externalId: id }))));
    if (!keys.length) return;
    const db = await openMultisiteDatabase();
    const tx = db.transaction('movieStates', 'readwrite');
    const store = tx.objectStore('movieStates');
    for (const key of keys) {
      const row = isPureInheritedRow(await store.get(key));
      if (row) await store.delete(key);
    }
    await tx.done;
  } catch {
    /* 桥接失败绝不影响旧库写；不一致由下次继承/回填收敛（仅补洞语义保证幂等）。 */
  }
}

/** 旧库 status/收藏变更联动：跟进纯继承行。吞掉一切异常。 */
export async function legacyInheritOnPatched(record: VideoRecord): Promise<void> {
  try {
    const id = record?.id;
    if (!bridgeableLegacyId(id)) return;
    const key = siteMovieKey({ siteId: LEGACY_SITE_ID, kind: 'movie', externalId: id });
    const db = await openMultisiteDatabase();
    const tx = db.transaction('movieStates', 'readwrite');
    const store = tx.objectStore('movieStates');
    const row = await store.get(key);
    if (!isPureInheritedRow(row)) {
      await tx.done;
      return;
    }
    const statuses = SITE_MOVIE_STATUSES as readonly string[];
    const next: SiteMovieRecord = {
      ...row,
      ...(statuses.includes(String(record.status)) ? { status: record.status as VideoStatus } : {}),
      ...(typeof record.isFavorite === 'boolean' ? { isFavorite: record.isFavorite } : {}),
      ...(typeof record.favoritedAt === 'number' && Number.isFinite(record.favoritedAt) ? { favoritedAt: record.favoritedAt } : {}),
      schemaVersion: 2,
      updatedAt: Date.now(),
    };
    await store.put(next);
    await tx.done;
  } catch {
    /* 同上：吞掉一切。 */
  }
}
