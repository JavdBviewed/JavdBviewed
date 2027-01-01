/**
 * @file visibility.ts
 * @description 115 资料库可见范围：只有 115 已启用且对应根目录已启用的索引条目才参与媒体库展示
 * @module features/drive115/mediaLibrary
 */
import type { Drive115LibraryEntry, Drive115LibraryIndexState } from './types';

/** 115 设置里与片库可见范围有关的字段。 */
interface Drive115LibraryVisibilitySettings {
  enabled?: unknown;
  mediaLibraryRoots?: unknown;
}

function readDrive115LibrarySettings(settings: unknown): Drive115LibraryVisibilitySettings | null {
  if (!settings || typeof settings !== 'object') return null;
  const drive115 = (settings as { drive115?: unknown }).drive115;
  return drive115 && typeof drive115 === 'object' ? drive115 as Drive115LibraryVisibilitySettings : null;
}

/**
 * 当前在媒体库应生效的片库根目录 cid 集合。
 * 115 总开关未开或没有启用根目录时返回空集（媒体库不展示任何 115 索引）。
 */
export function resolveEnabledDrive115LibraryRootCids(settings: unknown): Set<string> {
  const drive115 = readDrive115LibrarySettings(settings);
  if (drive115?.enabled !== true || !Array.isArray(drive115.mediaLibraryRoots)) return new Set();
  const cids = new Set<string>();
  for (const raw of drive115.mediaLibraryRoots) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as { cid?: unknown; enabled?: unknown };
    if (row.enabled === false) continue;
    const cid = String(row.cid ?? '').trim();
    if (cid) cids.add(cid);
  }
  return cids;
}

/** 按启用根目录筛出可见条目；停用根目录的旧索引保留在存储里，重新启用即可恢复显示。 */
export function selectEnabledDrive115LibraryEntries<T extends Pick<Drive115LibraryEntry, 'rootCid'>>(
  entries: readonly T[] | undefined,
  settings: unknown,
): T[] {
  const enabledRoots = resolveEnabledDrive115LibraryRootCids(settings);
  if (enabledRoots.size === 0) return [];
  return (entries ?? []).filter((entry) => enabledRoots.has(String(entry.rootCid ?? '').trim()));
}

/** 媒体库展示用的 115 索引状态；115 总开关关闭或无启用根目录时返回 null。 */
export function selectEnabledDrive115LibraryState(
  state: Drive115LibraryIndexState | null | undefined,
  settings: unknown,
): Drive115LibraryIndexState | null {
  if (!state) return null;
  const enabledRoots = resolveEnabledDrive115LibraryRootCids(settings);
  if (enabledRoots.size === 0) return null;
  return {
    ...state,
    entries: state.entries.filter((entry) => enabledRoots.has(String(entry.rootCid ?? '').trim())),
  };
}
