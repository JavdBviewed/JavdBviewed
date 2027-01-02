/**
 * @file store.ts
 * @description 115 媒体库索引本地持久化
 * @module features/drive115/mediaLibrary
 */
import { STORAGE_KEYS } from '../../../utils/config';
import { getValue, setValue } from '../../../utils/storage';
import type { ParsedNfoSummary } from './parseEntryMeta';
import {
  DEFAULT_DRIVE115_LIBRARY_STATE,
  type Drive115LibraryEntry,
  type Drive115LibraryIndexState,
  type Drive115LibraryIndexStats,
  type Drive115NfoCandidate,
  type Drive115IndexCheckpoint,
  type Drive115IndexDirManifest,
  type Drive115IndexDirManifestItem,
} from './types';
import { clampScanDepth } from './indexer';

/** 规范化 NFO 摘要（含 JAV 富字段）；脏数据丢弃，空则返回 undefined */
function normalizeNfoSummary(raw: unknown): ParsedNfoSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const str = (k: string): string | undefined => {
    const v = r[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const strArr = (k: string): string[] | undefined => {
    const v = r[k];
    if (!Array.isArray(v)) return undefined;
    const out = v.map((x) => String(x || '').trim()).filter(Boolean);
    return out.length ? out : undefined;
  };
  const summary: ParsedNfoSummary = {
    schemaVersion: typeof r.schemaVersion === 'number' && Number.isFinite(r.schemaVersion)
      ? Math.floor(r.schemaVersion)
      : undefined,
    title: str('title'),
    originalTitle: str('originalTitle'),
    tagline: str('tagline'),
    plot: str('plot'),
    year: str('year'),
    num: str('num'),
    actors: strArr('actors'),
    studio: str('studio'),
    publisher: str('publisher'),
    countryCode: str('countryCode'),
    contentRating: str('contentRating'),
    website: str('website'),
    coverUrl: str('coverUrl'),
    releaseDate: str('releaseDate'),
    genres: strArr('genres'),
    rating: str('rating'),
    runtime: str('runtime'),
    director: str('director'),
    series: str('series'),
    posterRef: str('posterRef'),
    fanartRef: str('fanartRef'),
  };
  const hasAny =
    summary.title || summary.originalTitle || summary.tagline || summary.plot || summary.year || summary.num ||
    summary.actors?.length || summary.studio || summary.publisher || summary.countryCode || summary.contentRating ||
    summary.website || summary.coverUrl || summary.releaseDate || summary.genres?.length || summary.rating ||
    summary.runtime || summary.director || summary.series || summary.posterRef || summary.fanartRef;
  return hasAny ? summary : undefined;
}

function normalizeStats(raw: unknown): Drive115LibraryIndexStats {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const num = (k: string) => {
    const n = Number(s[k]);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  };
  return {
    roots: num('roots'),
    foldersSeen: num('foldersSeen'),
    indexed: num('indexed'),
    skipped: num('skipped'),
    unrecognized: num('unrecognized'),
    apiCalls: num('apiCalls'),
    truncatedFolders: num('truncatedFolders'),
  };
}

function normalizeEntry(raw: unknown): Drive115LibraryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const folderCid = String(r.folderCid ?? '').trim();
  const videoFileId = String(r.videoFileId ?? '').trim();
  const pickCode = String(r.pickCode ?? '').trim();
  if (!folderCid || !videoFileId || !pickCode) return null;
  const key = String(r.key || `${folderCid}:${videoFileId}`).trim();
  const nfoSummary = normalizeNfoSummary(r.nfoSummary);
  const rawCandidates = Array.isArray(r.nfoCandidates) ? r.nfoCandidates : [];
  const nfoCandidates: Drive115NfoCandidate[] = rawCandidates
    .filter((candidate): candidate is Record<string, unknown> => !!candidate && typeof candidate === 'object')
    .map((candidate) => ({
      fileId: String(candidate.fileId || '').trim(),
      fileName: String(candidate.fileName || '').trim(),
      ...(String(candidate.pickCode || '').trim() ? { pickCode: String(candidate.pickCode).trim() } : {}),
    }))
    .filter((candidate) => candidate.fileId && candidate.fileName)
    .filter((candidate, index, all) => all.findIndex((item) => item.fileId === candidate.fileId) === index);
  const legacyNfoCandidate = r.nfoFileId && r.nfoFileName
    ? {
        fileId: String(r.nfoFileId),
        fileName: String(r.nfoFileName),
        ...(r.nfoPickCode ? { pickCode: String(r.nfoPickCode) } : {}),
      }
    : null;
  if (legacyNfoCandidate && !nfoCandidates.some((candidate) => candidate.fileId === legacyNfoCandidate.fileId)) {
    nfoCandidates.unshift(legacyNfoCandidate);
  }

  return {
    key,
    code: String(r.code ?? '').trim(),
    title: String(r.title ?? r.code ?? r.folderName ?? r.fileName ?? '未命名').trim() || '未命名',
    folderCid,
    folderName: String(r.folderName ?? '').trim(),
    rootCid: String(r.rootCid ?? '').trim(),
    videoFileId,
    pickCode,
    fileName: String(r.fileName ?? '').trim(),
    fileSize: Number(r.fileSize) || 0,
    coverFileId: r.coverFileId ? String(r.coverFileId) : undefined,
    coverFileName: r.coverFileName ? String(r.coverFileName) : undefined,
    nfoFileId: r.nfoFileId ? String(r.nfoFileId) : undefined,
    nfoFileName: r.nfoFileName ? String(r.nfoFileName) : undefined,
    nfoPickCode: r.nfoPickCode ? String(r.nfoPickCode) : undefined,
    nfoCandidates: nfoCandidates.length ? nfoCandidates : undefined,
    coverPickCode: r.coverPickCode ? String(r.coverPickCode) : undefined,
    nfoSummary,
    updatedAt: Number(r.updatedAt) || 0,
  };
}

