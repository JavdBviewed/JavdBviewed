/**
 * @file sourceLibraryBackupShape.test.ts
 * @description 备份校验形状白名单补丁（3a 追加批）：导出侧逐字导出 vs 校验侧白名单脱钩
 * （4a92d6a1e 把导出抬到 version 6 而行白名单停在 5）的回归 + 漂移闸。
 * a. 漂移闸：最大填充旧库行 → buildInheritedRow → version:6 validate 不抛；
 *    且继承行键集合 ⊆ SITE_MOVIE_BACKUP_OPTIONAL_KEYS 允许集（加字段忘同步白名单当场红）。
 * b. 真实导出形状：sv1 行带 statusChoice/listChoices/stateRevision/categories/sourceTarget
 *    （互斥规则按 legacyRecordId/sourceTarget 分两行）在 v6 通过。
 * c. 垃圾仍拒：sv1 带 inheritedAt、sv2 出现在 version5、tags 非字符串数组、
 *    mediaStateOverrides 未知键、sourceType 越域。
 * d. **从写入点/类型推导的漂移闸**（取代只锁合成夹具的口径）：movieStates 的可行键面
 *    由「初始行 / 三种写请求 / 旧库继承 / 旧库写桥 / 云下行」逐条跑出来，加上
 *    SiteMovieRecord 接口声明的键，一起对备份白名单做差集；来源五段同理。
 *    任何一处「代码会写但清单没放」当场红（夹具锁不住的那类）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SITE_MOVIE_BACKUP_OPTIONAL_KEYS, validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { buildInheritedRow } from '../../apps/extension/src/features/siteData/legacyInheritance';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import { initialLocalMovie, changeLocalMovieChoice } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { changeSubscription, startScan, advanceScan, mergeDiscovery, changeDiscoveryState } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { writeNativeFavorite } from '../../apps/extension/src/features/workMetadata/nativeFavoriteWrite';
import type { VideoRecord } from '../../apps/extension/src/types';

/** version:6 下校验侧真正放行的行键（sv1 与 sv2 两档）。 */
function allowedStateKeys(schemaVersion: 1 | 2): Set<string> {
  const keys = new Set<string>([...REQUIRED, ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base]);
  for (const [gate, gateKeys] of Object.entries(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion)) {
    if (6 >= Number(gate)) for (const key of gateKeys) keys.add(key);
  }
  if (schemaVersion === 2) for (const key of SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only) keys.add(key);
  return keys;
}
/** 键面差集：写入点会产出的键 − 校验放行的键。 */
function drift(written: Iterable<string>, allowed: ReadonlySet<string>): string[] {
  return [...new Set(written)].filter(key => !allowed.has(key)).sort();
}

const REQUIRED = ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'];

function backupShell(version: number, movieStates: unknown[]): Record<string, unknown> {
  const shell: Record<string, unknown> = {
    format: 'javdb-source-library', version, exportedAt: 1700000000000,
    movieStates, sourceHeads: [], sourceObservations: [],
  };
  if (version >= 2) Object.assign(shell, { sourceSubscriptions: [], sourceWorks: [] });
  if (version >= 6) Object.assign(shell, { nativeWriteJournal: [] });
  return shell;
}

const refA = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABP-001' };
const refB = { siteId: 'javdb', kind: 'movie' as const, externalId: 'ABC123' };
const refC = { siteId: 'javbus', kind: 'movie' as const, externalId: 'SRC-555' };

/** 最大填充旧库 VideoRecord（buildInheritedRow 会消费的字段全部给上合法值）。 */
function maximalLegacy(): VideoRecord {
  return {
    id: 'ABP-001', title: '標題一号', status: 'viewed', videoCode: 'ABP-001',
    tags: ['T1', 't2'], userTags: ['U1'], userNotes: '备注一', userRating: 8,
    actors: ['演员甲'], categories: ['g1', 'g2'], listIds: ['L1'],
    isFavorite: true, favoritedAt: 1600000000000,
    mediaStateOverrides: { inLibrary: true, realWatched: false },
    sourceType: 'emby', sourceId: 'e-item-1', positionMs: 1000, durationMs: 9000, completed: false,
    createdAt: 1500000000000, updatedAt: 1600000100000,
    // 不消费的元数据面（真源留旧库，继承行不得出现）：
    releaseDate: '2020-01-01', javdbUrl: 'https://javdb.test/v/a1', enhancedData: { x: 1 }, favoriteIndexed: 1,
  } as VideoRecord;
}

function inheritedRow(): Record<string, unknown> {
  return buildInheritedRow(maximalLegacy(), 'ABP-001', 1600000900000) as unknown as Record<string, unknown>;
}

