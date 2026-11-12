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
      const row = object(raw, ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'], ['title', 'legacyRecordId', 'isFavorite', 'favoritedAt', 'listIds', ...((version === 4 || version === 5) ? ['statusChoice', 'listChoices', 'stateRevision'] : []), ...(version === 5 ? ['sourceTarget'] : [])]);
      const request = parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ref: row.ref, status: row.status, expectedBindingRevision: row.bindingRevision, ...(Object.hasOwn(row, 'title') ? { title: row.title } : {}) });
      if (request.type !== 'SITE_MOVIE:SET_STATUS' || row.key !== siteMovieKey(request.ref) || row.schemaVersion !== 1) invalid();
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
      if (Object.hasOwn(row, 'legacyRecordId')) {
        integer(row.bindingRevision, 1);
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
