import { parseSourceIdentity } from '../../shared/protocols/sourceIdentity';
import { validateSubscription, validateDiscoveredWork } from '../../shared/protocols/sourceSubscription';
/** @file sourceLibraryBackup.ts @description 来源资料备份完整验证和历史重放 @module features/workMetadata */
import { validateSiteMovieListIds, parseSiteMovieRequest, siteMovieKey, parseNativeWriteJournalEntry } from '../../shared/protocols/siteMovie';
import { parseSourceMovieCapture, sourceMovieKey, type SourceMovieHead, type SourceMovieInput, type SourceMovieObservation } from '../../shared/protocols/sourceMovie';
import type { SiteMovieRef } from '../../shared/protocols/siteMovie';
import type { SourceLibraryBackup } from '../../shared/protocols/sourceLibraryBackup';
import { advanceSourceMovie } from './sourceMovieModel';
import { parseSourceBackupJson } from './sourceBackupJson';
import { BackupShapeError, isBackupShapeError, type BackupRuleId, type BackupSectionId, type BackupViolation } from './backupViolation';

/**
 * 失败原因定位：`invalid()` 抛的是带段位/行序/键名路径的结构化原因（BackupShapeError），
 * 对外文案由 formatBackupViolation 翻译成人话；**任何情况下都不把字段值写进原因**
 * （值里可能是番号、标题、备注、页面地址）。校验过程是同步的，模块级上下文不会串台。
 */
interface ValidationContext { section: BackupSectionId; row: number; path: string[] }
let context: ValidationContext = { section: 'backup', row: 1, path: [] };
/** 收集模式（只读诊断）下累积全部问题；null=常规模式，第一处失败即抛出。 */
let sink: BackupViolation[] | null = null;

function invalid(rule: BackupRuleId, key?: string, other?: string): never {
  const field = key === undefined ? [...context.path] : [...context.path, key];
  const violation: BackupViolation = {
    section: context.section, row: context.row, rule,
    ...(field.length ? { field } : {}),
    ...(other ? { other: [...context.path, other] } : {}),
  };
  if (sink) sink.push(violation);
  throw new BackupShapeError(violation);
}

/** 进入某键的内部结构再校验，失败时能报出「A 里的 B」这样的键路径。 */
function within<T>(key: string, run: () => T): T {
  context = { ...context, path: [...context.path, key] };
  try { return run(); } finally { context = { ...context, path: context.path.slice(0, -1) }; }
}

/** 逐行定位：收集模式下坏行只记一条，其余行继续查（诊断要一次看全）。 */
function eachRow(section: BackupSectionId, rows: readonly unknown[], run: (row: unknown) => void): void {
  for (let index = 0; index < rows.length; index += 1) {
    const previous = context;
    context = { section, row: index + 1, path: [] };
    try {
      if (!sink) run(rows[index]);
      else try { run(rows[index]); } catch (error) { if (!isBackupShapeError(error)) throw error; }
    } finally { context = previous; }
  }
}

