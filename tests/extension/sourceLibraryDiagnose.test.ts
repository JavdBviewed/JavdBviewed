/**
 * @file sourceLibraryDiagnose.test.ts
 * @description 只读诊断入口的四组约束：逐规则计数、不回显任何值、绝不写库、与校验器口径互校
 * @module tests/extension
 *
 * e1 规则族逐条命中一次，计数与键名对得上（含「sv1 行带继承专属键」这一类，报成专门规则而非通用文案）；
 * e2 隐私钉：行里放可识别的哨兵值，诊断输出的任何角落都不得出现它们；
 * e3 只读钉：假库只允许 readonly 事务，任何写方法被调用直接红；
 * e4 口径互校：诊断判干净的行备份校验必须收，诊断判违规的行备份校验必须拒。
 */
import { describe, expect, it, vi } from 'vitest';
/** 假库用可替换的持有者：vi.mock 会被提升到 import 之前，只能引用 hoisted 出来的槽位。 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({ openMultisiteDatabase: async () => holder.db as never }));
import { inspectMovieStatesRows, diagnoseSourceLibraryBackup, BACKUP_DIAG_SECTIONS } from '../../apps/extension/src/features/workMetadata/sourceLibraryDiagnose';
import { validateSourceLibraryBackup, SITE_MOVIE_BACKUP_OPTIONAL_KEYS } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';

const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const key = siteMovieKey(ref);

/** 干净基线行：单行能通过备份校验，用作各规则的对照组。 */
function cleanRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { key, schemaVersion: 1, ref, status: 'viewed', updatedAt: 1700000000000, bindingRevision: 2, legacyRecordId: 'L-1', ...overrides };
}
/** 另一条主键（同一份备份里标识不许重复，用于多行用例）。 */
function secondRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const ref2 = { siteId: 'javdb', kind: 'movie' as const, externalId: 'ABC123' };
  return { key: siteMovieKey(ref2), schemaVersion: 1, ref: ref2, status: 'viewed', updatedAt: 1700000000000, bindingRevision: 2, legacyRecordId: 'L-2', ...extra };
}
/** 带继承标记的干净行（sv2 档才允许继承面字段）。 */
function inheritedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return cleanRow({ schemaVersion: 2, bindingRevision: 0, inheritedAt: 1600000900000, ...overrides });
}
function shell(movieStates: unknown[]): Record<string, unknown> {
  return { format: 'javdb-source-library', version: 6, exportedAt: 1700000000000, movieStates, sourceHeads: [], sourceObservations: [], sourceSubscriptions: [], sourceWorks: [], nativeWriteJournal: [] };
}
function rulesOf(rows: unknown[]): Map<string, { rows: number; keys?: Record<string, number> }> {
  return new Map(inspectMovieStatesRows(rows).rules.map(rule => [rule.id, { rows: rule.rows, ...(rule.keys ? { keys: rule.keys } : {}) }]));
}
/** 删键（模拟导出时该键根本不存在，而不是值为 undefined）。 */
function without(row: Record<string, unknown>, name: string): Record<string, unknown> {
  const next = { ...row };
  delete next[name];
  return next;
}

