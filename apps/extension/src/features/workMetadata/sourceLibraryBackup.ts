import { parseSourceIdentity } from '../../shared/protocols/sourceIdentity';
import { validateSubscription, validateDiscoveredWork } from '../../shared/protocols/sourceSubscription';
/** @file sourceLibraryBackup.ts @description 来源资料备份完整验证和历史重放 @module features/workMetadata */
import { validateSiteMovieListIds, parseSiteMovieRequest, siteMovieKey, parseNativeWriteJournalEntry } from '../../shared/protocols/siteMovie';
import { parseSourceMovieCapture, sourceMovieKey, type SourceMovieHead, type SourceMovieInput, type SourceMovieObservation } from '../../shared/protocols/sourceMovie';
import type { SourceLibraryBackup } from '../../shared/protocols/sourceLibraryBackup';
import { advanceSourceMovie } from './sourceMovieModel';
import { parseSourceBackupJson } from './sourceBackupJson';
const invalid = (): never => { throw new Error('资料备份不完整或格式无效，未导入任何资料'); };
function object(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const row = value as Record<string, unknown>;
  if (required.some(key => !Object.hasOwn(row, key)) || Object.keys(row).some(key => ![...required, ...optional].includes(key))) return invalid();
  return row;
}
function integer(value: unknown, minimum = 0): void { if (!Number.isSafeInteger(value) || Number(value) < minimum) invalid(); }
function unique(map: Set<string>, key: string): void { if (map.has(key)) invalid(); map.add(key); }
/**
 * movieStates 备份行「可选键」分层白名单（导出侧 sourceBackupStore.readSourceLibraryBackup
 * 是 getAll() 逐字导出——SiteMovieRecord（shared/protocols/siteMovie.ts:8-64）新增/删除可选
 * 字段必须**同批**同步这里，否则用户自导的备份无法导回（4a92d6a1e 抬 version 6 未跟白名单的
 * 教训；漂移闸=tests/extension/sourceLibraryBackupShape.test.ts a2 双向锁死）。
 * - base：所有备份版本放行；
 * - byVersion[gate]：version ≥ gate 起累计放行（4=自动组/原站面板字段 statusChoice/
 *   listChoices/stateRevision + categories；5=BIND_SOURCE 的 sourceTarget）；version 1/2/3
 *   维持历史严格语义（带这些键照旧抛）；
 * - sv2Only：3a 继承行（schemaVersion=2）专属键，仅 version===6 的备份放行。
 */
