/** @file sourceLibraryBackup.ts @description 多站点备份合成样本，无真实来源数据 @module tests/fixtures */
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
export function sourceBackupFixture(siteId = 'future-site') {
  const ref = { siteId, kind: 'movie' as const, externalId: 'ABC-001' };
  const input: SourceMovieInput = { ref, sourceUrl: 'https://source.example/ABC-001', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' }, title: { value: 'Synthetic complete title', coverage: 'complete' } } };
  const partial: SourceMovieInput = { ...input, fields: { title: { value: 'Short title', coverage: 'partial' } } };
  const first = advanceSourceMovie(undefined, input, 1)!;
  const head = advanceSourceMovie(first, partial, 2)!;
  return {
    format: 'javdb-source-library' as const, version: 1 as const, exportedAt: 3,
    movieStates: [{ key: siteMovieKey(ref), schemaVersion: 1 as const, ref, status: 'want' as const, updatedAt: 2, bindingRevision: 1, legacyRecordId: 'synthetic-old-id' }],
    sourceHeads: [head],
    sourceObservations: [input, partial].map((value, i) => ({ key: [head.key, i + 1] as [string, number], headKey: head.key, revision: i + 1, observedAt: i + 1, input: value })),
  };
}
