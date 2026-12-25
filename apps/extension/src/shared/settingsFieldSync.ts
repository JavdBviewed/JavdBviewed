/**
 * @file settingsFieldSync.ts
 * @description settings 顶层字段的同步时间戳与冲突合并
 * @module shared
 *
 * 背景：settings 在一朵云上只有一个 storage_item/settings 实体，云端按顶层字段
 * 整段采用「收到的那份」；一台还没拉到新值的设备只改了自己的另一个设置项，
 * 也会把整包里的旧 WebDAV 等字段一起推上去，覆盖其他设备刚改的新值。
 * 这里给每个顶层设置字段记录本机最后修改时间，随 settings 一起同步：
 * - 本地保存：只给真正变化的顶层字段打时间戳；若调用方基于旧快照回写，保留存储里的较新字段；
 * - 云端拉取：逐字段比较两侧时间戳，较新的一方胜出，较旧但被推上云的本地字段会被重新入队修复。
 * emby / drive115 / routes 继续走各自已有的专用合并，不参与这里的字段时间戳。
 */
import { mergeDrive115SessionForPull } from './drive115SessionSync';
import { mergeEmbyMediaServersForPull } from './embyMediaServerSync';
import { mergeJavdbRoutesForPull } from './javdbRouteSync';

/** 随 settings 同步的字段修改时间表（Unix 毫秒，顶层字段名 -> 时间戳） */
export const SETTINGS_FIELD_STAMPS_KEY = '__syncFieldUpdatedAt';

const SPECIAL_SETTINGS_KEYS : ReadonlySet<string> = new Set([
  'emby',
  'drive115',
  'routes',
  SETTINGS_FIELD_STAMPS_KEY,
]);

/**
 * 同步过程自己写的运行记录（WebDAV 备份时间、已知设备、上次上传 id 等）。
 * 它们由后台同步随时刷新，不代表用户改了配置；若拿来判定字段变化，会把带着旧配置的
 * 整节标记成刚修改并压过其他设备刚改的配置。时间戳只认真实配置内容的变化。
 */
const BOOKKEEPING_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'lastSync',
  'clientId',
  'browserName',
  'clientInstalledAt',
  'deviceLabel',
  'clientLastSeenAt',
  'clientLastSyncAt',
  'clientLastSyncStatus',
  'clientLastUploadId',
  'knownDevices',
]);

type PlainRecord = Record<string, unknown>;

function asPlainRecord(value: unknown): PlainRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as PlainRecord)
    : null;
}

function hasOwn(record: PlainRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as PlainRecord;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right);
}

function stripBookkeeping(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripBookkeeping);
  if (value !== null && typeof value === 'object') {
    const record = value as PlainRecord;
    const cleaned: PlainRecord = {};
    for (const key of Object.keys(record)) {
      if (BOOKKEEPING_SETTINGS_KEYS.has(key)) continue;
      cleaned[key] = stripBookkeeping(record[key]);
    }
    return cleaned;
  }
  return value;
}

/** 忽略同步运行记录后的配置内容是否相同 */
function configValuesEqual(left: unknown, right: unknown): boolean {
  return valuesEqual(stripBookkeeping(left), stripBookkeeping(right));
}

/**
 * 用出厂默认值补齐旧数据缺失的字段后再比较：旧版本存下来的对象没有新版新增的默认子字段，
 * 读取时 getSettings 会把它们补上；这种纯默认补齐不是用户编辑，不能把整节标成刚修改。
 * 数组与已有非对象值一律保留原值，不拿默认值覆盖用户数据。
 */
function fillMissingDefaults(defaults: unknown, current: unknown): unknown {
  if (current === undefined) return defaults;
  const defaultRecord = asPlainRecord(defaults);
  const currentRecord = asPlainRecord(current);
  if (!defaultRecord || !currentRecord) return current;
  const out: PlainRecord = { ...currentRecord };
  for (const key of Object.keys(defaultRecord)) {
    out[key] = hasOwn(currentRecord, key)
      ? fillMissingDefaults(defaultRecord[key], currentRecord[key])
      : defaultRecord[key];
  }
  return out;
}

function normalizeStampMap(raw: unknown): Record<string, number> {
  const record = asPlainRecord(raw);
  const stamps: Record<string, number> = {};
  if (!record) return stamps;
  for (const [key, value] of Object.entries(record)) {
    if (SPECIAL_SETTINGS_KEYS.has(key)) continue;
    const stamp = Number(value);
    if (Number.isFinite(stamp) && stamp > 0) stamps[key] = stamp;
  }
  return stamps;
}