/**
 * 规范化索引 state（防脏数据）
 */
export function normalizeDrive115LibraryState(raw: unknown): Drive115LibraryIndexState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_DRIVE115_LIBRARY_STATE, stats: { ...DEFAULT_DRIVE115_LIBRARY_STATE.stats } };
  }
  const r = raw as Record<string, unknown>;
  const entriesRaw = Array.isArray(r.entries) ? r.entries : [];
  const entries: Drive115LibraryEntry[] = [];
  const seen = new Set<string>();
  for (const item of entriesRaw) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entry.key)) continue;
    seen.add(entry.key);
    entries.push(entry);
  }
  return {
    version: 1,
    updatedAt: Number(r.updatedAt) || 0,
    entries,
    stats: normalizeStats(r.stats),
    lastError: typeof r.lastError === 'string' && r.lastError.trim() ? r.lastError : undefined,
  };
}

export async function loadDrive115LibraryState(): Promise<Drive115LibraryIndexState> {
  const raw = await getValue<unknown>(
    STORAGE_KEYS.DRIVE115_LIBRARY_STATE,
    DEFAULT_DRIVE115_LIBRARY_STATE,
  );
  return normalizeDrive115LibraryState(raw);
}

export async function saveDrive115LibraryState(state: Drive115LibraryIndexState): Promise<void> {
  const normalized = normalizeDrive115LibraryState(state);
  await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_STATE, normalized);
}

function normalizeCheckpoint(raw: unknown): Drive115IndexCheckpoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const rootCids = Array.isArray(value.rootCids)
    ? Array.from(new Set(value.rootCids.map((cid) => String(cid || '').trim()).filter(Boolean)))
    : [];
  const pendingQueue = Array.isArray(value.pendingQueue)
    ? value.pendingQueue
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => ({
        cid: String(item.cid || '').trim(),
        name: String(item.name || '').trim(),
        depth: Math.max(1, Math.floor(Number(item.depth) || 1)),
        rootCid: String(item.rootCid || '').trim(),
      }))
      .filter((item) => item.cid && item.rootCid)
    : [];
  const report = value.report && typeof value.report === 'object'
    ? value.report as Drive115IndexCheckpoint['report']
    : null;
  // 根目录第一页就被限流/账号冷却暂停时，已发现队列为空但分页游标尚未完成；
  // 这类「根目录发现未完成」的断点同样要保留（恢复后从未完成页继续）。
  const rootListingComplete = value.rootListingComplete !== false;
  if (!rootCids.length || !report) return null;
  if (!pendingQueue.length && rootListingComplete) return null;
  return {
    version: 1,
    rootCids,
    scanDepth: Math.max(1, Math.floor(Number(value.scanDepth) || 1)),
    nextRootIndex: Math.max(0, Math.floor(Number(value.nextRootIndex) || 0)),
    rootListingComplete,
    nextRootOffset: Math.max(0, Math.floor(Number(value.nextRootOffset) || 0)),
    pendingQueue,
    stats: normalizeStats(value.stats),
    containerFoldersSeen: Math.max(0, Math.floor(Number(value.containerFoldersSeen) || 0)),
    report,
    resumeAt: Math.max(0, Number(value.resumeAt) || 0),
    createdAt: Math.max(0, Number(value.createdAt) || 0),
    updatedAt: Math.max(0, Number(value.updatedAt) || 0),
  };
}