function object(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('not-object');
  const row = value as Record<string, unknown>;
  const absent = required.find(key => !Object.hasOwn(row, key));
  if (absent !== undefined) return invalid('missing', absent);
  const allowed = [...required, ...optional];
  const extra = Object.keys(row).find(key => !allowed.includes(key));
  if (extra !== undefined) return invalid('unknown-field', extra);
  return row;
}
function integer(value: unknown, minimum = 0): void {
  if (!Number.isSafeInteger(value)) invalid('not-number');
  if (Number(value) < minimum) invalid('number-too-small');
}
function unique(map: Set<string>, key: string): void { if (map.has(key)) invalid('duplicate'); map.add(key); }
/** 共享协议解析器抛的是普通 Error（消息里可能带原文），一律换成本段位/行/键的结构化原因。 */
function viaParser<T>(run: () => T): T {
  try { return run(); } catch (error) { if (isBackupShapeError(error)) throw error; return invalid('row-unparsable'); }
}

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
/** sv2 专属键中除 inheritedAt 之外的部分（用户标注与播放进度面；inheritedAt 是回滚判据，单独一档）。 */
const SV2_USER_ANNOTATION_KEYS: readonly string[] = SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only.filter(key => key !== 'inheritedAt');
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
  if (!Array.isArray(value)) invalid('row-unparsable');
  const items = value as unknown[]; // invalid 为 const 箭头 never，不触发 narrowing（文件既有风格同为显式 cast）
  if (items.length > 256) invalid('list-too-many');
  if (new Set(items).size !== items.length) invalid('list-not-unique');
  for (const item of items) {
    if (typeof item !== 'string') invalid('list-item-invalid');
    if (item.trim().length === 0) invalid('empty-text');
    if (item.length > 128) invalid('too-long');
    if (/[\u0000-\u001f\u007f]/.test(item)) invalid('has-control-char');
  }
}
/** 清单标识数组：与 validateSiteMovieListIds 同口径（≤1000、逐项非空无控制符 ≤512、去重），只为把失败报成具体键。 */
function validateBackupIdList(value: unknown): void {
  if (!Array.isArray(value)) invalid('row-unparsable');
  const items = value as unknown[];
  if (items.length > 1000) invalid('list-too-many');
  if (new Set(items).size !== items.length) invalid('list-not-unique');
  for (const item of items) {
    if (typeof item !== 'string') invalid('list-item-invalid');
    const text = item as string;
    if (text.trim().length === 0) invalid('empty-text');
    if (text.length > 512) invalid('too-long');
    if (/[\u0000-\u001f\u007f]/.test(text)) invalid('has-control-char');
  }
}
const VIDEO_RECORD_SOURCE_WIRE_VALUES: readonly string[] = ['emby', 'jellyfin', 'm115drive'];
/** sv2（3a 继承行）专属键逐键类型闸——白名单只放行键名，这里管键值形状。 */
function validateSchemaVersionTwoKeys(row: Record<string, unknown>): void {
  if (Object.hasOwn(row, 'inheritedAt')) within('inheritedAt', () => integer(row.inheritedAt));
  if (Object.hasOwn(row, 'createdAt')) within('createdAt', () => integer(row.createdAt));
  if (Object.hasOwn(row, 'positionMs')) within('positionMs', () => integer(row.positionMs));
  if (Object.hasOwn(row, 'durationMs')) within('durationMs', () => integer(row.durationMs));
  if (Object.hasOwn(row, 'completed') && typeof row.completed !== 'boolean') within('completed', () => invalid('out-of-range'));
  if (Object.hasOwn(row, 'userRating') && (typeof row.userRating !== 'number' || !Number.isFinite(row.userRating))) within('userRating', () => invalid('not-number'));
  if (Object.hasOwn(row, 'userNotes') && (typeof row.userNotes !== 'string' || row.userNotes.length === 0)) within('userNotes', () => invalid('empty-text'));
  if (Object.hasOwn(row, 'sourceId') && (typeof row.sourceId !== 'string' || row.sourceId.trim().length === 0)) within('sourceId', () => invalid('empty-text'));
  if (Object.hasOwn(row, 'sourceType') && !VIDEO_RECORD_SOURCE_WIRE_VALUES.includes(String(row.sourceType))) within('sourceType', () => invalid('out-of-range'));
  for (const name of ['tags', 'userTags', 'actors']) {
    if (!Object.hasOwn(row, name)) continue;
    within(name, () => {
      const list = row[name];
      if (!Array.isArray(list)) invalid('row-unparsable');
      if ((list as unknown[]).some(item => typeof item !== 'string')) invalid('list-item-invalid');
    });
  }
  if (Object.hasOwn(row, 'mediaStateOverrides')) {
    const overrides = within('mediaStateOverrides', () => object(row.mediaStateOverrides, [], ['inLibrary', 'realWatched']));
    if (Object.hasOwn(overrides, 'inLibrary') && typeof overrides.inLibrary !== 'boolean') within('inLibrary', () => invalid('out-of-range'));
    if (Object.hasOwn(overrides, 'realWatched') && typeof overrides.realWatched !== 'boolean') within('realWatched', () => invalid('out-of-range'));
  }
}
/**
 * sv1 行却带着「只有 3a 继承行才允许」的键：单独立一条原因。
 * 这不是新增限制（原先也拒），而是让这类行不再回落到「本机不认识的项」——
 * 用户/我们一眼能看出是「行标 1 却带继承字段」，而不是备份被改坏。
 */