export const SITE_MOVIE_BACKUP_OPTIONAL_KEYS: { base: string[]; byVersion: Record<number, string[]>; sv2Only: string[] } = {
  base: ['title', 'legacyRecordId', 'isFavorite', 'favoritedAt', 'listIds'],
  byVersion: { 4: ['statusChoice', 'listChoices', 'stateRevision', 'categories'], 5: ['sourceTarget'] },
  sv2Only: ['inheritedAt', 'tags', 'userTags', 'userNotes', 'userRating', 'mediaStateOverrides', 'sourceType', 'sourceId', 'positionMs', 'durationMs', 'completed', 'actors', 'createdAt'],
};
function optionalKeysFor(version: number, schemaVersion: number): string[] {
  const keys = [...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base];
  for (const [gate, gateKeys] of Object.entries(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion)) {
    if (version >= Number(gate)) keys.push(...gateKeys);
  }
  if (schemaVersion === 2 && version === 6) keys.push(...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only);
  return keys;
}
/** categories 等价 siteMovie.ts:172 categoryList（私有）：≤256 项、每项非空无控制符 ≤128、去重。 */
function validateBackupCategories(value: unknown): void {
  if (!Array.isArray(value)) invalid();
  const items = value as unknown[]; // invalid 为 const 箭头 never，不触发 narrowing（文件既有风格同为显式 cast）
  if (items.length > 256 || new Set(items).size !== items.length) invalid();
  for (const item of items) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > 128 || /[\u0000-\u001f\u007f]/.test(item)) invalid();
  }
}
const VIDEO_RECORD_SOURCE_WIRE_VALUES: readonly string[] = ['emby', 'jellyfin', 'm115drive'];
/** sv2（3a 继承行）专属键逐键类型闸——白名单只放行键名，这里管键值形状。 */
function validateSchemaVersionTwoKeys(row: Record<string, unknown>): void {
  if (Object.hasOwn(row, 'inheritedAt')) integer(row.inheritedAt);
  if (Object.hasOwn(row, 'createdAt')) integer(row.createdAt);
  if (Object.hasOwn(row, 'positionMs')) integer(row.positionMs);
  if (Object.hasOwn(row, 'durationMs')) integer(row.durationMs);
  if (Object.hasOwn(row, 'completed') && typeof row.completed !== 'boolean') invalid();
  if (Object.hasOwn(row, 'userRating') && (typeof row.userRating !== 'number' || !Number.isFinite(row.userRating))) invalid();
  if (Object.hasOwn(row, 'userNotes') && (typeof row.userNotes !== 'string' || row.userNotes.length === 0)) invalid();
  if (Object.hasOwn(row, 'sourceId') && (typeof row.sourceId !== 'string' || row.sourceId.trim().length === 0)) invalid();
  if (Object.hasOwn(row, 'sourceType') && !VIDEO_RECORD_SOURCE_WIRE_VALUES.includes(String(row.sourceType))) invalid();
  for (const name of ['tags', 'userTags', 'actors']) {
    if (!Object.hasOwn(row, name)) continue;
    const list = row[name];
    if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) invalid();
  }
  if (Object.hasOwn(row, 'mediaStateOverrides')) {
    const overrides = object(row.mediaStateOverrides, [], ['inLibrary', 'realWatched']);
    if (Object.hasOwn(overrides, 'inLibrary') && typeof overrides.inLibrary !== 'boolean') invalid();
    if (Object.hasOwn(overrides, 'realWatched') && typeof overrides.realWatched !== 'boolean') invalid();
  }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  if (value === undefined) return invalid();
  return JSON.stringify(value);
}
function input(value: unknown): SourceMovieInput { return parseSourceMovieCapture({ type: 'SOURCE_MOVIE:CAPTURE', movies: [value] }).movies[0]; }
export function validateSourceLibraryBackup(value: unknown): SourceLibraryBackup {
  try {
    const version = value && typeof value === 'object' && 'version' in value ? value.version : undefined;
    const sections = ['movieStates', 'sourceHeads', 'sourceObservations', ...((version === 2 || version === 3 || version === 4 || version === 5 || version === 6) ? ['sourceSubscriptions', 'sourceWorks'] : []), ...(version === 6 ? ['nativeWriteJournal'] : [])];
    const backup = object(value, ['format', 'version', 'exportedAt', ...sections]);
    if (backup.format !== 'javdb-source-library' || ![1, 2, 3, 4, 5, 6].includes(Number(backup.version)) || typeof backup.version !== 'number') invalid();
    integer(backup.exportedAt);
    for (const name of sections) if (!Array.isArray(backup[name])) invalid();
    const states = new Set<string>(); const heads = new Map<string, SourceMovieHead>();
    for (const raw of backup.movieStates as unknown[]) {
      const preSv = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).schemaVersion : undefined;
      if (preSv !== 1 && preSv !== 2) invalid();
      if (preSv === 2 && version !== 6) invalid(); // 3a 继承行只可能出现在 version:6 导出（导出侧恒 6）
      const row = object(raw, ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'], optionalKeysFor(Number(version), Number(preSv)));
      const request = parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ref: row.ref, status: row.status, expectedBindingRevision: row.bindingRevision, ...(Object.hasOwn(row, 'title') ? { title: row.title } : {}) });
      if (request.type !== 'SITE_MOVIE:SET_STATUS' || row.key !== siteMovieKey(request.ref)) invalid();
      integer(row.updatedAt); integer(row.bindingRevision);
      if (Object.hasOwn(row, 'stateRevision')) integer(row.stateRevision, 1);
      if (Object.hasOwn(row, 'statusChoice') && row.statusChoice !== row.status) invalid();
      if (Object.hasOwn(row, 'listChoices')) {
        const choices = row.listChoices;
        if (!choices || typeof choices !== 'object' || Array.isArray(choices) || Object.values(choices).some(value => typeof value !== 'boolean')) return invalid();
        validateSiteMovieListIds(Object.keys(choices));
        const ids = Array.isArray(row.listIds) ? row.listIds : [];
        if (Object.entries(choices).some(([id, included]) => ids.includes(id) !== included)) invalid();
      }
      if (Object.hasOwn(row, 'isFavorite') && typeof row.isFavorite !== 'boolean') invalid();
      if (Object.hasOwn(row, 'listIds')) validateSiteMovieListIds(row.listIds);
      if (Object.hasOwn(row, 'favoritedAt')) integer(row.favoritedAt);
      if (Object.hasOwn(row, 'categories')) validateBackupCategories(row.categories);
      if (preSv === 2) validateSchemaVersionTwoKeys(row);
      if (Object.hasOwn(row, 'legacyRecordId')) {
        // sv1=BIND 行（人工/自动组关联）：照旧要求 bindingRevision≥1；
        // sv2=3a 继承行：legacyRecordId 是溯源指针，bindingRevision=0 为其正常形状；
        // 值形状仍走 SITE_MOVIE:BIND 解析（text(legacyRecordId,512) 同族规则）。
        if (preSv === 1) integer(row.bindingRevision, 1);
        parseSiteMovieRequest({ type: 'SITE_MOVIE:BIND', ref: row.ref, legacyRecordId: row.legacyRecordId, expectedBindingRevision: row.bindingRevision });
      }
      if (Object.hasOwn(row, 'sourceTarget')) {
        integer(row.bindingRevision, 1);
        if (Object.hasOwn(row, 'legacyRecordId')) invalid();
        parseSiteMovieRequest({ type: 'SITE_MOVIE:BIND_SOURCE', ref: row.ref, targetRef: row.sourceTarget, expectedBindingRevision: row.bindingRevision, expectedTargetBindingRevision: 0 });
      }
      unique(states, String(row.key));
    }
    for (const raw of backup.sourceHeads as unknown[]) {
      const row = object(raw, ['key', 'schemaVersion', 'ref', 'sourceUrl', 'localeHint', 'fields', 'revision', 'observedAt', 'signature'], (version === 3 || version === 4 || version === 5 || version === 6) ? ['identity'] : []);
      if (Object.hasOwn(row, 'identity')) parseSourceIdentity(row.identity);
      const parsed = input({ ref: row.ref, sourceUrl: row.sourceUrl, localeHint: row.localeHint, fields: row.fields });
      const key = sourceMovieKey(parsed);
      if (row.key !== key || row.schemaVersion !== 1 || heads.has(key) || typeof row.signature !== 'string') invalid();
      integer(row.revision, 1); integer(row.observedAt);
      heads.set(key, { ...raw as SourceMovieHead, ...(row.identity !== undefined ? { identity: parseSourceIdentity(row.identity) } : {}) });
    }
    const observations = new Map<string, SourceMovieObservation[]>();
    const keys = new Set<string>();
    for (const raw of backup.sourceObservations as unknown[]) {
      const row = object(raw, ['key', 'headKey', 'revision', 'observedAt', 'input']);
      if (version !== 3 && version !== 4 && version !== 5 && version !== 6 && row.input && typeof row.input === 'object' && Object.hasOwn(row.input, 'identity')) invalid();
      const parsed = input(row.input); const key = sourceMovieKey(parsed);
      integer(row.revision, 1); integer(row.observedAt);
      if (row.headKey !== key || !heads.has(key) || !Array.isArray(row.key) || row.key.length !== 2 || row.key[0] !== key || row.key[1] !== row.revision) invalid();
      unique(keys, JSON.stringify(row.key));
      const group = observations.get(key) ?? []; group.push(raw as SourceMovieObservation); observations.set(key, group);
    }
    for (const [key, head] of heads) {
      const group = observations.get(key) ?? [];
      if (group.length !== head.revision) invalid();
      group.sort((a, b) => a.revision - b.revision);
      let current: SourceMovieHead | undefined;
      for (const observation of group) {
        if (observation.revision !== (current?.revision ?? 0) + 1) invalid();
        const next = advanceSourceMovie(current, observation.input, observation.observedAt);
        if (!next || next === current || next.revision !== observation.revision) invalid();
        current = next;
      }
      if (canonical(current) !== canonical(head)) invalid();
    }
    if (version === 6) {
      const journal = new Set<string>();
      for (const row of backup.nativeWriteJournal as unknown[]) { const entry = parseNativeWriteJournalEntry(row); unique(journal, entry.id); }
    }
    if ((version === 2 || version === 3 || version === 4 || version === 5 || version === 6)) {
      const subscriptions = new Set<string>();const works = new Set<string>();
      for (const row of backup.sourceSubscriptions as unknown[]) { validateSubscription(row);unique(subscriptions, row.key); }
      for (const row of backup.sourceWorks as unknown[]) {
        validateDiscoveredWork(row);unique(works, row.key);
        if (row.sources.some(edge => !subscriptions.has(edge.subscriptionKey))) invalid();
      }
    }
    const normalized = structuredClone(value) as SourceLibraryBackup;
    normalized.sourceHeads = [...heads.values()].map(head => structuredClone(head));
    for (const observation of normalized.sourceObservations) observation.input = input(observation.input);
    return normalized;
  } catch { return invalid(); }
}
export function parseSourceLibraryBackup(text: string): SourceLibraryBackup { return validateSourceLibraryBackup(parseSourceBackupJson(text)); }
