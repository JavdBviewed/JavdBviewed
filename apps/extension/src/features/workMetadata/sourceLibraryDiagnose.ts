/**
 * @file sourceLibraryDiagnose.ts
 * @description 只读诊断：对本机六张表逐段跑备份校验，列出「哪一段、第几行、哪个键、违反哪条规则」
 * @module features/workMetadata
 *
 * 为什么要它：点「立即备份」被拒时，用户只能看到一句笼统文案；备份是被**本机现有数据**卡的，
 * 不是 WebDAV、不是网络。这里把同一套规则换成「只数不抛」的走法，一次把全部违规位点数出来。
 *
 * 三条硬约束：
 * 1. **只读**——只用 readonly 事务 getAll，不 put/add/delete/clear，不改任何一行；
 * 2. **不回显值**——结果里只有段名、行序号、键名、规则名与计数；番号、标题、备注、地址、
 *    枚举取值一律不出现（连「值是什么」都不报，只报「有几个合规 / 几个不合规」）；
 * 3. **不上传**——本模块不碰网络，也不写 chrome.storage。
 *
 * 与校验器的关系：movieStates 的 12 条规则族在这里**独立各数各的**（一行可能同时中多条），
 * 这样计数才有意义；校验器本身是「第一处不合格就停」。两者口径由用例
 * tests/extension/sourceLibraryDiagnose.test.ts 的互校段锁住：诊断说干净的行，校验器必须收；
 * 诊断说违规的行，校验器必须拒。改任何一侧口径都会红。
 */
