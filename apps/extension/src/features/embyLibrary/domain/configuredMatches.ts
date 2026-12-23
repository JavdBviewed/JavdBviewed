/**
 * @file configuredMatches.ts
 * @description 已配置启用服务器过滤的媒体库索引匹配（徽章与列表隐藏共用，避免双份漂移）
 * @module features/embyLibrary/domain
 *
 * 2026-09-30（09-30-media-library-hide-filter）：原 embyLibrary/content/statusBadges.ts
 * 私有 getConfiguredServerKeys/getConfiguredMatches 抽成共享纯函数导出——
 * 「隐藏媒体库已入库影片」开关与徽章判定共用同一口径（条目必须属于已配置且启用的服务器）。
 *
 * 2026-12-04（缺陷②）：服务器比较统一走 `serverKeyOf`（协议 + host 大小写不敏感、
 * 忽略尾斜杠）。此前配置写 `https://Media.Example` 而索引条目存另一种大小写时，
 * 这里过滤成空集合，「已入库」「真实已看」两个维度整条不出牌，界面无任何提示。
 */
import { findLibraryMatches } from './libraryIndex';
import { serverKeyOf } from './serverIdentity';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry, EmbyServerType } from '../types';

/**
 * 已配置且启用的服务器键集合：`{emby|jellyfin}:{归一化 URL}`（与条目侧同一函数）。
 * 与徽章口径一致：enabled!==false 且有 url 才参与匹配。
 */
export function getConfiguredServerKeys(servers: unknown): Set<string> {
  if (!Array.isArray(servers)) return new Set();

  const keys = new Set<string>();
  for (const server of servers as Array<Record<string, unknown> | null | undefined>) {
    if (!server || server.enabled === false || !server.url) continue;
    const type = server.type === 'jellyfin' ? 'jellyfin' : 'emby';
    keys.add(serverKeyOf(type, String(server.url)));
  }
  return keys;
}

/**
 * 已配置且启用的服务器类型集合（只按配置判断，不碰索引）。
 * 源站列表卡片用它区分「未添加」（该类型一台服务器都没配）与「未入库」（配了但索引没命中）。
 */
export function getConfiguredServerTypes(servers: unknown): Set<EmbyServerType> {
  const types = new Set<EmbyServerType>();
  if (!Array.isArray(servers)) return types;

  for (const server of servers as Array<Record<string, unknown> | null | undefined>) {
    if (!server || server.enabled === false || !server.url) continue;
    types.add(server.type === 'jellyfin' ? 'jellyfin' : 'emby');
  }
  return types;
}

/** 索引条目属于哪台服务器（与配置集合同一键形态，供投影/历史复用，避免再各写一份）。 */
export function getConfiguredEntryKey(entry: Pick<EmbyLibraryIndexEntry, 'serverType' | 'serverUrl'>): string {
  return serverKeyOf(entry.serverType, entry.serverUrl);
}

/** 条目是否落在「已配置且启用」的服务器集合里。 */
export function isEntryOnConfiguredServer(
  entry: Pick<EmbyLibraryIndexEntry, 'serverType' | 'serverUrl'>,
  configuredServerKeys: ReadonlySet<string>,
): boolean {
  return configuredServerKeys.has(getConfiguredEntryKey(entry));
}

/**
 * 某番号的索引条目中，属于已配置启用服务器的匹配集合。
 * 无已配置服务器 / 无索引 / 番号取不到 → 空数组（零命中零误隐）。
 */
export function findConfiguredLibraryMatches(
  index: EmbyLibraryIndex | null | undefined,
  videoCode: string,
  servers: unknown,
): EmbyLibraryIndexEntry[] {
  const configuredServerKeys = getConfiguredServerKeys(servers);
  if (configuredServerKeys.size === 0) return [];

  return findLibraryMatches(index, videoCode).filter((entry) => isEntryOnConfiguredServer(entry, configuredServerKeys));
}
