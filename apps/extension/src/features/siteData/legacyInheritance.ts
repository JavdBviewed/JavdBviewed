/**
 * @file legacyInheritance.ts
 * @description 逻辑合并第3批 3a：旧库 javdb_v1.viewedRecords 存量一次性继承进新库
 * movieStates（schemaVersion=2 继承行）。仅补洞不覆写；绕 siteDataWriteHook 直写 IDB
 * （逐行上云洪峰由事后人工重置 siteDataBackfillState_v1 重跑回填器补账，见设计稿）。
 * 断点态存 chrome.storage.local：jdb.legacyInheritState_v1；
 * kill-switch：jdb.legacyInheritDisabled === '1' → 关闭态零写入、零标记、不改断点态。
 * 纯本地动作：不依赖登录态/streamId/session。骨架移植自 localBackupBackfill.ts
 * （游标分批 / 每批落盘 / inFlight 复用 / done 零副作用）。
 *
 * 留在旧库为真源、明确不继承的字段（继承行不复制，旧库继续演进）：
 * - deletedAt：墓碑不继承（删除态由 legacyWriteBridge 以「删行」表达，新库无墓碑形状）；
 * - media: 前缀别名键行：无站点番号，整行跳过；
 * - 元数据面：releaseDate/javdbUrl/javdbImage/coverImage/director(Url)/maker(Url)/
 *   publisher(Url)/series(Url)/genres/rating/ratingCount/wantToWatchCount/watchedCount/
 *   duration/notes/manuallyEditedFields/favoriteIndexed/enhancedData —— 属旧库抓取/派生态；
 * - 二级索引 viewedByTag/viewedByList 关联（派生集合，非行内数据）；
 * - 新域专有概念 statusChoice/stateRevision/listChoices/sourceTarget（旧库无对应值，留空）。
 *
 * 不变式：processed = inherited + skippedExists + skippedTombstone + skippedMediaAlias + skippedInvalid。
 */
import { initDB } from '../../platform/storage/indexedDbConnection';
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
import { SITE_MOVIE_STATUSES, siteMovieKey, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { VideoRecord, VideoRecordSourceWire, VideoStatus } from '../../types';

/** 编译期总闸（紧急停发用）；运行时闸见 LEGACY_INHERIT_DISABLE_STORAGE_KEY。 */
export const LEGACY_INHERIT_ENABLED = true;
/** 运行时 kill-switch（chrome.storage.local，SW 侧无 localStorage 可用；勿复用读批的 jdb.unifiedReadDisabled）。 */
export const LEGACY_INHERIT_DISABLE_STORAGE_KEY = 'jdb.legacyInheritDisabled';
/** 断点态存储键。 */
export const LEGACY_INHERIT_STATE_KEY = 'jdb.legacyInheritState_v1';
/** 每批行数（先例 platform/storage/migrations.ts migrateViewedBatch BATCH=500）。 */
const DEFAULT_BATCH_SIZE = 500;
/** 旧库番号在新域的站点命名空间（旧库数据源即 JavBus 番号库）。 */
const LEGACY_SITE_ID = 'javbus';
const MEDIA_ALIAS_PREFIX = 'media:';

export interface LegacyInheritState {
  version: 1;
  startedAt: number;
  updatedAt: number;
  /** 游标检查点：上一批末行的旧库主键（opaque 字符串；null=从头扫）。 */
  lastKey: string | null;
  processed: number;
  inherited: number;
  skippedExists: number;
  skippedTombstone: number;
  skippedMediaAlias: number;
  skippedInvalid: number;
  done: boolean;
  finishedAt: number | null;
  error?: string;
}

export interface LegacyInheritCounts {
  processed: number;
  inherited: number;
  skippedExists: number;
  skippedTombstone: number;
  skippedMediaAlias: number;
  skippedInvalid: number;
}

export type LegacyInheritRunResult =
  | { status: 'disabled' }
  | { status: 'already-done' }
  | { status: 'done'; run: LegacyInheritCounts; total: LegacyInheritCounts };

export interface LegacyInheritDeps {
  batchSize?: number;
  yieldToEventLoop?: () => Promise<void>;
}

function countsOf(s: LegacyInheritState): LegacyInheritCounts {
  return {
    processed: s.processed, inherited: s.inherited, skippedExists: s.skippedExists,
    skippedTombstone: s.skippedTombstone, skippedMediaAlias: s.skippedMediaAlias, skippedInvalid: s.skippedInvalid,
  };
}

async function readState(): Promise<LegacyInheritState | null> {
  const raw = await chrome.storage.local.get(LEGACY_INHERIT_STATE_KEY);
  const value = raw?.[LEGACY_INHERIT_STATE_KEY] as LegacyInheritState | undefined;
  if (!value || typeof value !== 'object' || typeof value.startedAt !== 'number') return null;
  return value;
}

async function writeState(state: LegacyInheritState): Promise<void> {
  await chrome.storage.local.set({ [LEGACY_INHERIT_STATE_KEY]: state });
}

/** 运行时 kill-switch：仅当显式写入字符串 '1' 时关闭（读失败按未关闭处理，宁跑不误关）。 */
async function isDisabled(): Promise<boolean> {
  try {
    const raw = await chrome.storage.local.get(LEGACY_INHERIT_DISABLE_STORAGE_KEY);
    return raw?.[LEGACY_INHERIT_DISABLE_STORAGE_KEY] === '1';
  } catch {
    return false;
  }
}

function freshState(now: number): LegacyInheritState {
  return {
    version: 1, startedAt: now, updatedAt: now, lastKey: null,
    processed: 0, inherited: 0, skippedExists: 0, skippedTombstone: 0,
    skippedMediaAlias: 0, skippedInvalid: 0, done: false, finishedAt: null,
  };
}

function stringsArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string') ? [...(value as string[])] : undefined;
}