import { openMultisiteDatabase } from '../../platform/storage/multisiteDatabase';
import { normalizeSourceBackupMovieStates } from '../../shared/protocols/sourceLibraryBackup';
import { siteMovieKey, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import { collectSourceLibraryBackupIssues, SITE_MOVIE_BACKUP_OPTIONAL_KEYS, validateSourceLibraryBackup } from './sourceLibraryBackup';
import { parseSourceBackupJson } from './sourceBackupJson';
import { formatBackupViolation, SECTION_LABEL, type BackupSectionId, type BackupViolation } from './backupViolation';
import { isBackupShapeError } from './backupViolation';

/** 本机六张表；顺序即诊断输出顺序。 */
export const BACKUP_DIAG_SECTIONS = ['movieStates', 'sourceHeads', 'sourceObservations', 'sourceSubscriptions', 'sourceWorks', 'nativeWriteJournal'] as const;

/** 一条规则族的计数结果。keys 是「键名 → 违规行数」；rows 是命中该规则的去重行数。 */
export interface BackupRuleCount {
  id: string;
  /** 给人看的规则名（不含任何值）。 */
  label: string;
  rows: number;
  /** 该规则下各键名的违规行数（只有键名，没有值）。 */
  keys?: Record<string, number>;
  /** 命中的行序号样本（1 起，最多 10 个），供人回页面核对。 */
  sampleRows: number[];
}

export interface BackupDiagSectionReport {
  section: BackupSectionId;
  label: string;
  /** 该段总行数。 */
  rows: number;
  /** 至少中一条规则的行数。 */
  badRows: number;
  rules: BackupRuleCount[];
}

export interface BackupDiagResult {
  ok: boolean;
  /** 自证：本入口只读、未写库、未上传。 */
  readOnly: true;
  wrote: false;
  uploaded: false;
  countedAt: number;
  /** 原样复跑一次「立即备份」的自检（导出→自验），passed=false 时 located 就是新文案里那句定位。 */
  exportSelfCheck: { passed: boolean; located: string | null };
  /** 备份外壳（六段之外）层面的一次性定位。 */
  backupLevel: string[];
  /** 六段逐段读数；movieStates 为 12 条规则族独立计数，其余段为校验器口径的首处定位。 */
  sections: BackupDiagSectionReport[];
  /** 全库合计违规行数（movieStates 口径）。 */
  totalBadRows: number;
  notes: string[];
}

/** 单次扫描读到的原始行；仅在本函数内存在，不外传。 */
type RawRows = Record<(typeof BACKUP_DIAG_SECTIONS)[number], unknown[]>;

/** 只读读六张表；事务模式写死 readonly，被用例钉住。 */
async function readAllSections(): Promise<RawRows> {
  const db = await openMultisiteDatabase();
  const tx = db.transaction([...BACKUP_DIAG_SECTIONS], 'readonly');
  const collected = {} as RawRows;
  try {
    for (const name of BACKUP_DIAG_SECTIONS) collected[name] = await tx.objectStore(name).getAll();
    await tx.done;
    return collected;
  } catch (error) {
    await tx.done.catch(() => {});
    throw error;
  }
}

const SAMPLE_LIMIT = 10;
const VIDEO_RECORD_SOURCE_WIRE_VALUES: readonly string[] = ['emby', 'jellyfin', 'm115drive'];
const REQUIRED_STATE_KEYS: readonly string[] = ['key', 'schemaVersion', 'ref', 'status', 'updatedAt', 'bindingRevision'];
const CONTROLS = /[\u0000-\u001f\u007f]/;
/** 非安全整数的四种成因，只报类别，不报值。 */
type NumberDefect = 'null' | 'float' | 'nan' | 'string-number' | 'negative' | 'overflow' | 'other';

function numberDefect(value: unknown): NumberDefect | undefined {
  if (value === null) return 'null';
  if (typeof value === 'string') return Number.isFinite(Number(value)) ? 'string-number' : 'other';
  if (typeof value !== 'number') return 'other';
  if (Number.isNaN(value)) return 'nan';
  if (!Number.isFinite(value)) return 'overflow';
  if (!Number.isInteger(value)) return 'float';
  if (value < 0) return 'negative';
  if (!Number.isSafeInteger(value)) return 'overflow';
  return undefined;
}

/** 行里是否真的带着某个键：undefined 值不算（导出走 JSON.stringify 会把它整键丢掉）。 */
function has(row: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(row, key) && row[key] !== undefined;
}
/** 一行里「必需键」缺了哪些；只返回键名。 */
function missingRequired(row: Record<string, unknown>): string[] {
  return REQUIRED_STATE_KEYS.filter(key => !has(row, key));
}

/** 校验侧在 version:6 下真正放行的键（含 sv1/sv2 两档），用来数「行外键」。 */
function allowedStateKeys(schemaVersion: unknown): Set<string> {
  const keys = new Set<string>([...REQUIRED_STATE_KEYS, ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base]);
  for (const [gate, gateKeys] of Object.entries(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion)) {
    if (6 >= Number(gate)) for (const key of gateKeys) keys.add(key);
  }
  if (schemaVersion === 2) for (const key of SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only) keys.add(key);
  return keys;
}

/**
 * movieStates 的 12 条规则族独立计数（与校验器同口径，但每行把每条规则都跑一遍）。
 * 规则编号即用户列出的排查清单，逐条对得上。
 */
export function inspectMovieStatesRows(rows: readonly unknown[]): BackupDiagSectionReport {
  const counters = new Map<string, { label: string; rows: Set<number>; keys: Map<string, number> }>();
  const note = (id: string, label: string, index: number, key?: string): void => {
    let counter = counters.get(id);
    if (!counter) { counter = { label, rows: new Set<number>(), keys: new Map<string, number>() }; counters.set(id, counter); }
    counter.rows.add(index);
    if (key !== undefined) counter.keys.set(key, (counter.keys.get(key) ?? 0) + 1);
  };

  rows.forEach((raw, position) => {
    const index = position + 1;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { note('R0-row-shape', '整行不是一条记录（不是对象）', index); return; }
    const row = raw as Record<string, unknown>;
    // R1 必需键缺失
    for (const key of missingRequired(row)) note('R1-required-missing', '缺少必需键', index, key);
    // R11 行外键（两档放行清单之外、本机根本没这个概念的键）；sv2 已知键挂错档走 R13，避免重复计
    const allowed = allowedStateKeys(row.schemaVersion);
    const sv2Known = new Set<string>(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only);
    for (const key of Object.keys(row)) if (!allowed.has(key) && !sv2Known.has(key)) note('R11-unknown-key', '出现校验不放行的键', index, key);
    // 继承专属键挂在 sv1 行上（当前闸口的拒因，单独一族便于核对）
    if (row.schemaVersion !== 2) {
      for (const k of SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only) if (has(row, k)) note('R13-sv2-key-on-sv1', '普通记录带着旧库继承记录专属键', index, k);
    }
    // R2 整数面（Number.isSafeInteger 口径）
    for (const key of ['inheritedAt', 'createdAt', 'updatedAt', 'bindingRevision', 'positionMs', 'durationMs', 'favoritedAt', 'stateRevision']) {
      if (!has(row, key)) continue;
      const minimum = key === 'stateRevision' ? 1 : 0;
      const defect = numberDefect(row[key]);
      if (defect !== undefined) note('R2-integer-invalid', '不是非负安全整数', index, `${key}:${defect}`);
      else if (Number(row[key]) < minimum) note('R2-integer-invalid', '不是非负安全整数', index, `${key}:below-min`);
    }
    // R3 备注：校验器要求非空字符串
    if (has(row, 'userNotes')) {
      const value = row.userNotes;
      if (typeof value !== 'string') note('R3-userNotes', '备注不是字符串', index, 'userNotes:type');
      else if (value.length === 0) note('R3-userNotes', '备注是空字符串（清空备注写成空串）', index, 'userNotes:empty');
    }
    // R4 评分：必须是有限数
    if (has(row, 'userRating')) {
      const value = row.userRating;
      if (typeof value !== 'number' || !Number.isFinite(value)) note('R4-userRating', '评分不是有限数', index, `userRating:${value === null ? 'null' : typeof value}`);
    }
    // R5 播放来源枚举（只报在/不在，不报值）
    if (has(row, 'sourceType')) {
      const value = row.sourceType;
      const inside = typeof value === 'string' && VIDEO_RECORD_SOURCE_WIRE_VALUES.includes(value);
      note(inside ? 'R5-sourceType-ok' : 'R5-sourceType-out-of-enum', inside ? '播放来源在允许清单内（合规）' : '播放来源不在 emby/jellyfin/m115drive 之内', index, inside ? 'sourceType:in' : `sourceType:out:${typeof value}`);
    }
    // R6 三个列表必须是全字符串数组
    for (const key of ['tags', 'userTags', 'actors', 'listIds', 'categories']) {
      if (!has(row, key)) continue;
      const list = row[key];
      if (!Array.isArray(list)) { note('R6-list-not-array', '列表字段不是数组', index, key); continue; }
      if ((list as unknown[]).some(item => typeof item !== 'string')) note('R6-list-item-type', '列表里混进了非字符串条目', index, key);
    }
    // R7 媒体状态覆盖只允许两个键
    if (has(row, 'mediaStateOverrides')) {
      const overrides = row.mediaStateOverrides;
      if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) note('R7-mediaStateOverrides', '媒体状态覆盖不是对象', index, 'mediaStateOverrides');
      else {
        for (const key of Object.keys(overrides as Record<string, unknown>)) if (!['inLibrary', 'realWatched'].includes(key)) note('R7-mediaStateOverrides', '媒体状态覆盖带未知键', index, `mediaStateOverrides.${key}`);
      }
    }
    // R8 清单选择与清单归属必须自洽
    if (has(row, 'listChoices')) {
      const choices = row.listChoices;
      if (!choices || typeof choices !== 'object' || Array.isArray(choices)) note('R8-listChoices', '清单选择不是对象', index, 'listChoices');
      else {
        if (Object.values(choices).some(item => typeof item !== 'boolean')) note('R8-listChoices', '清单选择里有非布尔值', index, 'listChoices:value-type');
        const ids = Array.isArray(row.listIds) ? (row.listIds as unknown[]) : [];
        if (Object.entries(choices as Record<string, unknown>).some(([id, included]) => ids.includes(id) !== (included === true))) note('R8-listChoices', '清单选择与所属清单对不上', index, 'listChoices~listIds');
      }
    }
    // R9 状态选择必须等于状态
    if (has(row, 'statusChoice') && row.statusChoice !== row.status) note('R9-statusChoice', '状态选择与观看状态不一致', index, 'statusChoice~status');
    // R10 类别上限与逐项文本规则
    if (has(row, 'categories') && Array.isArray(row.categories)) {
      const items = row.categories as unknown[];
      if (items.length > 256) note('R10-categories', '类别条目超过 256 项', index, 'categories:count');
      if (new Set(items).size !== items.length) note('R10-categories', '类别里有重复条目', index, 'categories:duplicate');
      for (const item of items) {
        if (typeof item !== 'string') continue;
        if (item.trim().length === 0) { note('R10-categories', '类别里有空条目', index, 'categories:empty-item'); break; }
        if (item.length > 128) { note('R10-categories', '类别单条超过 128 字', index, 'categories:over-length'); break; }
        if (CONTROLS.test(item)) { note('R10-categories', '类别含控制字符', index, 'categories:control-char'); break; }
      }
    }
    if (row.schemaVersion === 2 && typeof row.legacyRecordId === 'string' && typeof row.title === 'string'
      && (row.title.trim().length === 0 || row.title.length > 4096 || CONTROLS.test(row.title))) {
      note('R14-inherited-title', '继承标题超出备份限制（导出时省略）', index, 'title:omitted-on-export');
    }
    // R12 主键必须由 ref 推出（复用仓内 siteMovieKey，不自己重算）
    if (has(row, 'key') && has(row, 'ref')) {
      const ref = row.ref;
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) note('R12-key-vs-ref', '影片身份不是有效对象', index, 'ref');
      else if (row.key !== siteMovieKey(ref as never)) note('R12-key-vs-ref', '记录标识与影片身份对不上', index, 'key~ref');
    }
  });

  const rules: BackupRuleCount[] = [...counters.entries()]
    .filter(([id]) => !id.endsWith('-ok'))
    .map(([id, counter]) => ({
      id,
      label: counter.label,
      rows: counter.rows.size,
      ...(counter.keys.size ? { keys: Object.fromEntries([...counter.keys.entries()].sort((a, b) => b[1] - a[1])) } : {}),
      sampleRows: [...counter.rows].sort((a, b) => a - b).slice(0, SAMPLE_LIMIT),
    }))
    .sort((a, b) => b.rows - a.rows || a.id.localeCompare(b.id));
  const badRows = new Set([...counters.values()].flatMap(counter => [...counter.rows]));
  return { section: 'movieStates', label: SECTION_LABEL.movieStates, rows: rows.length, badRows: badRows.size, rules };
}

