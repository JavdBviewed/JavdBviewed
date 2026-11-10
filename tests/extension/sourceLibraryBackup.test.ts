/** @file sourceLibraryBackup.test.ts @description 本地备份完整性与未知站点保留 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { parseSourceLibraryBackup, validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { parseSourceBackupJson } from '../../apps/extension/src/features/workMetadata/sourceBackupJson';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
describe('source library backup', () => {
  it('roundtrips an unregistered site, explicit association and a complete baseline after partial capture', () => {
    const backup = sourceBackupFixture();
    expect(parseSourceLibraryBackup(JSON.stringify(backup))).toEqual(backup);
    expect(backup.sourceHeads[0].fields.title?.value).toBe('Synthetic complete title');
  });
  it('preserves independent list membership including unknown-site records', () => {
    const backup = sourceBackupFixture();backup.movieStates[0].listIds = ['local-a', 'local-b'];
    expect(parseSourceLibraryBackup(JSON.stringify(backup)).movieStates[0].listIds).toEqual(['local-a', 'local-b']);
  });
  it('accepts empty snapshots and property order differences', () => {
    expect(validateSourceLibraryBackup({ sourceObservations: [], sourceHeads: [], movieStates: [], exportedAt: 0, version: 1, format: 'javdb-source-library' }).movieStates).toEqual([]);
    const backup = sourceBackupFixture();
    const head = backup.sourceHeads[0];
    head.fields = { title: head.fields.title, code: head.fields.code };
    expect(validateSourceLibraryBackup(backup)).toEqual(backup);
  });
  it.each([
    ['duplicate list membership', (v: any) => { v.movieStates[0].listIds = ['L', 'L']; }],
    ['invalid list membership', (v: any) => { v.movieStates[0].listIds = ['']; }],
    ['wrong format', (v: any) => { v.format = 'other'; }],
    ['unknown version', (v: any) => { v.version = 3; }],
    ['extra credentials', (v: any) => { v.cookies = ['private']; }],
    ['duplicate state', (v: any) => { v.movieStates.push(v.movieStates[0]); }],
    ['wrong state key', (v: any) => { v.movieStates[0].key = 'wrong'; }],
    ['invalid binding', (v: any) => { v.movieStates[0].bindingRevision = -1; }],
    ['invalid status', (v: any) => { v.movieStates[0].status = 'other'; }],
    ['duplicate head', (v: any) => { v.sourceHeads.push(v.sourceHeads[0]); }],
    ['missing history', (v: any) => { v.sourceObservations.shift(); }],
    ['duplicate observation', (v: any) => { v.sourceObservations.push(v.sourceObservations[0]); }],
    ['orphan history', (v: any) => { v.sourceHeads = []; }],
    ['wrong observation identity', (v: any) => { v.sourceObservations[0].input.ref.externalId = 'OTHER-001'; }],
    ['forged head', (v: any) => { v.sourceHeads[0].fields.title.value = 'forged'; }],
    ['forged signature', (v: any) => { v.sourceHeads[0].signature = 'forged'; }],
    ['no-op observation', (v: any) => { v.sourceObservations[1].input = structuredClone(v.sourceObservations[0].input); }],
    ['secret URL', (v: any) => { v.sourceObservations[0].input.sourceUrl += '?token=synthetic'; }],
  ])('rejects %s before publishing any records', (_label, mutate) => {
    const backup = structuredClone(sourceBackupFixture()); mutate(backup);
    expect(() => validateSourceLibraryBackup(backup)).toThrow();
  });
  it.each([
    '{"format":1,"for\\u006dat":2}', '{"x":{"a":1,"a":2}}', '{"x":"\\ud800"}',
    '{"x":1e999}', '{} {}', '\ufeff{}', '{"revision":1.00000000000000001}', '{"revision":9007199254740992}',
  ])('rejects malformed raw JSON without silently losing information: %s', text => {
    expect(() => parseSourceBackupJson(text)).toThrow();
  });
  it('rejects a duplicate status even though ordinary JSON.parse would produce a valid record', () => {
    const text = JSON.stringify(sourceBackupFixture()).replace('"status":"want"', '"status":"viewed","status":"want"');
    expect(() => validateSourceLibraryBackup(JSON.parse(text))).not.toThrow();
    expect(() => parseSourceLibraryBackup(text)).toThrow();
  });
  it('accepts escaped keys, paired Unicode and a BOM inside a string', () => {
    const text = '{"a\\u0062": [true, false, null, -1.25, "\\ud83d\\ude00", "\\ufeff"]}';
    expect(parseSourceBackupJson(text)).toEqual(JSON.parse(text));
  });
  it('does not mutate the supplied object and refuses excessively nested input', () => {
    const original = sourceBackupFixture(); const parsed = validateSourceLibraryBackup(original);
    parsed.movieStates[0].status = 'viewed'; expect(original.movieStates[0].status).toBe('want');
    expect(() => parseSourceLibraryBackup('['.repeat(40) + '0' + ']'.repeat(40))).toThrow();
  });
});