export async function loadDrive115IndexCheckpoint(): Promise<Drive115IndexCheckpoint | null> {
  return normalizeCheckpoint(await getValue<unknown>(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_CHECKPOINT, null));
}

export async function saveDrive115IndexCheckpoint(checkpoint: Drive115IndexCheckpoint): Promise<void> {
  await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_CHECKPOINT, checkpoint);
}

export async function clearDrive115IndexCheckpoint(): Promise<void> {
  await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_CHECKPOINT, null);
}

// ===== 24 小时目录清单缓存（R5.7：重索引默认复用已发现目录结构） =====

/** 规范化目录清单脏数据：去重/状态回退/游标取整；时间字段无效或缺根目录时整体丢弃。 */
export function normalizeDirManifest(raw: unknown): Drive115IndexDirManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const rootCids = Array.isArray(value.rootCids)
    ? Array.from(new Set(
      (value.rootCids as unknown[]).map((c) => String(c || '').trim()).filter(Boolean),
    ))
    : [];
  const discoveredAt = Math.max(0, Number(value.discoveredAt) || 0);
  const expiresAt = Math.max(0, Number(value.expiresAt) || 0);
  if (!rootCids.length || !discoveredAt || expiresAt <= discoveredAt) return null;
  let items: Drive115IndexDirManifestItem[] = [];
  if (Array.isArray(value.items)) {
    const byCid = new Map<string, Drive115IndexDirManifestItem>();
    for (const item of value.items as unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const cid = String(rec.cid || '').trim();
      if (!cid || byCid.has(cid)) continue;
      byCid.set(cid, {
        cid,
        name: String(rec.name || '').trim() || cid,
        parentCid: String(rec.parentCid || '').trim(),
        depth: Math.max(1, Math.floor(Number(rec.depth) || 1)),
        rootCid: String(rec.rootCid || '').trim(),
        status: rec.status === 'processed' ? 'processed' : 'pending',
      });
    }
    items = Array.from(byCid.values());
  }
  if (!items.length) return null;
  const rootListings: Drive115IndexDirManifest['rootListings'] = {};
  const rawListings = value.rootListings;
  if (rawListings && typeof rawListings === 'object') {
    for (const [cid, info] of Object.entries(rawListings as Record<string, unknown>)) {
      if (!info || typeof info !== 'object') continue;
      const rec = info as Record<string, unknown>;
      rootListings[cid] = {
        listingComplete: rec.listingComplete === true,
        offset: Math.max(0, Math.floor(Number(rec.offset) || 0)),
      };
    }
  }
  return {
    version: 1,
    rootCids,
    scanDepth: clampScanDepth(value.scanDepth as number | undefined),
    discoveredAt,
    expiresAt,
    rootListings,
    items,
  };
}

export async function loadDrive115IndexDirManifest(): Promise<Drive115IndexDirManifest | null> {
  return normalizeDirManifest(await getValue<unknown>(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_DIR_MANIFEST, null));
}

export async function saveDrive115IndexDirManifest(manifest: Drive115IndexDirManifest): Promise<void> {
  await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_DIR_MANIFEST, manifest);
}

export async function clearDrive115IndexDirManifest(): Promise<void> {
  await setValue(STORAGE_KEYS.DRIVE115_LIBRARY_INDEX_DIR_MANIFEST, null);
}

/** 清单可用性：未过期 + 根目录集合与扫描深度与当前配置一致（深度按 clamp 口径比较）。 */
export function isDrive115IndexDirManifestUsable(
  manifest: Drive115IndexDirManifest | null,
  rootCids: string[],
  scanDepth?: number,
  now = Date.now(),
): manifest is Drive115IndexDirManifest {
  if (!manifest || !Array.isArray(manifest.rootCids) || !manifest.rootCids.length) return false;
  if (!manifest.discoveredAt || manifest.expiresAt <= manifest.discoveredAt || manifest.expiresAt <= now) return false;
  const want = rootCids.map((c) => String(c || '').trim()).filter(Boolean).sort();
  const have = manifest.rootCids.map((c) => String(c || '').trim()).filter(Boolean).sort();
  if (want.length !== have.length) return false;
  for (let i = 0; i < want.length; i += 1) {
    if (want[i] !== have[i]) return false;
  }
  return manifest.scanDepth === clampScanDepth(scanDepth);
}

/**
 * 按番号查找（供后续角标/播放复用）
 */
export function lookupByCode(
  state: Drive115LibraryIndexState | null | undefined,
  code: string,
): Drive115LibraryEntry[] {
  const target = String(code || '').trim().toUpperCase();
  if (!target || !state?.entries?.length) return [];
  return state.entries.filter((e) => e.code && e.code.toUpperCase() === target);
}