/** 读取 settings 值上挂的字段修改时间表（缺失/损坏时返回空表） */
export function readSettingsFieldStamps(settingsValue: unknown): Record<string, number> {
  const record = asPlainRecord(settingsValue);
  if (!record) return {};
  return normalizeStampMap(record[SETTINGS_FIELD_STAMPS_KEY]);
}

/** 合并两张字段时间表，同名键取较大时间戳 */
export function mergeSettingsFieldStamps(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const source of [left, right]) {
    for (const [key, value] of Object.entries(source)) {
      if (SPECIAL_SETTINGS_KEYS.has(key)) continue;
      const stamp = Number(value);
      if (!Number.isFinite(stamp) || stamp <= 0) continue;
      const current = merged[key] ?? 0;
      if (stamp > current) merged[key] = stamp;
    }
  }
  return merged;
}

/** 用于删除/整实体保护：取本机字段修改时间表里的最大时间戳 */
export function latestSettingsFieldStamp(settingsValue: unknown): number {
  const stamps = readSettingsFieldStamps(settingsValue);
  let latest = 0;
  for (const stamp of Object.values(stamps)) {
    if (stamp > latest) latest = stamp;
  }
  return latest;
}

function collectTopLevelKeys(left: PlainRecord, right: PlainRecord): string[] {
  const keys = new Set<string>([...Object.keys(left), ...Object.keys(right)]);
  // 顶层记账字段（lastSync / knownDevices / client*）与嵌在 webdav 里的同名记账字段一样，
  // 不属于用户配置：既不参与冲突裁决，也不打时间戳，更不能触发「本机有未推送改动」。
  return [...keys]
    .filter((key) => !SPECIAL_SETTINGS_KEYS.has(key) && !BOOKKEEPING_SETTINGS_KEYS.has(key))
    .sort();
}

export type SettingsStampSaveReport = {
  /** 本次真正写入新时间戳的顶层字段 */
  stampedKeys: string[];
  /** 调用方拿着旧快照、被存储中更晚版本挡下的字段 */
  protectedStaleKeys: string[];
};

export type SettingsStampSaveResult<T> = {
  value: T;
  report: SettingsStampSaveReport;
};

/**
 * 本地保存前处理 settings：
 * - 调用方带字段时间表（=从 getSettings 读出的完整设置）且某字段时间戳早于存储里的
 *   当前时间戳时，说明调用方的该字段是旧快照，保留存储里的较新值，不被它覆盖；
 * - 只给真正变化的顶层字段写入新的单调时间戳（Unix 毫秒）。
 * 调用方不带时间表时保持原写入内容，仅补上变化字段的时间戳。
 * knownDefaults 给出时，只有等于默认值的「补齐字段」不算编辑；恢复备份时本地原本
 * 不存在的非默认字段也会正常打戳，避免刚恢复就被旧云端快照盖回。
 */