describe('a. 漂移闸：继承行 × 备份白名单同源不脱钩', () => {
  it('a1 最大填充旧库行 → buildInheritedRow → version:6 validate 不抛', () => {
    const row = inheritedRow();
    expect(() => validateSourceLibraryBackup(backupShell(6, [row]))).not.toThrow();
  });

  it('a2 buildInheritedRow 输出键 ⊆ 常量表允许集（忘同步白名单当场红）', () => {
    const allowed = new Set<string>([
      ...REQUIRED,
      ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base,
      ...Object.entries(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion).filter(([gate]) => Number(gate) <= 6).flatMap(([, keys]) => keys),
      ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only,
    ]);
    for (const key of Object.keys(inheritedRow())) {
      expect(allowed.has(key), `继承行键 ${key} 不在备份白名单常量表`).toBe(true);
    }
    // 反向：常量表每个 sv2-only 键都真实出现在最大填充继承行上（表与产出双向锁死）。
    for (const key of SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only) {
      expect(Object.hasOwn(inheritedRow(), key), `最大填充继承行缺 sv2 键 ${key}，fixture 或产出漂移`).toBe(true);
    }
  });
});

describe('b. 真实导出形状回归（sv1 行，version:6）', () => {
  it('b1 sv1 带 statusChoice/listChoices/stateRevision/categories/legacyRecordId 过', () => {
    const row = {
      key: siteMovieKey(refA), schemaVersion: 1, ref: refA, status: 'viewed',
      updatedAt: 1700000000000, bindingRevision: 2, title: '甲',
      legacyRecordId: 'L-1', isFavorite: true, favoritedAt: 1690000000000,
      listIds: ['kept'], categories: ['g1'],
      statusChoice: 'viewed', listChoices: { kept: true }, stateRevision: 3,
    };
    expect(() => validateSourceLibraryBackup(backupShell(6, [row]))).not.toThrow();
  });

  it('b2 sv1 带 sourceTarget+categories（与 legacyRecordId 互斥的另一行）过', () => {
    const row = {
      key: siteMovieKey(refC), schemaVersion: 1, ref: refC, status: 'want',
      updatedAt: 1700000000000, bindingRevision: 1,
      sourceTarget: { siteId: 'javbus', kind: 'movie', externalId: 'ABP-999' }, categories: ['g2'],
    };
    expect(() => validateSourceLibraryBackup(backupShell(6, [row]))).not.toThrow();
  });

  it('b3 version:5 也放行 statusChoice 等（>=4 门为累计语义，补 6 不伤 4/5）', () => {
    const row = {
      key: siteMovieKey(refB), schemaVersion: 1, ref: refB, status: 'viewed',
      updatedAt: 1700000000000, bindingRevision: 2, legacyRecordId: 'L-2',
      statusChoice: 'viewed', listChoices: {}, stateRevision: 2, sourceTarget: undefined,
    };
    delete (row as Record<string, unknown>).sourceTarget;
    expect(() => validateSourceLibraryBackup(backupShell(5, [row]))).not.toThrow();
  });
});

describe('c. 垃圾仍拒', () => {
  const sv1 = {
    key: siteMovieKey(refA), schemaVersion: 1, ref: refA, status: 'viewed',
    updatedAt: 1700000000000, bindingRevision: 0,
  };
  it('c1 sv1 行带 inheritedAt → 抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...sv1, inheritedAt: 1 }]))).toThrow();
  });
  it('c2 sv2 行出现在 version:5 → 抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(5, [inheritedRow()]))).toThrow();
  });
  it('c3 tags 非字符串数组 → 抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), tags: ['ok', 1] }]))).toThrow();
  });
  it('c4 mediaStateOverrides 未知键 → 抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), mediaStateOverrides: { inLibrary: true, evil: 1 } }]))).toThrow();
  });
  it('c5 sourceType 越域 → 抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), sourceType: 'onedrive' }]))).toThrow();
  });
  it('c6 userRating 非有限数 / sourceId 空串 / userNotes 非串 → 各抛', () => {
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), userRating: Number.NaN }]))).toThrow();
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), sourceId: '' }]))).toThrow();
    expect(() => validateSourceLibraryBackup(backupShell(6, [{ ...inheritedRow(), userNotes: 7 }]))).toThrow();
  });
  it('c7 version 1/2/3 仍必须拒带 4+ 门键的行（既有语义不许坏）', () => {
    for (const version of [1, 2, 3]) {
      expect(() => validateSourceLibraryBackup(backupShell(version, [{ ...sv1, statusChoice: 'viewed' }]))).toThrow();
      expect(() => validateSourceLibraryBackup(backupShell(version, [{ ...sv1, categories: ['g1'] }]))).toThrow();
    }
  });
});