describe('e1. 规则族逐条命中并给出键名', () => {
  it('e1a 干净行不产生任何违规', () => {
    const report = inspectMovieStatesRows([cleanRow(), secondRow({ schemaVersion: 2, bindingRevision: 0, inheritedAt: 1600000900000 })]);
    expect(report).toMatchObject({ section: 'movieStates', rows: 2, badRows: 0 });
    expect(report.rules).toEqual([]);
  });

  const cases: Array<[string, string | null, unknown[]]> = [
    ['R1-required-missing', 'updatedAt', [without(cleanRow(), 'updatedAt')]],
    ['R2-integer-invalid', 'updatedAt:float', [cleanRow({ updatedAt: 1700000000000.5 })]],
    ['R2-integer-invalid', 'bindingRevision:null', [cleanRow({ bindingRevision: null })]],
    ['R2-integer-invalid', 'updatedAt:string-number', [cleanRow({ updatedAt: '1700000000000' })]],
    ['R2-integer-invalid', 'updatedAt:negative', [cleanRow({ updatedAt: -5 })]],
    ['R3-userNotes', 'userNotes:empty', [inheritedRow({ userNotes: '' })]],
    ['R4-userRating', 'userRating:null', [inheritedRow({ userRating: null })]],
    ['R5-sourceType-out-of-enum', 'sourceType:out:string', [inheritedRow({ sourceType: 'onedrive' })]],
    ['R6-list-item-type', 'tags', [inheritedRow({ tags: ['ok', 3] })]],
    ['R6-list-not-array', 'actors', [inheritedRow({ actors: '单个演员' })]],
    ['R7-mediaStateOverrides', 'mediaStateOverrides.in115', [inheritedRow({ mediaStateOverrides: { inLibrary: true, in115: true } })]],
    ['R8-listChoices', 'listChoices~listIds', [cleanRow({ listChoices: { 'L1': true }, listIds: [] })]],
    ['R9-statusChoice', 'statusChoice~status', [cleanRow({ statusChoice: 'want' })]],
    ['R10-categories', 'categories:duplicate', [inheritedRow({ categories: ['g1', 'g1'] })]],
    ['R10-categories', 'categories:empty-item', [inheritedRow({ categories: ['  '] })]],
    ['R10-categories', 'categories:over-length', [inheritedRow({ categories: ['长'.repeat(129)] })]],
    ['R10-categories', 'categories:count', [inheritedRow({ categories: Array.from({ length: 257 }, (_v, i) => `g${i}`) })]],
    ['R11-unknown-key', 'someFutureField', [cleanRow({ someFutureField: 1 })]],
    ['R12-key-vs-ref', 'key~ref', [cleanRow({ key: '[["site",1,"javbus","movie","OTHER"]]' })]],
    ['R13-sv2-key-on-sv1', 'userRating', [cleanRow({ userRating: 8 })]],
    ['R0-row-shape', null, ['不是记录']],
  ];
  it.each(cases)('e1b %s 命中 %s', (id, expectedKey, rows) => {
    const hit = rulesOf(rows).get(id);
    expect(hit, `${id} 没有报出来`).toBeDefined();
    expect(hit?.rows).toBe(1);
    if (expectedKey !== null) expect(Object.keys(hit?.keys ?? {}), `${id} 报出的键名不含 ${expectedKey}`).toContain(expectedKey);
  });

  it('e1c 一行同时中多条规则时分别计数，行序号可定位', () => {
    const report = inspectMovieStatesRows([cleanRow({ userRating: 8, userNotes: 'ok', statusChoice: 'want' })]);
    expect(report.badRows).toBe(1);
    expect(report.rules.map(rule => rule.id).sort()).toEqual(['R13-sv2-key-on-sv1', 'R9-statusChoice']);
    expect(report.rules.find(rule => rule.id === 'R11-unknown-key'), '已知键挂错档不该再算行外键').toBeUndefined();
    expect(report.rules.find(rule => rule.id === 'R13-sv2-key-on-sv1')?.sampleRows).toEqual([1]);
  });
});

