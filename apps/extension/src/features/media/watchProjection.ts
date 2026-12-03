/**
 * @file watchProjection.ts
 * @description 共享投影：文件在不在库与是否真看完是两件独立的事；
 * 两个维度一律用 `videoCodeLookupKeys` 的同一套番号候选键比较。
 * @module features/media
 */
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../embyLibrary/types';
import { getConfiguredServerKeys, isEntryOnConfiguredServer } from '../embyLibrary/domain/configuredMatches';
import { normalizeVideoCode, videoCodeLookupKeys } from '../embyLibrary/domain/libraryIndex';
import { collectWatchedKeys, evidenceFromLibrary, hasWatchedEvidence, mergeWatchEvidenceStates } from './watchHistory';

/**
 * 本次投影里「属于已配置启用服务器」的索引视图：只过滤，不改写原索引。
 * 服务器键走 `isEntryOnConfiguredServer`（缺陷②：与徽章、来源对账共用同一套大小写不敏感规范化）。
 */
function filterIndexToConfiguredServers(
  index: EmbyLibraryIndex | null | undefined,
  configured: ReadonlySet<string>,
): EmbyLibraryIndex {
  return {
    updatedAt: index?.updatedAt ?? 0,
    entries: Object.fromEntries(Object.entries(index?.entries || {})
      .map(([key, entries]) => [key, entries.filter((entry) => isEntryOnConfiguredServer(entry, configured))])),
    catalog: Object.fromEntries(Object.entries(index?.catalog || {})
      .filter(([, entry]) => isEntryOnConfiguredServer(entry, configured))),
  };
}

/** 索引条目本次是否报告「已看完」（沿用 evidenceFromLibrary 的判定，不另起口径）。 */
function entryHasPlayedFact(entry: Pick<EmbyLibraryIndexEntry, 'userData'>): boolean {
  const userData = entry.userData;
  if (!userData) return false;
  return hasWatchedEvidence({ watched: userData.played, percent: userData.percent });
}

/** 扫描目录条目（catalog 值形态：索引条目 + 后补番号）。 */
type MediaCatalogEntry = NonNullable<EmbyLibraryIndex['catalog']>[string];

/** 目录条目后补的番号；取不到或不像番号 → 空串。 */
function catalogEntryCode(entry: Partial<Pick<MediaCatalogEntry, 'code'>>): string {
  return typeof entry.code === 'string' ? entry.code.trim() : '';
}

/**
 * 证据键展开：每个键同时登记原样大写与 `videoCodeLookupKeys` 的归一形态。
 * 与 `findLibraryMatches` 共用同一份候选键表，所以「真实已看」与「已入库」
 * 不会再因 `ABC123` / `abc-123` / `ABC_123` 的写法不同而各说各话（缺陷①）。
 */
function expandWatchedCodeKeys(keys: ReadonlySet<string>): Set<string> {
  const expanded = new Set<string>();
  for (const key of keys) {
    const raw = String(key || '').trim();
    if (!raw) continue;
    expanded.add(raw.toUpperCase());
    for (const candidate of videoCodeLookupKeys(raw)) expanded.add(candidate);
  }
  return expanded;
}

/**
 * 「真实已看」投影集合：持久播放事实 ∪ 当前索引摘要，保留来源撤销围栏。
 *
 * 返回集合里每个番号都有「原样大写 + 归一键」两种形态，调用方用哪种查都命中；
 * 站点侧 `mediaLibraryHiding` 现有的 `has(videoId.toUpperCase())` 写法行为不变。
 */
