import { describe, expect, it } from 'vitest';
import { projectSourceFields } from './sourceProjection';
import { sourceMovieKey, type SourceMovieHead } from '../../shared/protocols/sourceMovie';
const head = (site: string, value: string, coverage: 'complete' | 'partial' = 'complete', at = 1): SourceMovieHead => {
  const ref = { siteId: site, kind: 'movie' as const, externalId: 'ONE-001' };
  return { key: sourceMovieKey({ ref, localeHint: 'und' }), ref, sourceUrl: `https://${site}.example/ONE-001`, localeHint: 'und', schemaVersion: 1, revision: 1, observedAt: at, signature: '', fields: { title: { value, coverage } } };
};
describe('confirmed-member source metadata projection', () => {
  it('prefers complete fields and retains all differing candidates regardless of newest capture', () => {
    const result = projectSourceFields([head('aaa', 'short', 'partial', 1000), head('zzz', 'Complete title')]);
    expect(result.title?.selected.value).toBe('Complete title');expect(result.title?.hasDifferences).toBe(true);
    expect(result.title?.candidates.map(c => c.value)).toEqual(['Complete title', 'short']);
  });
  it('is independent of source arrival order, timestamps and a favored site list', () => {
    const a = head('future-site', 'A'), b = head('javdb', 'B');
    const expected = projectSourceFields([a,b]);
    expect(projectSourceFields([{...b, observedAt: 9000}, {...a, observedAt: 2}])).toEqual(expected);
    expect(expected.title?.selected.value).toBe('A');
  });
  it('deduplicates equal values while retaining both sources and partial evidence', () => {
    const result = projectSourceFields([head('a', 'Same'), head('b', 'Same', 'partial')]);
    expect(result.title?.candidates).toHaveLength(1);expect(result.title?.hasDifferences).toBe(false);
    expect(result.title?.selected.sources).toHaveLength(2);expect(result.title?.selected.coverage).toBe('complete');
  });
  it('does not collapse equal actor names with different exact source references', () => {
    const a = head('a', 'Title'), b = head('b', 'Title');
    for (const row of [a,b]) row.fields.actors = { coverage: 'complete', value: [{ ref: { siteId: row.ref.siteId, kind: 'actor', externalId: 'actor' }, name: 'Same actor', url: `https://${row.ref.siteId}.example/star/actor` }] };
    expect(projectSourceFields([a,b]).actors?.hasDifferences).toBe(true);
  });
  it('keeps a complete empty set visible and never invents missing fields or merges historical values', () => {
    const a=head('a','Title');a.fields.actors={coverage:'complete',value:[]};
    const fields=projectSourceFields([a]);expect(fields.actors?.selected.value).toEqual([]);expect(fields.releaseDate).toBeUndefined();
    expect(projectSourceFields([])).toEqual({});
  });
  it('rejects contradictory copies of the same current head rather than using input order', () => {
    expect(() => projectSourceFields([head('same', 'First'), head('same', 'Second')])).toThrow();
  });

});