describe('e2. 隐私钉：诊断输出不得包含任何字段值', () => {
  const sentinels = [
    'SENTINEL-CODE-999', 'SENTINEL标题内容', 'SENTINEL用户备注', 'SENTINEL-label',
    'https://private.invalid/secret-path', 'SENTINEL-legacy-id-777',
  ];
  function privateRows(): Record<string, unknown>[] {
    return [
      cleanRow({ title: sentinels[1], userNotes: sentinels[2], legacyRecordId: sentinels[5], listIds: [sentinels[3]], categories: [sentinels[3]] }),
      inheritedRow({ tags: [sentinels[2]], actors: [sentinels[1]], userRating: 9, sourceId: sentinels[5], mediaStateOverrides: { evil: sentinels[3] } }),
      { key: siteMovieKey({ siteId: 'javbus', kind: 'movie', externalId: sentinels[0] }), schemaVersion: 1, ref: { siteId: 'javbus', kind: 'movie', externalId: sentinels[0] }, status: 'viewed', updatedAt: 1, bindingRevision: 1, url: sentinels[4] },
      // 下面两行专门让「带值文案」的规则族都跑起来：R3（空备注）、R11（行外键）、R2（各种坏数字）、R4、R5、R6、R7、R8、R9、R10、R12、R13
      inheritedRow({ userNotes: '', title: sentinels[1], createdAt: 1.5, positionMs: '7', durationMs: null, userRating: 'SENTINEL评分' as unknown as number, tags: [sentinels[2]], actors: [sentinels[1]], categories: [''], sourceType: sentinels[3] as 'emby', mediaStateOverrides: { evil: sentinels[2] }, listChoices: { [sentinels[3]]: 1 as unknown as boolean } }),
      { key: 'SENTINEL-OTHER-KEY', schemaVersion: 1, ref: { siteId: 'javbus', kind: 'movie', externalId: 'OTHER' }, status: 'viewed', updatedAt: 1, bindingRevision: 1, title: sentinels[1], privateNote: sentinels[2], legacyRecordId: sentinels[5], bogus: sentinels[4] },
    ];
  }
  it('e2a 违规清单里只有段名/序号/键名/规则名，没有一个值', () => {
    const report = inspectMovieStatesRows(privateRows());
    const dump = JSON.stringify(report);
    for (const sentinel of sentinels) expect(dump, `诊断输出泄漏了值：${sentinel.slice(0, 8)}…`).not.toContain(sentinel);
    expect(report.badRows).toBeGreaterThan(0);
  });
  it('e2b 全库诊断结果同样不含值', async () => {
    holder.db = fakeDb(privateRows());
    const result = await diagnoseSourceLibraryBackup();
    holder.db = null;
    const dump = JSON.stringify(result);
    for (const sentinel of sentinels) expect(dump, `诊断结果泄漏了值：${sentinel.slice(0, 8)}…`).not.toContain(sentinel);
  });
  it('e2c 白名单常量本身不含值面泄漏（只列键名）', () => {
    const flat = [...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.base, ...SITE_MOVIE_BACKUP_OPTIONAL_KEYS.sv2Only, ...Object.values(SITE_MOVIE_BACKUP_OPTIONAL_KEYS.byVersion).flat()];
    expect(flat.every(name => /^[a-zA-Z]+$/.test(name))).toBe(true);
  });
});

/** 假库：记录事务模式与所有被调用过的 store 方法名；只允许 readonly。 */
function fakeDb(movieStates: unknown[]) {
  const calls: string[] = [];
  const modes: string[] = [];
  const rows: Record<string, unknown[]> = { movieStates, sourceHeads: [], sourceObservations: [], sourceSubscriptions: [], sourceWorks: [], nativeWriteJournal: [] };
  const store = (name: string) => ({
    getAll: async () => { calls.push(`${name}.getAll`); return rows[name] ?? []; },
    put: async () => { calls.push(`${name}.put`); },
    add: async () => { calls.push(`${name}.add`); },
    delete: async () => { calls.push(`${name}.delete`); },
    clear: async () => { calls.push(`${name}.clear`); },
  });
  const db = {
    transaction: (_stores: unknown, mode?: string) => {
      modes.push(String(mode));
      return { objectStore: store, done: Promise.resolve() };
    },
  };
  return Object.assign(db, { calls, modes });
}

describe('e3. 只读钉：诊断绝不写库', () => {
  it('e3a 六张表都只开 readonly 事务，只用 getAll', async () => {
    const db = fakeDb([cleanRow()]);
    holder.db = db;
    const result = await diagnoseSourceLibraryBackup();
    holder.db = null;
    expect(db.modes.length).toBeGreaterThan(0);
    expect([...new Set(db.modes)]).toEqual(['readonly']);
    expect(db.calls.filter(name => /\.(put|add|delete|clear)$/.test(name))).toEqual([]);
    expect(db.calls.filter(name => name.endsWith('.getAll'))).toHaveLength(BACKUP_DIAG_SECTIONS.length);
    expect(result).toMatchObject({ readOnly: true, wrote: false, uploaded: false });
  });
});