export function stampLocalSettingsChangeDetailed<T>(
  previousValue: unknown,
  nextValue: T,
  now: number = Date.now(),
  knownDefaults?: Readonly<Record<string, unknown>>,
): SettingsStampSaveResult<T> {
  const nextRecord = asPlainRecord(nextValue);
  if (!nextRecord) return { value: nextValue, report: { stampedKeys: [], protectedStaleKeys: [] } };
  const previousRecord = asPlainRecord(previousValue) ?? {};
  const previousStamps = readSettingsFieldStamps(previousRecord);
  const callerHasStamps = hasOwn(nextRecord, SETTINGS_FIELD_STAMPS_KEY);
  const callerStamps = readSettingsFieldStamps(nextRecord);
  const mergedStamps = mergeSettingsFieldStamps(previousStamps, callerStamps);
  // 原地写回：调用方（如设置页缓存快照）持有的对象引用与落盘结果保持同一份
  const result: PlainRecord = nextRecord;
  const protectedStaleKeys: string[] = [];

  if (callerHasStamps) {
    for (const key of collectTopLevelKeys(previousRecord, result)) {
      const previousStamp = previousStamps[key] ?? 0;
      const callerStamp = callerStamps[key] ?? 0;
      if (previousStamp <= callerStamp) continue;
      const existedBefore = hasOwn(previousRecord, key);
      const existsInCaller = hasOwn(result, key);
      const callerValueDiffers = existedBefore !== existsInCaller
        || (existedBefore && !configValuesEqual(previousRecord[key], result[key]));
      // 调用方尚未看到存储里的更晚修改：该字段沿用存储值（含远端刚拉到的较新值）
      if (hasOwn(previousRecord, key)) result[key] = previousRecord[key];
      else delete result[key];
      if (callerValueDiffers) protectedStaleKeys.push(key);
    }
  }

  const changedKeys: string[] = [];
  for (const key of collectTopLevelKeys(previousRecord, result)) {
    const existedBefore = hasOwn(previousRecord, key);
    const existsNow = hasOwn(result, key);
    const previousForCompare = knownDefaults
      ? fillMissingDefaults(knownDefaults[key], previousRecord[key])
      : previousRecord[key];
    const nextForCompare = knownDefaults
      ? fillMissingDefaults(knownDefaults[key], result[key])
      : result[key];
    if (!existedBefore || !existsNow || !configValuesEqual(previousForCompare, nextForCompare)) {
      changedKeys.push(key);
    }
  }
  const hadPreviousConfig = Object.keys(previousRecord).some((key) => !SPECIAL_SETTINGS_KEYS.has(key));
  const stampNow = Number.isFinite(now) ? Math.trunc(now) : Date.now();
  const stampedKeys: string[] = [];
  for (const key of changedKeys) {
    // 已有本地设置时，只给「原来就存在的字段」打时间戳：保存时被 getSettings 补进来的
    // 默认值不算用户编辑，不能抢走其他设备对同名字段的较新修改。
    // 调用方给出默认值表后，仅跳过与默认值相同的补齐；备份恢复的新字段照常打戳。
    if (hadPreviousConfig && !hasOwn(previousRecord, key)) {
      if (!knownDefaults) continue;
      if (hasOwn(knownDefaults as PlainRecord, key) && valuesEqual(result[key], knownDefaults[key])) continue;
    }
    mergedStamps[key] = Math.max(
      stampNow,
      (previousStamps[key] ?? 0) + 1,
      (callerStamps[key] ?? 0) + 1,
    );
    stampedKeys.push(key);
  }

  if (Object.keys(mergedStamps).length > 0) {
    result[SETTINGS_FIELD_STAMPS_KEY] = mergedStamps;
  } else {
    delete result[SETTINGS_FIELD_STAMPS_KEY];
  }
  return { value: result as T, report: { stampedKeys, protectedStaleKeys } };
}

/** 本地保存前处理 settings，只返回落盘值（详细报告走 stampLocalSettingsChangeDetailed）。 */
export function stampLocalSettingsChange<T>(
  previousValue: unknown,
  nextValue: T,
  now: number = Date.now(),
  knownDefaults?: Readonly<Record<string, unknown>>,
): T {
  return stampLocalSettingsChangeDetailed(previousValue, nextValue, now, knownDefaults).value;
}

export type SettingsFieldDecisionReason =
  | 'pending-local'
  | 'pending-local-new-remote-field'
  | 'pending-local-stamp-over-unstamped-remote'
  | 'local-stamp-newer'
  | 'remote-stamp-newer'
  | 'local-stamp-tie'
  | 'local-stamp-vs-remote-updated-at'
  | 'remote-entity-time-newer'
  | 'remote-stamp-only'
  | 'remote-legacy-wins';

export type SettingsFieldDecision = {
  field: string;
  winner: 'local' | 'remote';
  reason: SettingsFieldDecisionReason;
  localStamp: number;
  remoteStamp: number;
};

export type SettingsFieldMergeResult = {
  /** 合并后的 settings 值 */
  value: unknown;
  /** 本机字段较新而被保留、且与远端内容不同的字段名（供重新入队修复云端） */
  localWinsKeys: string[];
  /** 本次实际采用了远端值/远端删除、且与本机原值不同的字段名（供日志追溯） */
  remoteAppliedKeys: string[];
  /** 仅包含两侧确实不同、需要裁决的字段；只带字段名与时间戳，不携带设置值 */
  fieldDecisions: SettingsFieldDecision[];
};

/**
 * 云同步拉取 settings 时的顶层字段合并：
 * - emby / drive115 / routes 仍走既有专用合并；
 * - 其它顶层字段：两侧都有时间戳时取时间戳较新的一方（平手但值不同取本机）；
 *   远端没有该字段时间戳（旧版客户端/云端脚本写入）时用实体 updatedAt 兜底；
 * - 字段有时间戳时始终按真实修改时间裁决（本机 pending 只保护「本机带戳且对方无戳」
 *   或两侧都无戳的旧数据）；pending 标记不再把本机无戳旧基线抬成比云端带戳新值更新。
 */