/** 合规计数也报出来（R5-sourceType-ok 这类），便于「有几行是好的」这种核对。 */
export function inspectMovieStatesCompliance(rows: readonly unknown[]): Array<{ id: string; rows: number }> {
  const inside = rows.filter(raw => !!raw && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'sourceType')
    && typeof (raw as Record<string, unknown>).sourceType === 'string' && VIDEO_RECORD_SOURCE_WIRE_VALUES.includes(String((raw as Record<string, unknown>).sourceType))).length;
  const outside = rows.filter(raw => !!raw && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'sourceType')
    && !(typeof (raw as Record<string, unknown>).sourceType === 'string' && VIDEO_RECORD_SOURCE_WIRE_VALUES.includes(String((raw as Record<string, unknown>).sourceType)))).length;
  return [{ id: 'sourceType-in-enum', rows: inside }, { id: 'sourceType-out-of-enum', rows: outside }];
}

/** 把校验器的定位结果按段分组（其余五张表用它；movieStates 用上面的独立计数）。 */
function groupIssues(issues: readonly BackupViolation[]): Map<BackupSectionId, BackupViolation[]> {
  const grouped = new Map<BackupSectionId, BackupViolation[]>();
  for (const issue of issues) {
    const list = grouped.get(issue.section) ?? [];
    list.push(issue);
    grouped.set(issue.section, list);
  }
  return grouped;
}

