/**
 * @file chromePendingStore.ts
 * @description 待推送变更队列（本机 local-only）
 * @module features/cloudSync
 */
import type { SyncEntity } from '@javdb/sync-protocol';
import { CLOUD_SESSION_STORAGE_KEY } from './chromeTokenStore';
import { CLOUD_SETTINGS_STORAGE_KEY } from './cloudSettingsStorage';
import { readCloudCursors } from './chromeCursorStore';
import { recordLogCenter } from '../../platform/logging/logCenter';

export const CLOUD_PENDING_STORAGE_KEY = 'cloud_sync_pending_v1';
export const CLOUD_PENDING_DELTA_STORAGE_KEY = 'cloud_sync_pending_delta_v1';

let pendingMutationQueue: Promise<void> = Promise.resolve();

const UNSYNCABLE_LOG_TYPES = new Set(['log', 'magnet_push_log']);

function entityKey(type: string, id: string): string {
  return `${type}\0${id}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, nextValue]) => `${JSON.stringify(key)}:${stableStringify(nextValue)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

async function readPendingStorage(): Promise<{ base: SyncEntity[]; delta: Record<string, SyncEntity> }> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([CLOUD_PENDING_STORAGE_KEY, CLOUD_PENDING_DELTA_STORAGE_KEY], (res) => {
        const base = res?.[CLOUD_PENDING_STORAGE_KEY];
        const delta = res?.[CLOUD_PENDING_DELTA_STORAGE_KEY];
        resolve({
          base: Array.isArray(base) ? (base as SyncEntity[]) : [],
          delta: delta && typeof delta === 'object' && !Array.isArray(delta)
            ? delta as Record<string, SyncEntity>
            : {},
        });
      });
    } catch {
      resolve({ base: [], delta: {} });
    }
  });
}