/** 类别是集合语义；旧库允许重复值，继承到新库时保留首次出现顺序并折叠重复项。 */
function uniqueStringsArray(value: unknown): string[] | undefined {
  const items = stringsArray(value);
  return items ? [...new Set(items)] : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 旧库行 → 继承行（schemaVersion=2）。updatedAt 沿用旧库原值（读并库「新者胜」零回归的硬指标）。 */
export function buildInheritedRow(legacy: VideoRecord, legacyId: string, now: number): SiteMovieRecord {
  const statuses = SITE_MOVIE_STATUSES as readonly string[];
  const status = statuses.includes(String(legacy.status)) ? legacy.status : 'untracked';
  const title = (typeof legacy.title === 'string' && legacy.title.trim() ? legacy.title.trim() : undefined)
    ?? (typeof legacy.videoCode === 'string' && legacy.videoCode.trim() ? legacy.videoCode.trim() : undefined);
  const overrides = legacy.mediaStateOverrides;
  const categories = uniqueStringsArray(legacy.categories);
  const sourceTypes: readonly string[] = ['emby', 'jellyfin', 'm115drive'];
  return {
    key: siteMovieKey({ siteId: LEGACY_SITE_ID, kind: 'movie', externalId: legacyId }),
    schemaVersion: 2,
    ref: { siteId: LEGACY_SITE_ID, kind: 'movie', externalId: legacyId },
    status: status as VideoStatus,
    updatedAt: finiteNumber(legacy.updatedAt) ?? 0,
    bindingRevision: 0,
    legacyRecordId: legacyId,
    inheritedAt: now,
    ...(title !== undefined ? { title } : {}),
    ...(typeof legacy.isFavorite === 'boolean' ? { isFavorite: legacy.isFavorite } : {}),
    ...(finiteNumber(legacy.favoritedAt) !== undefined ? { favoritedAt: legacy.favoritedAt as number } : {}),
    ...(stringsArray(legacy.listIds) !== undefined ? { listIds: stringsArray(legacy.listIds) } : {}),
    ...(categories !== undefined ? { categories } : {}),
    ...(stringsArray(legacy.actors) !== undefined ? { actors: stringsArray(legacy.actors) } : {}),
    ...(stringsArray(legacy.tags) !== undefined ? { tags: stringsArray(legacy.tags) } : {}),
    ...(stringsArray(legacy.userTags) !== undefined ? { userTags: stringsArray(legacy.userTags) } : {}),
    ...(typeof legacy.userNotes === 'string' && legacy.userNotes.length > 0 ? { userNotes: legacy.userNotes } : {}),
    ...(finiteNumber(legacy.userRating) !== undefined ? { userRating: legacy.userRating as number } : {}),
    ...(overrides && typeof overrides === 'object'
      ? {
          mediaStateOverrides: {
            ...(typeof overrides.inLibrary === 'boolean' ? { inLibrary: overrides.inLibrary } : {}),
            ...(typeof overrides.realWatched === 'boolean' ? { realWatched: overrides.realWatched } : {}),
          },
        }
      : {}),
    ...(typeof legacy.sourceType === 'string' && sourceTypes.includes(legacy.sourceType)
      ? { sourceType: legacy.sourceType as VideoRecordSourceWire }
      : {}),
    ...(typeof legacy.sourceId === 'string' && legacy.sourceId.length > 0 ? { sourceId: legacy.sourceId } : {}),
    ...(finiteNumber(legacy.positionMs) !== undefined ? { positionMs: legacy.positionMs as number } : {}),
    ...(finiteNumber(legacy.durationMs) !== undefined ? { durationMs: legacy.durationMs as number } : {}),
    ...(typeof legacy.completed === 'boolean' ? { completed: legacy.completed } : {}),
    ...(finiteNumber(legacy.createdAt) !== undefined ? { createdAt: legacy.createdAt as number } : {}),
  };
}

interface LegacyScanRow { key: string; value: Record<string, unknown> | undefined }

/** 游标分批扫旧库（骨架=localBackupBackfill.scanBatch）；after 为 opaque 检查点。 */
async function scanLegacyBatch(after: string | null, limit: number): Promise<{ rows: LegacyScanRow[]; ended: boolean }> {
  const db = await initDB();
  const tx = db.transaction('viewedRecords', 'readonly');
  const store = tx.objectStore('viewedRecords');
  const rows: LegacyScanRow[] = [];
  const range = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
  let cursor = await store.openCursor(range as never);
  while (cursor && rows.length < limit) {
    rows.push({ key: String(cursor.key), value: cursor.value as unknown as Record<string, unknown> | undefined });
    cursor = await cursor.continue();
  }
  await tx.done;
  return { rows, ended: !cursor };
}

/**
 * 单行分类处理（仅补洞）：key 已存在 → 不覆写不更新计入 skippedExists；
 * 不存在 → 直写 IDB put（绕 updateSiteMovie 写钩子，防逐行上云洪峰）。
 * 计数只在副作用成功后推进；本行抛错由调用方按「前缀检查点」落盘重投。
 */
async function handleLegacyRow(
  multisite: Awaited<ReturnType<typeof openMultisiteDatabase>>,
  row: LegacyScanRow,
  state: LegacyInheritState,
  now: number,
): Promise<void> {
  const legacy = row.value as (VideoRecord | undefined);
  const legacyId = typeof legacy?.id === 'string' ? legacy.id : '';
  if (!legacy || typeof legacy !== 'object' || legacyId.length === 0 || /[\u0000-\u001f]/.test(legacyId)) {
    state.skippedInvalid += 1;
    state.processed += 1;
    return;
  }
  if (legacyId.startsWith(MEDIA_ALIAS_PREFIX)) {
    state.skippedMediaAlias += 1;
    state.processed += 1;
    return;
  }
  if (legacy.deletedAt !== undefined && legacy.deletedAt !== null) {
    state.skippedTombstone += 1;
    state.processed += 1;
    return;
  }
  const key = siteMovieKey({ siteId: LEGACY_SITE_ID, kind: 'movie', externalId: legacyId });
  const existing = await multisite.get('movieStates', key);
  if (existing) {
    // 仅补洞：已有行（手工/BIND/继承）逐字节不动。
    state.skippedExists += 1;
    state.processed += 1;
    return;
  }
  await multisite.put('movieStates', buildInheritedRow(legacy, legacyId, now));
  state.inherited += 1;
  state.processed += 1;
}

let inFlight: Promise<LegacyInheritRunResult> | null = null;

/** 单实例跑一轮继承（inFlight 复用；done 后零副作用直接返回）。中断抛错并保留前缀断点。 */
export function runLegacyInheritanceOnce(deps: LegacyInheritDeps = {}): Promise<LegacyInheritRunResult> {
  if (inFlight) return inFlight;
  inFlight = doRun(deps).finally(() => { inFlight = null; });
  return inFlight;
}

async function doRun(deps: LegacyInheritDeps): Promise<LegacyInheritRunResult> {
  if (!LEGACY_INHERIT_ENABLED) return { status: 'disabled' };
  if (await isDisabled()) return { status: 'disabled' }; // 关闭态：零写入、零标记、不改断点态
  const stored = await readState();
  if (stored?.done) return { status: 'already-done' };
  const state = stored ?? freshState(Date.now());
  const start = countsOf(state);
  const batchSize = deps.batchSize && deps.batchSize > 0 ? deps.batchSize : DEFAULT_BATCH_SIZE;
  const yieldToEventLoop = deps.yieldToEventLoop ?? ((): Promise<void> => new Promise(resolve => setTimeout(resolve, 0)));
  const multisite = await openMultisiteDatabase();
  try {
    for (;;) {
      const { rows, ended } = await scanLegacyBatch(state.lastKey, batchSize);
      // 前缀检查点：抛错时只回写到「最后成功行」，重投精确重放失败行（put 抛错=未写入）。
      let prefixKey = state.lastKey;
      for (const row of rows) {
        try {
          await handleLegacyRow(multisite, row, state, Date.now());
        } catch (error) {
          state.updatedAt = Date.now();
          state.lastKey = prefixKey;
          state.error = error instanceof Error ? error.message : String(error);
          await writeState(state);
          throw error;
        }
        prefixKey = row.key;
      }
      state.lastKey = ended ? null : (rows.length ? rows[rows.length - 1].key : state.lastKey);
      state.updatedAt = Date.now();
      await writeState(state);
      if (ended) break;
      await yieldToEventLoop();
    }
    state.done = true;
    state.finishedAt = Date.now();
    state.error = undefined;
    state.updatedAt = state.finishedAt;
    await writeState(state);
    const total = countsOf(state);
    const run: LegacyInheritCounts = {
      processed: total.processed - start.processed,
      inherited: total.inherited - start.inherited,
      skippedExists: total.skippedExists - start.skippedExists,
      skippedTombstone: total.skippedTombstone - start.skippedTombstone,
      skippedMediaAlias: total.skippedMediaAlias - start.skippedMediaAlias,
      skippedInvalid: total.skippedInvalid - start.skippedInvalid,
    };
    return { status: 'done', run, total };
  } catch (error) {
    // 批次边界（writeState 自身）失败时断点仍指向上一批末行，重投安全（仅补洞语义保证幂等）。
    throw error;
  }
}

/**
 * 回滚：删且仅删继承行（typeof inheritedAt==='number' 且 bindingRevision===0 双条件与门，
 * 绝不动无 inheritedAt 的手工/派生行或 bindingRevision≥1 的 BIND 行），并清断点标记。
 * 旧库 javdb_v1 零改动。回滚是显式运维动作，不受 kill-switch 门控。
 * 顺序=先行后标记：中途失败时 done 标记仍在，重跑 reset 可继续清剩余行。
 */
export async function resetLegacyInheritance(): Promise<{ deleted: number }> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction('movieStates', 'readwrite');
  const store = tx.objectStore('movieStates');
  let deleted = 0;
  let cursor = await store.openCursor();
  while (cursor) {
    const row = cursor.value as SiteMovieRecord;
    // 删除用 row.key（keyPath 与主键恒等）而非 cursor.key：真库两者相同，假库 cursor.key 为
    // map 级 JSON 串——以数据自身主键为准，两环境语义一致。
    if (typeof row?.inheritedAt === 'number' && Number(row.bindingRevision) === 0) {
      await store.delete(row.key);
      deleted += 1;
    }
    cursor = await cursor.continue();
  }
  await tx.done;
  await chrome.storage.local.remove(LEGACY_INHERIT_STATE_KEY);
  return { deleted };
}

/** 测试/运维观察：读当前断点态（无=从未运行）。 */
export async function getLegacyInheritanceState(): Promise<LegacyInheritState | null> {
  return readState();
}
