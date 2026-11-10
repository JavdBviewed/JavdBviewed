import { describe, expect, it } from 'vitest';
import { validateSourceLibraryBackup } from '../workMetadata/backup';
import { changeSubscription, startScan, mergeDiscovery } from './state';
const ref = { siteId: 'future-site', kind: 'actor', externalId: 'actor' } as const;
function fixture() {
  const sub = startScan(changeSubscription(undefined, { ref, name: 'Synthetic actor', url: 'https://future.test/star/actor', enabled: true, removed: false, expectedRevision: 0 }, 1), 1, 'saved-run', false, 2);
  const work = mergeDiscovery(undefined, sub, { ref: { siteId: ref.siteId, kind: 'movie', externalId: 'M-001' }, sourceUrl: 'https://future.test/M-001', localeHint: 'und', fields: { title: { value: 'Synthetic', coverage: 'partial' } } }, 3);
  work.isRead = true; work.isHidden = true;
  return { format: 'javdb-source-library', version: 2, exportedAt: 4, movieStates: [], sourceHeads: [], sourceObservations: [], sourceSubscriptions: [sub], sourceWorks: [work] };
}
describe('subscription backup shape', () => {
  it('preserves unknown-site actors, checkpoints and read/hidden discoveries without a registered adapter', () => {
    const data = fixture(); expect(validateSourceLibraryBackup(data)).toEqual(data);
  });
  it.each([
    ['orphan source', (data: ReturnType<typeof fixture>) => { data.sourceSubscriptions = []; }],
    ['duplicate subscription', (data: ReturnType<typeof fixture>) => { data.sourceSubscriptions.push(data.sourceSubscriptions[0]); }],
    ['duplicate work', (data: ReturnType<typeof fixture>) => { data.sourceWorks.push(data.sourceWorks[0]); }],
    ['forged movie key', (data: ReturnType<typeof fixture>) => { data.sourceWorks[0].key = 'bad'; }],
    ['foreign checkpoint origin', (data: ReturnType<typeof fixture>) => { data.sourceSubscriptions[0].scan!.nextUrl = 'https://wrong.test/star/actor'; }],
    ['credential in checkpoint', (data: ReturnType<typeof fixture>) => { data.sourceSubscriptions[0].scan!.nextUrl += '?token=test'; }],
    ['duplicate actor edge', (data: ReturnType<typeof fixture>) => { data.sourceWorks[0].sources.push(data.sourceWorks[0].sources[0]); }],
    ['invalid state revision', (data: ReturnType<typeof fixture>) => { data.sourceWorks[0].stateRevision = -1; }],
  ])('rejects %s before any import', (_label, mutate) => { const data = fixture(); mutate(data); expect(() => validateSourceLibraryBackup(data)).toThrow(); });
  it('still accepts version1 and rejects invented v1 subscription sections', () => {
    const data = fixture(); const { sourceSubscriptions, sourceWorks, ...old } = data;
    expect(validateSourceLibraryBackup({ ...old, version: 1 }).version).toBe(1);
    expect(() => validateSourceLibraryBackup({ ...data, version: 1 })).toThrow();
  });
});