async function writePending(values: Record<string, unknown>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    try {
      chrome.storage.local.set(values, () => {
        // 10-18 审计 C2-2（N1）：写失败（如配额超限）诚实上浮，交由 scheduleEnqueue 日志+重试
        const lastError = chrome.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || 'chrome.storage.local.set 失败'));
          return;
        }
        resolve();
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

let cloudPendingSkipCount = 0;

/** 仅测试/诊断读取：不满足推送条件（无会话且无已存凭据）被跳过的入队次数（10-22 首登 base 种子） */
export function getCloudPendingSkipCount(): number {
  return cloudPendingSkipCount;
}

/**
 * 判断当前是否具备 Cloud 推送条件：存在会话，或已保存凭据（baseUrl + accountIdentifier）。
 * 每次入队前直接读 storage，不做任何缓存，避免登录后漏入队；
 * 不满足条件时跳过入队并累计跳队计数（getCloudPendingSkipCount）——
 * 首次登录时 ensureInitialPending 会以本地全量快照 ∪ 当前 delta 重建 base 种子，无数据丢失。
 */
export async function canQueuePending(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([CLOUD_SESSION_STORAGE_KEY, CLOUD_SETTINGS_STORAGE_KEY], (res) => {
        const session = res?.[CLOUD_SESSION_STORAGE_KEY];
        const hasSession =
          !!session && typeof session === 'object' && isNonEmptyString((session as { accessToken?: unknown }).accessToken);

        const settings = res?.[CLOUD_SETTINGS_STORAGE_KEY];
        const hasCredentials =
          !!settings &&
          typeof settings === 'object' &&
          isNonEmptyString((settings as { baseUrl?: unknown }).baseUrl) &&
          isNonEmptyString((settings as { accountIdentifier?: unknown }).accountIdentifier);

        resolve(hasSession || hasCredentials);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * 合并 base 全量快照与 delta 增量（同 key 以 delta 为准），并过滤不可同步类型。
 */
function mergePending(base: SyncEntity[], delta: Record<string, SyncEntity>): SyncEntity[] {
  const map = new Map(base.map((entity) => [entityKey(entity.type, entity.id), entity]));
  for (const entity of Object.values(delta)) {
    map.set(entityKey(entity.type, entity.id), entity);
  }
  return [...map.values()].filter((entity) => !UNSYNCABLE_LOG_TYPES.has(entity.type));
}

function enqueuePendingMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const result = pendingMutationQueue.then(mutation, mutation);
  pendingMutationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * storage 为跨上下文（SW / 页面 / dashboard）唯一权威来源：
 * 每次读/写都在操作开始时重新读取 storage，不使用进程内快照缓存。
 * pending 队列规模小，重读开销可忽略；同进程内由 mutation 队列串行化。
 */
export async function listCloudPending(): Promise<SyncEntity[]> {
  await pendingMutationQueue;
  const pending = await readPendingStorage();
  return mergePending(pending.base, pending.delta);
}

/**
 * 按 type+id 覆盖写入 pending（后者覆盖前者）。
 * 返回 true＝当前已具备上行条件且该批实体的最新版本在 pending 中（含原本已存在同内容的情况）；
 * 返回 false＝没有可同步实体，或因未登录 Cloud 被跳过。
 */
export async function upsertCloudPending(entities: SyncEntity[]): Promise<boolean> {
  const syncableEntities = entities.filter((entity) => !UNSYNCABLE_LOG_TYPES.has(entity.type));
  if (!syncableEntities.length) return false;
  if (!(await canQueuePending())) {
    cloudPendingSkipCount += 1;
    console.warn('[cloudSync] 入队跳过：无 Cloud 会话且无已存凭据（首登由 ensureInitialPending 全量 base 种子兜底）');
    if (syncableEntities.some((entity) => entity.type === 'storage_item' && entity.id === 'settings')) {
      recordLogCenter('WARN', '[SYNC] 无 Cloud 会话，设置变更未进上行队列', {
        skippedCount: cloudPendingSkipCount,
      });
    }
    return false;
  }
  let queued = true;
  await enqueuePendingMutation(async () => {
    const pending = await readPendingStorage();
    const effective = new Map(
      mergePending(pending.base, pending.delta).map((entity) => [entityKey(entity.type, entity.id), entity]),
    );
    const changed = syncableEntities.filter((entity) => {
      const current = effective.get(entityKey(entity.type, entity.id));
      return !current || stableStringify(current) !== stableStringify(entity);
    });
    if (!changed.length) {
      queued = true;
      return;
    }
    const nextDelta: Record<string, SyncEntity> = { ...pending.delta };
    for (const entity of changed) {
      nextDelta[entityKey(entity.type, entity.id)] = entity;
    }
    await writePending({ [CLOUD_PENDING_DELTA_STORAGE_KEY]: nextDelta });
    queued = true;
  });
  return queued;
}

/**
 * 与 upsertCloudPending 相同，但跳过「同内容不重复入队」短路：
 * 供 settings 快照定期重播（openlist-bidir 增量A）使用——即使 pending 里已有
 * 一模一样的实体也强制写入 delta，使下一次 push 一定携带该实体（服务端按内容
 * 幂等合并，重放安全）。凭据门与不可同步类型过滤保持不变。
 */
export async function forceUpsertCloudPending(entities: SyncEntity[]): Promise<void> {
  const syncableEntities = entities.filter((entity) => !UNSYNCABLE_LOG_TYPES.has(entity.type));
  if (!syncableEntities.length) return;
  if (!(await canQueuePending())) {
    cloudPendingSkipCount += 1;
    console.warn('[cloudSync] 重播入队跳过：无 Cloud 会话且无已存凭据');
    return;
  }
  await enqueuePendingMutation(async () => {
    const pending = await readPendingStorage();
    const nextDelta: Record<string, SyncEntity> = { ...pending.delta };
    for (const entity of syncableEntities) {
      nextDelta[entityKey(entity.type, entity.id)] = entity;
    }
    await writePending({ [CLOUD_PENDING_DELTA_STORAGE_KEY]: nextDelta });
  });
}

/**
 * 仅移除服务端已接受（accepted/merged）的 key；
 * 未出现在 keys 中的 delta 条目保留，等待下次同步重推。
 */
export async function clearCloudPending(
  keys: Array<{ type: string; id: string; sent?: SyncEntity }>,
): Promise<void> {
  if (!keys.length) return;
  await enqueuePendingMutation(async () => {
    const pending = await readPendingStorage();
    const acknowledged = new Map(keys.map((k) => [entityKey(k.type, k.id), k]));
    // base 里的同 key 旧版本一律清掉：本次确认的实体（来自 base 或 delta）已经覆盖它。
    const nextBase = pending.base.filter((entity) => !acknowledged.has(entityKey(entity.type, entity.id)));
    const nextDelta: Record<string, SyncEntity> = {};
    for (const [key, entity] of Object.entries(pending.delta)) {
      const ack = acknowledged.get(key) ?? acknowledged.get(entityKey(entity.type, entity.id));
      if (!ack) {
        nextDelta[key] = entity;
        continue;
      }
      // 只删除本次真正推上去的那一版。同步进行中（applyRemote / 事件回调）又写进队列的
      // 新版本（例如拉取合并发现本机字段更新后补入的修复实体）必须保留，不能被确认回执误删。
      if (!ack.sent || stableStringify(entity) === stableStringify(ack.sent)) continue;
      nextDelta[key] = entity;
      if (entity.type === 'storage_item' && entity.id === 'settings') {
        recordLogCenter('INFO', '[SYNC] 推送确认保留同步期间新写入的待上行设置', {
          acknowledgedUpdatedAt: Number(ack.sent.updatedAt) || 0,
          currentUpdatedAt: Number(entity.updatedAt) || 0,
        });
      }
    }
    await writePending({
      [CLOUD_PENDING_STORAGE_KEY]: nextBase,
      [CLOUD_PENDING_DELTA_STORAGE_KEY]: nextDelta,
    });
  });
}

/**
 * 本设备是否已有同步游标（engine 在成功完成 session 后写入）：
 * 有游标 = 已与当前云账号完成过同步，不再是「首次同步」。
 */
export async function hasSyncCursors(): Promise<boolean> {
  // 走 readCloudCursors：归属不符（同地址换库）时按「无游标」处理，
  // 从而重新播种全量快照，而不是拿旧库的 seq 去要求新库。
  try {
    const cursors = await readCloudCursors();
    return Object.keys(cursors).length > 0;
  } catch {
    return false;
  }
}

/**
 * 首次同步：本设备尚无同步游标且本地快照非空时，以「全量快照 ∪ 当前 delta（同键 delta 优先）」
 * 种子化 base，便于首推到空 Cloud。登录动作自身写入的脏键（settings/清理态等）并入 base，
 * 不再因 pending 非空而整批跳过，也不清空 delta 导致脏键丢失。
 * 已完成过同步（有游标）的设备不再重播全量 base：否则 pending 每次同步清空后，
 * 每次静默同步都会整包重推本地状态，陈旧 settings 整 blob 会以 LWW 冲掉其它设备的新变更。
 * 首同步失败（游标未写）时下次同步可重播种子，同内容服务端 merged no-op 保证幂等。
 * opts.force=true（手动「全量兜底」）时跳过游标保护，以本机快照整包对账。
 */
export async function ensureInitialPending(
  snapshot: SyncEntity[],
  opts: { force?: boolean } = {},
): Promise<number> {
  return enqueuePendingMutation(async () => {
    // force=手动全量兜底：即便已有游标也整包播种本地全量快照，由服务端逐实体 LWW 对账
    if (!opts.force && (await hasSyncCursors())) return 0;
    if (!snapshot.length) return 0;
    const pending = await readPendingStorage();
    const merged = mergePending(snapshot, pending.delta);
    if (!merged.length) return 0;
    await writePending({
      [CLOUD_PENDING_STORAGE_KEY]: merged,
      [CLOUD_PENDING_DELTA_STORAGE_KEY]: {},
    });
    return merged.length;
  });
}

/**
 * 镜像来源：JavdBviewed-Cloud/internal/store/patch_overlay.go video 白名单（9-18 行）。
 * 字面六项、顺序固定，云端白名单变更须同步此处（11-05-ext-pending-watched-refresh PRD §4）。
 */
export const CLOUD_OVERLAY_WATCHED_FIELDS = [
  'sourceType',
  'sourceId',
  'positionMs',
  'durationMs',
  'completed',
  'status',
] as const;

/**
 * 纯函数：payload 仅覆盖云端白名单六键；source 某键为 undefined 则保留 pending 原值（不写 null、
 * 不写 undefined 键）；status 必选恒可覆盖，另五个可选。信封字段 id/type/revision/updatedAt/deletedAt
 * 一律取 pending 原值、不 bump updatedAt，其余 payload 字段逐字保留。六键全同时返回原引用，
 * 可被既有 stableStringify 判等短路（不自造归一/深拷贝）。
 */
export function overlayWatchedFieldsOnPending(pendingEntity: SyncEntity, source: Record<string, unknown>): SyncEntity {
  const pendingPayload = (pendingEntity.payload ?? {}) as Record<string, unknown>;
  const nextPayload: Record<string, unknown> = { ...pendingPayload };
  let changed = false;
  for (const field of CLOUD_OVERLAY_WATCHED_FIELDS) {
    const sourceValue = source[field];
    if (sourceValue === undefined) continue;
    if (pendingPayload[field] !== sourceValue) changed = true;
    nextPayload[field] = sourceValue;
  }
  if (!changed) return pendingEntity;
  return { ...pendingEntity, payload: nextPayload };
}

/** 入站 video 仅刷新已存在的 pending 快照，不把入站数据作为新待推送变更入队。 */
export async function refreshCloudPendingWatchedFields(entities: SyncEntity[]): Promise<number> {
  return enqueuePendingMutation(async () => {
    const pending = await readPendingStorage();
    const effective = new Map(
      mergePending(pending.base, pending.delta).map((entity) => [entityKey(entity.type, entity.id), entity]),
    );
    const nextDelta: Record<string, SyncEntity> = { ...pending.delta };
    const changedKeys = new Set<string>();

    for (const entity of entities) {
      if (entity.type !== 'video') continue;
      const key = entityKey(entity.type, entity.id);
      const current = effective.get(key);
      if (!current) continue;

      const inboundPayload = (entity.payload ?? {}) as Record<string, unknown>;
      if (overlayWatchedFieldsOnPending(current, inboundPayload) === current) continue;

      let source = inboundPayload;
      try {
        const { viewedGet } = await import('../../platform/storage/indexedDb');
        const viewed = await viewedGet(entity.id);
        if (viewed) source = viewed as unknown as Record<string, unknown>;
      } catch {
        // 入站批次可能是旧的本地快照，IDB 故障时不能据此覆盖 pending。
        continue;
      }

      const patched = overlayWatchedFieldsOnPending(current, source);
      if (stableStringify(patched) === stableStringify(current)) continue;
      nextDelta[key] = patched;
      effective.set(key, patched);
      changedKeys.add(key);
    }

    if (!changedKeys.size) return 0;
    await writePending({ [CLOUD_PENDING_DELTA_STORAGE_KEY]: nextDelta });
    return changedKeys.size;
  });
}
