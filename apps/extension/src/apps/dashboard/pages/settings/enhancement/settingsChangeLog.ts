/**
 * @file settingsChangeLog.ts
 * @description 增强设置页「最近变更」环形日志（本机版，Batch A / P2）。
 *              挂在保存入口：diff 前后 form → 追加 chrome.storage.local 键 settings_change_log_v1，
 *              最多 50 条，同值不记，新条目在前。
 *
 * 同步口径预留（本期不实装跨仓）：entries 的 actor 字段类型预留 'sync' 扩展位——
 * 未来若做跨设备/跨仓同步，同步回写条目 actor:'sync' + originSite，本机手动条目恒为 'local'。
 * 消费端（底栏）本期只显示 actor:'local'。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { getValue, setValue } from '../../../../../utils/storage';
import { ENHANCEMENT_FEATURE_TREE } from './enhancementFeatureTree';

export const SETTINGS_CHANGE_LOG_KEY = 'settings_change_log_v1';
export const SETTINGS_CHANGE_LOG_MAX = 50;

export type SettingsChangeEntry = {
  ts: number;
  /** META 卡名；无法归属的字段为空串（渲染层显示「其他」） */
  cardId: string;
  field: string;
  from: unknown;
  to: unknown;
  /** 本机手动变更恒为 local；'sync' 为跨端同步预留口径（本期不产生） */
  actor: 'local';
};

/** 跨端同步预留类型（不实装，仅口径占位） */
export type SyncedSettingsChangeEntry = SettingsChangeEntry & { actor: 'sync'; originSite: string };

/** field → 卡名索引（masterKey 精确命中；未命中兜底空串） */
const FIELD_CARD_INDEX: Record<string, string> = {};
for (const node of ENHANCEMENT_FEATURE_TREE) {
  if (node.masterKey) FIELD_CARD_INDEX[node.masterKey] = node.title;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
  } catch {
    return false;
  }
}

export type SettingsChangeDiff = {
  field: string;
  from: unknown;
  to: unknown;
  cardId: string;
};

/** diff 两版 form：值真正变化才产出（含新增/删除键）；顺序稳定（按字段名字典序） */
export function diffSettingsChanges(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): SettingsChangeDiff[] {
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})]);
  const diffs: SettingsChangeDiff[] = [];
  for (const field of Array.from(keys).sort()) {
    const from = prev?.[field];
    const to = next?.[field];
    if (jsonEqual(from, to)) continue;
    diffs.push({ field, from, to, cardId: FIELD_CARD_INDEX[field] || '' });
  }
  return diffs;
}

function sanitizeEntries(raw: unknown): SettingsChangeEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is SettingsChangeEntry =>
      !!e &&
      typeof e === 'object' &&
      typeof (e as SettingsChangeEntry).ts === 'number' &&
      typeof (e as SettingsChangeEntry).field === 'string',
  );
}

export async function readSettingsChangeLog(): Promise<SettingsChangeEntry[]> {
  const raw = await getValue<unknown>(SETTINGS_CHANGE_LOG_KEY, []);
  return sanitizeEntries(raw);
}

/**
 * 追加一条批次（同一次保存的多个字段共享同一 ts）。
 * 返回本次新增条目；同值（diff 为空）不读写盘，返回 []。
 */
export async function appendSettingsChangeLog(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  options: { now?: number } = {},
): Promise<SettingsChangeEntry[]> {
  const diffs = diffSettingsChanges(prev, next);
  if (diffs.length === 0) return [];
  const ts = options.now ?? Date.now();
  const fresh: SettingsChangeEntry[] = diffs.map((d) => ({ ...d, ts, actor: 'local' }));
  const existing = await readSettingsChangeLog();
  const merged = fresh.concat(existing).slice(0, SETTINGS_CHANGE_LOG_MAX);
  await setValue(SETTINGS_CHANGE_LOG_KEY, merged);
  return fresh;
}

export async function clearSettingsChangeLog(): Promise<void> {
  await setValue(SETTINGS_CHANGE_LOG_KEY, []);
}