/** 其余五段：每段一条规则族，rows=违规行数，keys=键名计数，sampleRows=行序号样本。 */
function inspectOtherSection(section: BackupSectionId, rows: number, issues: readonly BackupViolation[]): BackupDiagSectionReport {
  const byKey = new Map<string, number>();
  const bad = new Set<number>();
  for (const issue of issues) {
    bad.add(issue.row);
    const key = issue.field ? issue.field.join('.') : section;
    byKey.set(`${key} · ${issue.rule}`, (byKey.get(`${key} · ${issue.rule}`) ?? 0) + 1);
  }
  const rules: BackupRuleCount[] = byKey.size
    ? [{ id: 'validator-first-hit', label: '备份校验在该段的首处不合格（每行报第一条）', rows: bad.size, keys: Object.fromEntries([...byKey].sort((a, b) => b[1] - a[1])), sampleRows: [...bad].sort((a, b) => a - b).slice(0, SAMPLE_LIMIT) }]
    : [];
  return { section, label: SECTION_LABEL[section], rows, badRows: bad.size, rules };
}

/**
 * 跑一次全库只读诊断。默认走本机 IndexedDB；deps 仅供用例注入假数据（生产调用不传）。
 */
export async function diagnoseSourceLibraryBackup(deps: { readSections?: () => Promise<RawRows> } = {}): Promise<BackupDiagResult> {
  const rows = await (deps.readSections ?? readAllSections)();
  /** 导出侧走 JSON.stringify，undefined 值的键会整键丢掉；诊断按同一口径数，才不会报出备份里
   *  其实不存在的问题。只读转换，不回写。 */
  const jsonSafe = <T>(list: readonly T[]): T[] => list.map(row => {
    try { return JSON.parse(JSON.stringify(row)) as T; } catch { return row; }
  });
  for (const name of BACKUP_DIAG_SECTIONS) rows[name] = jsonSafe(rows[name] as unknown[]) as unknown[];
  const shell = {
    format: 'javdb-source-library' as const, version: 6 as const, exportedAt: Date.now(),
    movieStates: normalizeSourceBackupMovieStates(rows.movieStates as SiteMovieRecord[]), sourceHeads: rows.sourceHeads, sourceObservations: rows.sourceObservations,
    sourceSubscriptions: rows.sourceSubscriptions, sourceWorks: rows.sourceWorks, nativeWriteJournal: rows.nativeWriteJournal,
  };
  // 原样复跑一次「立即备份」的自检：读六张表 → 拼成备份 → 走导出侧同一套 JSON 严格解析与校验。
  let selfCheck: BackupDiagResult['exportSelfCheck'] = { passed: true, located: null };
  try {
    validateSourceLibraryBackup(parseSourceBackupJson(JSON.stringify(shell)));
  } catch (error) {
    selfCheck = { passed: false, located: isBackupShapeError(error) ? error.message : '备份在文件层面就没通过检查（不是六张表的行内容问题）' };
  }
  const issues = collectSourceLibraryBackupIssues(shell);
  const grouped = groupIssues(issues);
  const states = inspectMovieStatesRows(rows.movieStates);
  const sections: BackupDiagSectionReport[] = [states, ...BACKUP_DIAG_SECTIONS.filter(name => name !== 'movieStates')
    .map(name => inspectOtherSection(name, (rows[name] as unknown[]).length, grouped.get(name) ?? []))];
  const backupLevel = grouped.get('backup')?.map(formatBackupViolation) ?? [];
  return {
    ok: backupLevel.length === 0 && sections.every(section => section.badRows === 0),
    readOnly: true, wrote: false, uploaded: false, countedAt: Date.now(),
    exportSelfCheck: selfCheck,
    backupLevel,
    sections,
    totalBadRows: states.badRows,
    notes: [
      '本入口只读：只用只读事务读六张表，未写入、未修改、未上传任何数据。',
      '输出只有段名、行序号、键名、规则名与计数，不含任何字段值。',
      '行序号是该段 getAll 返回顺序里的第几条（1 起），不是主键；主键含番号等个人内容，故不显示。',
      'movieStates 按 12 条规则族各数各的（一行可同时中多条）；其余五段按备份校验的首处不合格归并。',
      `合规对照：sourceType 在允许清单内 ${inspectMovieStatesCompliance(rows.movieStates)[0]?.rows ?? 0} 行，不在清单内 ${inspectMovieStatesCompliance(rows.movieStates)[1]?.rows ?? 0} 行。`,
    ],
  };
}