function rejectInheritanceOnlyKeysOnSchemaVersionOne(row: Record<string, unknown>, version: number): void {
  if (version !== 6) return;
  const offender = Object.keys(row).find(key => SV2_USER_ANNOTATION_KEYS.includes(key) || key === 'inheritedAt');
  if (offender !== undefined) invalid('sv2-only-field', offender);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  if (value === undefined) return invalid('row-unparsable');
  return JSON.stringify(value);
}
function input(value: unknown): SourceMovieInput {
  return viaParser(() => parseSourceMovieCapture({ type: 'SOURCE_MOVIE:CAPTURE', movies: [value] }).movies[0]);
}
/** 校验主体；collector 非空=收集模式（逐行继续），返回 null 表示外壳就不成立。 */
function runValidation(value: unknown, collector: BackupViolation[] | null): SourceLibraryBackup | null {
  const previousContext = context; const previousSink = sink;
  context = { section: 'backup', row: 1, path: [] }; sink = collector;
  try {
    const version = value && typeof value === 'object' && 'version' in value ? value.version : undefined;
    const sections = ['movieStates', 'sourceHeads', 'sourceObservations', ...((version === 2 || version === 3 || version === 4 || version === 5 || version === 6) ? ['sourceSubscriptions', 'sourceWorks'] : []), ...(version === 6 ? ['nativeWriteJournal'] : [])];
    const backup = object(value, ['format', 'version', 'exportedAt', ...sections]);
    if (backup.format !== 'javdb-source-library') within('format', () => invalid('out-of-range'));
    if (![1, 2, 3, 4, 5, 6].includes(Number(backup.version)) || typeof backup.version !== 'number') within('version', () => invalid('out-of-range'));
    within('exportedAt', () => integer(backup.exportedAt));
    for (const name of sections) within(name, () => { if (!Array.isArray(backup[name])) invalid('list-empty'); });
    const states = new Set<string>(); const heads = new Map<string, SourceMovieHead>();
    /** 收集模式下的坏行：不再让它们的连锁反应重复计一条。 */
    const dirtyHeads = new Set<string>(); const headRows = new Map<string, number>();
    eachRow('movieStates', backup.movieStates as unknown[], raw => {
      const preSv = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).schemaVersion : undefined;
      if (preSv !== 1 && preSv !== 2) within('schemaVersion', () => invalid('out-of-range'));
      if (preSv === 2 && version !== 6) within('schemaVersion', () => invalid('out-of-range')); // 3a 继承行只可能出现在 version:6 导出（导出侧恒 6）
      if (preSv === 1 && version === 6) rejectInheritanceOnlyKeysOnSchemaVersionOne(raw as Record<string, unknown>, Number(version));
      const row = object(raw, ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'], optionalKeysFor(Number(version), Number(preSv)));
      const request = viaParser(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:SET_STATUS', ref: row.ref, status: row.status, expectedBindingRevision: row.bindingRevision, ...(Object.hasOwn(row, 'title') ? { title: row.title } : {}) }));
      if (request.type !== 'SITE_MOVIE:SET_STATUS' || row.key !== siteMovieKey(request.ref)) invalid('mismatch', 'key', 'ref');
      within('updatedAt', () => integer(row.updatedAt)); within('bindingRevision', () => integer(row.bindingRevision));
      if (Object.hasOwn(row, 'stateRevision')) within('stateRevision', () => integer(row.stateRevision, 1));
      if (Object.hasOwn(row, 'statusChoice') && row.statusChoice !== row.status) invalid('mismatch', 'statusChoice', 'status');
      if (Object.hasOwn(row, 'listChoices')) {
        if (!row.listChoices || typeof row.listChoices !== 'object' || Array.isArray(row.listChoices)) within('listChoices', () => invalid('not-object'));
        const choices = row.listChoices as Record<string, unknown>;
        if (Object.values(choices).some(item => typeof item !== 'boolean')) within('listChoices', () => invalid('out-of-range'));
        within('listChoices', () => viaParser(() => validateSiteMovieListIds(Object.keys(choices))));
        const ids = Array.isArray(row.listIds) ? row.listIds : [];
        if (Object.entries(choices).some(([id, included]) => ids.includes(id) !== included)) invalid('mismatch', 'listChoices', 'listIds');
      }
      if (Object.hasOwn(row, 'isFavorite') && typeof row.isFavorite !== 'boolean') within('isFavorite', () => invalid('out-of-range'));
      if (Object.hasOwn(row, 'listIds')) within('listIds', () => { validateBackupIdList(row.listIds); viaParser(() => validateSiteMovieListIds(row.listIds)); });
      if (Object.hasOwn(row, 'favoritedAt')) within('favoritedAt', () => integer(row.favoritedAt));
      if (Object.hasOwn(row, 'categories')) within('categories', () => validateBackupCategories(row.categories));
      if (preSv === 2) validateSchemaVersionTwoKeys(row);
      if (Object.hasOwn(row, 'legacyRecordId')) {
        // sv1=BIND 行（人工/自动组关联）：照旧要求 bindingRevision≥1；
        // sv2=3a 继承行：legacyRecordId 是溯源指针，bindingRevision=0 为其正常形状；
        // 值形状仍走 SITE_MOVIE:BIND 解析（text(legacyRecordId,512) 同族规则）。
        if (preSv === 1) within('bindingRevision', () => integer(row.bindingRevision, 1));
        within('legacyRecordId', () => viaParser(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:BIND', ref: row.ref, legacyRecordId: row.legacyRecordId, expectedBindingRevision: row.bindingRevision })));
      }
      if (Object.hasOwn(row, 'sourceTarget')) {
        within('bindingRevision', () => integer(row.bindingRevision, 1));
        if (Object.hasOwn(row, 'legacyRecordId')) invalid('mismatch', 'sourceTarget', 'legacyRecordId');
        within('sourceTarget', () => viaParser(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:BIND_SOURCE', ref: row.ref, targetRef: row.sourceTarget, expectedBindingRevision: row.bindingRevision, expectedTargetBindingRevision: 0 })));
      }
      unique(states, String(row.key));
    });
    const headKeys = new Map<string, number>();
    eachRow('sourceHeads', backup.sourceHeads as unknown[], raw => {
      const row = object(raw, ['key', 'schemaVersion', 'ref', 'sourceUrl', 'localeHint', 'fields', 'revision', 'observedAt', 'signature'], (version === 3 || version === 4 || version === 5 || version === 6) ? ['identity'] : []);
      if (Object.hasOwn(row, 'identity')) within('identity', () => viaParser(() => parseSourceIdentity(row.identity)));
      const parsed = within('fields', () => input({ ref: row.ref, sourceUrl: row.sourceUrl, localeHint: row.localeHint, fields: row.fields, ...(Object.hasOwn(row, 'identity') ? { identity: row.identity } : {}) }));
      const key = sourceMovieKey(parsed);
      if (row.key !== key) invalid('mismatch', 'key', 'ref');
      if (row.schemaVersion !== 1) within('schemaVersion', () => invalid('out-of-range'));
      if (heads.has(key)) invalid('duplicate');
      if (typeof row.signature !== 'string') within('signature', () => invalid('row-unparsable'));
      within('revision', () => integer(row.revision, 1)); within('observedAt', () => integer(row.observedAt));
      headKeys.set(key, context.row);
      heads.set(key, { ...raw as SourceMovieHead, ...(row.identity !== undefined ? { identity: viaParser(() => parseSourceIdentity(row.identity)) } : {}) });
    });
    const observations = new Map<string, SourceMovieObservation[]>();
    const keys = new Set<string>();
    eachRow('sourceObservations', backup.sourceObservations as unknown[], raw => {
      const row = object(raw, ['key', 'headKey', 'revision', 'observedAt', 'input']);
      if (version !== 3 && version !== 4 && version !== 5 && version !== 6 && row.input && typeof row.input === 'object' && Object.hasOwn(row.input, 'identity')) invalid('sv2-only-field', 'identity');
      const parsed = within('input', () => input(row.input)); const key = sourceMovieKey(parsed);
      within('revision', () => integer(row.revision, 1)); within('observedAt', () => integer(row.observedAt));
      if (!heads.has(key)) invalid('history-incomplete', 'headKey');
      if (row.headKey !== key) invalid('mismatch', 'headKey', 'input');
      if (!Array.isArray(row.key) || row.key.length !== 2 || row.key[0] !== key || row.key[1] !== row.revision) invalid('mismatch', 'key', 'revision');
      unique(keys, JSON.stringify(row.key));
      const group = observations.get(key) ?? []; group.push(raw as SourceMovieObservation); observations.set(key, group);
    });
    for (const [key, head] of heads) {
      const previous = context;
      context = { section: 'sourceHeads', row: headKeys.get(key) ?? 1, path: [] };
      try {
        const group = observations.get(key) ?? [];
        if (group.length !== head.revision) invalid('history-incomplete');
        group.sort((a, b) => a.revision - b.revision);
        let current: SourceMovieHead | undefined;
        for (const observation of group) {
          if (observation.revision !== (current?.revision ?? 0) + 1) invalid('history-incomplete');
          const next = within('input', () => viaParser(() => {
            const advanced = advanceSourceMovie(current, observation.input, observation.observedAt);
            if (!advanced || advanced === current || advanced.revision !== observation.revision) invalid('history-incomplete');
            return advanced;
          }));
          current = next;
        }
        if (canonical(current) !== canonical(head)) invalid('history-incomplete');
      } catch (error) {
        if (!isBackupShapeError(error)) throw error;
        if (!sink) throw error;
        dirtyHeads.add(key);
      } finally { context = previous; }
    }
    if (version === 6) {
      const journal = new Set<string>();
      eachRow('nativeWriteJournal', backup.nativeWriteJournal as unknown[], raw => {
        const entry = viaParser(() => parseNativeWriteJournalEntry(raw));
        unique(journal, entry.id);
      });
    }
    if ((version === 2 || version === 3 || version === 4 || version === 5 || version === 6)) {
      const subscriptions = new Set<string>(); const works = new Set<string>();
      eachRow('sourceSubscriptions', backup.sourceSubscriptions as unknown[], raw => {
        viaParser(() => validateSubscription(raw)); unique(subscriptions, (raw as { key: string }).key);
      });
      eachRow('sourceWorks', backup.sourceWorks as unknown[], raw => {
        viaParser(() => validateDiscoveredWork(raw)); unique(works, (raw as { key: string }).key);
        if ((raw as { sources: Array<{ subscriptionKey: string }> }).sources.some(edge => !subscriptions.has(edge.subscriptionKey))) invalid('mismatch', 'sources');
      });
    }
    const normalized = structuredClone(value) as SourceLibraryBackup;
    normalized.sourceHeads = [...heads.values()].map(head => structuredClone(head));
    for (const observation of normalized.sourceObservations) observation.input = input(observation.input);
    return normalized;
  } catch (error) {
    if (isBackupShapeError(error)) { if (sink) return null; throw error; }
    // 非本模块抛出的异常（协议解析器）也必须给出段位：只报当前位，绝不带原文与值。
    const violation: BackupViolation = { section: context.section, row: context.row, rule: 'row-unparsable', ...(context.path.length ? { field: [...context.path] } : {}) };
    if (sink) { sink.push(violation); return null; }
    throw new BackupShapeError(violation);
  } finally { context = previousContext; sink = previousSink; }
}

export function validateSourceLibraryBackup(value: unknown): SourceLibraryBackup {
  return runValidation(value, null) as SourceLibraryBackup;
}
/**
 * 只读诊断用：把六张表能查出的问题一次列全（不写库、不上传、不回显任何字段值）。
 * 外壳不成立时只返回外壳那一条——后面每行都建立在六段齐全的前提上。
 */
export function collectSourceLibraryBackupIssues(value: unknown): BackupViolation[] {
  const issues: BackupViolation[] = [];
  runValidation(value, issues);
  return issues;
}
export function parseSourceLibraryBackup(text: string): SourceLibraryBackup { return validateSourceLibraryBackup(parseSourceBackupJson(text)); }