export function projectWatchedKeys(
  index: EmbyLibraryIndex | null | undefined,
  servers: unknown,
  evidence: unknown,
): Set<string> {
  const configured = getConfiguredServerKeys(servers);
  const current = filterIndexToConfiguredServers(index, configured);
  // 目录条目按精确来源身份取键：这类键不进持久证据（缺陷④），但必须参与本次合并，
  // 否则历史上记在身份键上的「来源撤销」就没法压住这次扫描的 played。
  const merged = mergeWatchEvidenceStates(evidenceFromLibrary(current, { useCatalogIdentityKeys: true }), evidence);
  const watched = expandWatchedCodeKeys(collectWatchedKeys(merged));

  // 缺陷③的番号维：扫描时认不出番号、后来补录才认出的条目，证据一直记在 `media:<hash>` 键上，
  // 番号记录查不到 → 界面只出「已入库」。这里把「身份键已确认看完」桥接成「番号已看完」；
  // 被撤销围栏压掉的身份键不桥接，所以补认不会绕过用户明确的「来源已撤销」。
  const bridgedKeys = new Map<string, Set<string>>();
  for (const [id, entry] of Object.entries(current.catalog || {})) {
    if (!entryHasPlayedFact(entry)) continue;
    const code = catalogEntryCode(entry);
    if (!code) continue;
    const identity = String(id || '').trim().toUpperCase();
    if (!identity || !watched.has(identity)) continue;
    const canonical = normalizeVideoCode(code) ?? code.toUpperCase();
    const forms = bridgedKeys.get(canonical) ?? new Set<string>();
    for (const candidate of videoCodeLookupKeys(code)) forms.add(candidate);
    bridgedKeys.set(canonical, forms);
  }
  for (const forms of bridgedKeys.values()) {
    for (const key of forms) watched.add(key);
  }

  return watched;
}

/**
 * catalog 的「已入库」键集合：番号维（条目后补的 code）+ 精确来源身份维（`media:<hash>`）。
 *
 * 缺陷③：`hasCatalogPresence` 曾被调用方拿番号来查 catalog，而 catalog 的键是
 * `media:<sha256(type,url,itemId)>`，那条路径恒 false，「已入库」只剩 entries 维。
 * 这里不删这个条件——「按精确来源身份判定未识别番号也已入库」是有测试钉住的设计——
 * 而是把番号维真正建出来。整张 catalog 只遍历一次，供 per-record 循环复用。
 */
export function buildCatalogPresenceKeys(index: EmbyLibraryIndex | null | undefined, servers: unknown): Set<string> {
  const configured = getConfiguredServerKeys(servers);
  if (configured.size === 0) return new Set();

  const keys = new Set<string>();
  for (const [id, entry] of Object.entries(index?.catalog || {})) {
    if (!isEntryOnConfiguredServer(entry, configured)) continue;
    const rawId = String(id || '').trim();
    if (!rawId) continue;
    keys.add(rawId.toUpperCase());
    keys.add(rawId);
    const code = catalogEntryCode(entry);
    if (!code) continue;
    keys.add(code.toUpperCase());
    const canonical = normalizeVideoCode(code);
    if (canonical) keys.add(canonical);
  }
  return keys;
}

/** 番号 / 记录主键是否命中 catalog 存在性集合（与「真实已看」用同一套候选键）。 */
export function matchesCatalogPresence(presenceKeys: ReadonlySet<string>, code: string): boolean {
  for (const key of videoCodeLookupKeys(code)) if (presenceKeys.has(key)) return true;
  return false;
}

/** 候选番号 / 记录主键是否命中「真实已看」投影集合。 */
export function matchesWatchedCode(watched: ReadonlySet<string>, code: string): boolean {
  for (const key of videoCodeLookupKeys(code)) if (watched.has(key)) return true;
  return false;
}

/**
 * 单条查询版 catalog 存在性判定（保留原签名与原调用方式）。
 * 批量判定请直接用 `buildCatalogPresenceKeys` + `matchesCatalogPresence`，避免每条记录重建集合。
 */
export function hasCatalogPresence(index: EmbyLibraryIndex | null | undefined, id: string, servers: unknown): boolean {
  return matchesCatalogPresence(buildCatalogPresenceKeys(index, servers), id);
}
