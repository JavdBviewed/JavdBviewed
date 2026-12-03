/** @file watchHistory.ts @description 与物理文件存在性分离的观看事实、来源撤销和旧历史归一 @module features/media */
import type { MediaWatchEvidence, MediaWatchEvidenceStateV2 } from './mediaWatchEvidence';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../embyLibrary/types';
import { looksLikeVideoCode } from '../embyLibrary/domain/libraryIndex';
import { entryCopyId } from '../embyLibrary/domain/serverIdentity';
import { DEFAULT_WATCHED_PERCENT_THRESHOLD, isWatchedProgress } from '../embyLibrary/domain/watchState';
const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const time = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
/**
 * 「看完」进度阈值。唯一来源是 `watchState.DEFAULT_WATCHED_PERCENT_THRESHOLD`——
 * **这是实现选择，不是用户设定**（设置页没有这个入口，用户改不了）。
 */
const WATCHED_PERCENT_THRESHOLD = DEFAULT_WATCHED_PERCENT_THRESHOLD;
export function hasWatchedEvidence(v: unknown): v is MediaWatchEvidence {
  if (!object(v)) return false;
  if (time(v.revokedAt) && time(v.lastPlayedAt) <= time(v.revokedAt)) return false;
  // 与索引摘要侧 computeWatchState 同一判定（追加 A④）：不再在这里另写一遍 >=90 && <=100。
  return isWatchedProgress(v.watched === true, typeof v.percent === 'number' ? v.percent : Number.NaN, WATCHED_PERCENT_THRESHOLD);
}
function valid(v: unknown): v is MediaWatchEvidence {
  return object(v) && ['emby', 'jellyfin', 'drive115', 'manual'].includes(v.source)
    && typeof v.watched === 'boolean' && typeof v.percent === 'number' && Number.isFinite(v.percent) && v.percent >= 0 && v.percent <= 100;
}
/** 缺/坏的远端对象不清本地；保留同来源显式撤销，普通false不撤销历史。 */
export function normalizeWatchEvidence(value: unknown): MediaWatchEvidenceStateV2 {
  const out: MediaWatchEvidenceStateV2 = { version: 2, titles: {} };
  if (!object(value)) return out;
  const v2 = value.version === 2 && object(value.titles);
  for (const [rawKey, raw] of Object.entries(v2 ? value.titles : value)) {
    const key = rawKey.trim().toUpperCase(); if (!key || !object(raw)) continue;
    const bucket: MediaWatchEvidenceStateV2['titles'][string] = { copies: {} };
    if (v2) {
      if (valid(raw.legacy)) bucket.legacy = { ...raw.legacy };
      if (object(raw.copies)) for (const [id, item] of Object.entries(raw.copies)) if (valid(item)) bucket.copies[id] = { ...item };
    } else if (valid(raw)) bucket.legacy = { ...raw };
    if (bucket.legacy || Object.keys(bucket.copies).length) out.titles[key] = bucket;
  }
  return out;
}
function mergeFact(a: MediaWatchEvidence | undefined, b: MediaWatchEvidence): MediaWatchEvidence {
  if (!a) a = b;
  const revokedAt = Math.max(time(a.revokedAt), time(b.revokedAt));
  const all = [a, b].filter(f => !revokedAt || time(f.lastPlayedAt) > revokedAt);
  if (!all.length) return { ...b, watched: false, percent: 0, positionSec: 0, lastPlayedAt: Math.max(time(a.lastPlayedAt), time(b.lastPlayedAt)), revokedAt };
  const best = [...all].sort((x, y) => Number(hasWatchedEvidence(y)) - Number(hasWatchedEvidence(x)) || y.percent - x.percent || time(y.lastPlayedAt) - time(x.lastPlayedAt))[0];
  return { ...best, watched: all.some(hasWatchedEvidence), percent: Math.max(...all.map(f => f.percent)), lastPlayedAt: Math.max(...all.map(f => time(f.lastPlayedAt))), ...(revokedAt ? { revokedAt } : {}) };
}
export function mergeWatchEvidenceStates(local: unknown, incoming: unknown): MediaWatchEvidenceStateV2 {
  const next = normalizeWatchEvidence(local);
  for (const [key, bucket] of Object.entries(normalizeWatchEvidence(incoming).titles)) {
    const current = next.titles[key] ?? { copies: {} };
    if (bucket.legacy) current.legacy = mergeFact(current.legacy, bucket.legacy);
    for (const [id, fact] of Object.entries(bucket.copies)) current.copies[id] = mergeFact(current.copies[id], fact);
    next.titles[key] = current;
  }
  // Older backups may keep the same source fact in the v1 legacy slot. Only an
  // unambiguous source/item match can carry the explicit cancellation across it.
  for (const bucket of Object.values(next.titles)) {
    const legacy = bucket.legacy;
    if (!legacy?.sourceItemId) continue;
    const matching = Object.values(bucket.copies).filter(f => f.source === legacy.source && f.sourceItemId === legacy.sourceItemId);
    const proven = legacy.copyId ? bucket.copies[legacy.copyId] : matching.length === 1 ? matching[0] : undefined;
    if (proven && time(proven.revokedAt)) {
      bucket.legacy = mergeFact(legacy, { ...legacy, watched: false, percent: 0, revokedAt: proven.revokedAt });
    }
  }
  return next;
}
export function collectWatchedKeys(raw: unknown): Set<string> {
  return new Set(Object.entries(normalizeWatchEvidence(raw).titles).filter(([, b]) => [b.legacy, ...Object.values(b.copies)].some(hasWatchedEvidence)).map(([key]) => key));
}
export type LibraryEvidenceOptions = {
  /**
   * 扫描目录（catalog）分支的证据键取法：
   * - 缺省 false：只写「归一后仍像番号」的键——优先条目后补的 `code`，其次目录键本身。
   *   catalog 键形如 `media:<sha256>`，与番号永不相交，过去被当成番号写进持久证据就是长期垃圾（缺陷④）。
   * - true：按 `media:<hash>` 原键记账，仅供本次投影做「身份 → 番号」桥接与来源撤销围栏，不落库。
   * 已存在的历史脏数据不在这次改动里删除或改写（属破坏性动作，需单独决策）。
   */
  useCatalogIdentityKeys?: boolean;
};

