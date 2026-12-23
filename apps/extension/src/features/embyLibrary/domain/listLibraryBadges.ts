/**
 * @file listLibraryBadges.ts
 * @description 源站列表页影片卡片的 Emby/Jellyfin 入库状态判定（纯函数，无网络与存储读写）
 * @module features/embyLibrary/domain
 */
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry, EmbyServerType } from '../types';
import { findConfiguredLibraryMatches, getConfiguredServerTypes } from './configuredMatches';

/** 列表卡片入库标识的三个状态。 */
export type ListLibraryBadgeState = 'in_library' | 'not_in_library' | 'not_added';

/** 单一服务器类型在列表卡片上的展示模型。 */
export interface ListLibraryBadgeView {
  serverType: EmbyServerType;
  state: ListLibraryBadgeState;
  /** 命中已配置启用服务器的条目；仅 in_library 时非空。 */
  matches: EmbyLibraryIndexEntry[];
}

/** 固定展示顺序：Emby 在前、Jellyfin 在后（与参考图一致）。 */
export const LIST_LIBRARY_SERVER_TYPES: readonly EmbyServerType[] = ['emby', 'jellyfin'];

/**
 * 解析某番号在列表卡片上的入库标识：
 * - not_added：设置里没有该类型「已启用且填了地址」的服务器；
 * - in_library：已配置服务器的索引命中该番号；
 * - not_in_library：已配置该类型服务器，但索引没有命中。
 */
export function resolveListLibraryBadges(
  index: EmbyLibraryIndex | null | undefined,
  videoCode: string,
  servers: unknown,
): ListLibraryBadgeView[] {
  const configuredTypes = getConfiguredServerTypes(servers);
  const matches = findConfiguredLibraryMatches(index, videoCode, servers);

  return LIST_LIBRARY_SERVER_TYPES.map((serverType) => {
    if (!configuredTypes.has(serverType)) {
      return { serverType, state: 'not_added', matches: [] };
    }
    const typedMatches = matches.filter((entry) => entry.serverType === serverType);
    return {
      serverType,
      state: typedMatches.length > 0 ? 'in_library' : 'not_in_library',
      matches: typedMatches,
    };
  });
}