export function mergeSettingsFieldsForPull(
  localValue: unknown,
  remoteValue: unknown,
  protectLocal: boolean,
  remoteUpdatedAt: number = 0,
): SettingsFieldMergeResult {
  const baseValue = mergeJavdbRoutesForPull(
    localValue,
    mergeDrive115SessionForPull(localValue, mergeEmbyMediaServersForPull(localValue, remoteValue)),
  );
  const localRecord = asPlainRecord(localValue);
  const remoteRecord = asPlainRecord(remoteValue);
  const baseRecord = asPlainRecord(baseValue);
  if (!localRecord || !remoteRecord || !baseRecord) {
    return { value: baseValue, localWinsKeys: [], remoteAppliedKeys: [], fieldDecisions: [] };
  }

  const result: PlainRecord = { ...baseRecord };
  const localStamps = readSettingsFieldStamps(localRecord);
  const remoteStamps = readSettingsFieldStamps(remoteRecord);
  const mergedStamps = mergeSettingsFieldStamps(localStamps, remoteStamps);
  const localWinsKeys: string[] = [];
  const remoteAppliedKeys: string[] = [];
  const fieldDecisions: SettingsFieldDecision[] = [];

  for (const key of collectTopLevelKeys(localRecord, remoteRecord)) {
    const hasLocal = hasOwn(localRecord, key);
    const hasRemote = hasOwn(remoteRecord, key);
    const localStamp = localStamps[key] ?? 0;
    const remoteStamp = remoteStamps[key] ?? 0;
    const differs = hasLocal !== hasRemote
      || (hasLocal && hasRemote && !configValuesEqual(localRecord[key], remoteRecord[key]));
    let preferLocal = false;
    let reason: SettingsFieldDecisionReason;
    if (localStamp > 0) {
      if (remoteStamp > 0) {
        if (localStamp > remoteStamp) {
          preferLocal = true;
          reason = 'local-stamp-newer';
        } else if (localStamp < remoteStamp) {
          reason = 'remote-stamp-newer';
        } else {
          preferLocal = differs;
          reason = 'local-stamp-tie';
        }
      } else if (protectLocal) {
        // 本机有待推送保存且带字段戳，对方是无戳旧包：仍按本机较新配置保留。
        preferLocal = hasLocal;
        reason = 'pending-local-stamp-over-unstamped-remote';
      } else {
        preferLocal = remoteUpdatedAt <= 0 || localStamp >= remoteUpdatedAt;
        reason = preferLocal ? 'local-stamp-vs-remote-updated-at' : 'remote-entity-time-newer';
      }
    } else if (remoteStamp > 0) {
      // 本机字段没有修改戳（旧版本留下的基线），云端有明确修改戳：云端较新，即使本机有 pending 标记也采用云端。
      reason = 'remote-stamp-only';
    } else if (protectLocal) {
      // 两侧都没有字段戳的旧数据：维持旧的粗粒度保护，本机已有字段优先。
      preferLocal = hasLocal;
      reason = hasLocal ? 'pending-local' : 'pending-local-new-remote-field';
    } else {
      reason = 'remote-legacy-wins';
    }

    if (preferLocal) {
      if (hasLocal) result[key] = localRecord[key];
      else delete result[key];
      if (differs) {
        localWinsKeys.push(key);
        fieldDecisions.push({ field: key, winner: 'local', reason, localStamp, remoteStamp });
      }
    } else if (!hasRemote) {
      delete result[key];
      if (differs) {
        remoteAppliedKeys.push(key);
        fieldDecisions.push({ field: key, winner: 'remote', reason, localStamp, remoteStamp });
      }
    } else if (differs) {
      remoteAppliedKeys.push(key);
      fieldDecisions.push({ field: key, winner: 'remote', reason, localStamp, remoteStamp });
    }
  }

  if (Object.keys(mergedStamps).length > 0) {
    result[SETTINGS_FIELD_STAMPS_KEY] = mergedStamps;
  } else {
    delete result[SETTINGS_FIELD_STAMPS_KEY];
  }
  return { value: result, localWinsKeys, remoteAppliedKeys, fieldDecisions };
}