/** 持久证据可接受的番号键：原样大写（不改写既有键形态，保证历史桶继续对得上）；不像番号 → 空串。 */
function durableCodeKey(raw: string): string {
  const text = String(raw || '').trim();
  if (!text || !looksLikeVideoCode(text)) return '';
  return text.toUpperCase();
}

export function evidenceFromLibrary(
  index: EmbyLibraryIndex | null | undefined,
  options: LibraryEvidenceOptions = {},
): MediaWatchEvidenceStateV2 {
  const state: MediaWatchEvidenceStateV2 = { version: 2, titles: {} };
  const addFact = (bucketKey: string, entry: EmbyLibraryIndexEntry & { code?: string }): void => {
    const ud = entry.userData;
    if (!ud || !hasWatchedEvidence({ watched: ud.played, percent: ud.percent })) return;
    // 副本身份键收口（追加 B）：与 mediaCleanup/mediaCleanupSync 的撤销侧同一个函数，
    // 地址大小写不同也不再把同一副本拆成两个桶。
    const copyId = entryCopyId(entry);
    const bucket = state.titles[bucketKey] ??= { copies: {} };
    bucket.copies[copyId] = { source: entry.serverType, sourceItemId: entry.itemId, copyId, fileName: entry.itemName, watched: true, percent: Math.min(100, Math.max(WATCHED_PERCENT_THRESHOLD, Number(ud.percent) || 100)), lastPlayedAt: time(ud.lastPlayedAt), observedAt: time(entry.updatedAt) };
  };

  for (const [key, entries] of Object.entries(index?.entries || {})) {
    const bucketKey = durableCodeKey(key);
    if (!bucketKey) continue;
    for (const entry of entries) addFact(bucketKey, entry);
  }
  for (const [id, entry] of Object.entries(index?.catalog || {})) {
    const code = typeof entry.code === 'string' ? entry.code.trim() : '';
    const bucketKey = options.useCatalogIdentityKeys === true
      ? String(id || '').trim().toUpperCase()
      : durableCodeKey(code || id);
    if (!bucketKey) continue;
    addFact(bucketKey, entry);
  }
  return state;
}
export function evidenceFromDeletionHistory(raw: unknown): MediaWatchEvidenceStateV2 {
  const state: MediaWatchEvidenceStateV2 = { version: 2, titles: {} };
  if (!object(raw) || !object(raw.records)) return state;
  for (const record of Object.values(raw.records)) {
    if (!object(record) || String(record.id || '').startsWith('legacy115:')) continue;
    const key = String(record.code || record.titleId || '').trim().toUpperCase(); if (!key) continue;
    for (const copy of (Array.isArray(record.copies) ? record.copies : [record])) {
      if (!object(copy) || !time(copy.watchedAt) || !copy.copyId || !['emby', 'jellyfin', '115'].includes(copy.source)) continue;
      (state.titles[key] ??= { copies: {} }).copies[copy.copyId] = { source: copy.source === '115' ? 'drive115' : copy.source, sourceItemId: copy.itemId || copy.fileId || copy.pickCode, copyId: copy.copyId, watched: true, percent: 100, lastPlayedAt: copy.watchedAt, fileName: copy.fileName || record.title };
    }
  }
  return state;
}