describe('e4. 与备份校验器口径互校', () => {
  const badRows: Array<[string, unknown[]]> = [
    ['备注写成空串', [inheritedRow({ userNotes: '' })]],
    ['播放来源越域', [inheritedRow({ sourceType: 'onedrive' })]],
    ['类别重复', [inheritedRow({ categories: ['g1', 'g1'] })]],
    ['sv1 行带继承专属键', [cleanRow({ userRating: 8 })]],
    ['校验不放行的键', [cleanRow({ someFutureField: 1 })]],
    ['时间是浮点', [cleanRow({ updatedAt: 1.5 })]],
    ['清单选择与所属清单对不上', [cleanRow({ listChoices: { 'L1': true }, listIds: [] })]],
  ];
  it.each(badRows)('e4a 诊断判违规的行（%s），备份校验必须拒', (_label, rows) => {
    expect(inspectMovieStatesRows(rows).badRows).toBeGreaterThan(0);
    expect(() => validateSourceLibraryBackup(shell(rows))).toThrow();
  });
  it('e4b 诊断判干净的行，备份校验必须收', () => {
    const rows = [cleanRow({ title: '甲', listIds: ['L1'], listChoices: { 'L1': true } }), secondRow({ schemaVersion: 2, bindingRevision: 0, inheritedAt: 1600000900000, tags: ['T'], actors: ['A'], createdAt: 1500000000000, positionMs: 1000, durationMs: 9000 })];
    expect(inspectMovieStatesRows(rows).badRows).toBe(0);
    expect(() => validateSourceLibraryBackup(shell(rows))).not.toThrow();
  });
  it('e4c 全库诊断会把「立即备份」的自检结果原样带回来', async () => {
    const db = fakeDb([inheritedRow({ sourceType: 'onedrive' })]);
    holder.db = db;
    const result = await diagnoseSourceLibraryBackup();
    holder.db = null;
    expect(result.ok).toBe(false);
    expect(result.exportSelfCheck.passed).toBe(false);
    expect(result.exportSelfCheck.located).toContain('播放来源');
    expect(result.exportSelfCheck.located).toContain('影片状态');
    expect(result.exportSelfCheck.located).toContain('第 1 行');
  });
  it('e4d 重复类别和不合规继承标题经导出归一后，自检与实际备份一致', async () => {
    const db = fakeDb([inheritedRow({ categories: ['g1', 'g1'], title: `${'x'.repeat(5000)}\u0001` })]);
    holder.db = db;
    const result = await diagnoseSourceLibraryBackup();
    holder.db = null;
    expect(result.totalBadRows).toBeGreaterThan(0);
    expect(result.exportSelfCheck).toEqual({ passed: true, located: null });
  });
});

describe('e5. 控制台入口挂载与只读自证', () => {
  it('e5a 入口幂等挂载，且只是个只读调用包装', async () => {
    const holderLocal = { installed: false };
    holder.db = fakeDb([cleanRow()]);
    const entry = await import('../../apps/extension/src/dashboard/backupDiagEntry');
    const host = {} as Window;
    expect(holderLocal.installed).toBe(false);
    entry.installBackupDiagConsoleEntry(host);
    const first = host.__JAVDB_BACKUP_DIAG__;
    expect(typeof first).toBe('function');
    entry.installBackupDiagConsoleEntry(host);
    expect(host.__JAVDB_BACKUP_DIAG__).toBe(first);
    const result = await (first as () => Promise<unknown>)();
    holder.db = null;
    expect(result).toMatchObject({ readOnly: true, wrote: false, uploaded: false });
  });
});
