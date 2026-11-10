import { describe, expect, it } from 'vitest';
import { changeSubscription, startScan, advanceScan, mergeDiscovery, changeDiscoveryState } from './state';
import { actorKey, type ActorRef, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
import type { SourceMovieInput } from '../../shared/protocols/sourceMovie';
const actor = (id: string, siteId = 'javbus'): ActorRef => ({ siteId, kind: 'actor', externalId: id });
const input = (ref = actor('a')) => ({ ref, name: 'Synthetic actor', url: `https://${ref.siteId}.test/star/${ref.externalId}`, enabled: true, removed: false, expectedRevision: 0 });
const movie = (id = 'ABC-123', siteId = 'javbus'): SourceMovieInput => ({ ref: { siteId, kind: 'movie', externalId: id }, sourceUrl: `https://${siteId}.test/${id}`, localeHint: 'und', fields: { title: { value: id, coverage: 'partial' } } });
const create = (ref = actor('a')) => changeSubscription(undefined, input(ref), 10);
const begin = (sub = create(), run = 'run-1') => startScan(sub, sub.revision, run, false, 11);
it('retains complete fields and does not relabel old values into another language', () => {
  const original = movie(); original.fields.title = { value: 'Complete title', coverage: 'complete' };
  const first = mergeDiscovery(undefined, create(), original, 1);
  expect(mergeDiscovery(first, create(), movie(), 2).movie.fields.title?.value).toBe('Complete title');
  const other = { ...movie(), localeHint: 'en' };
  expect(mergeDiscovery(first, create(), other, 3).movie.localeHint).toBe('und');
});
describe('source actor subscriptions and discoveries', () => {
  it('keeps exact actors separate across sites and revisions fences removal and resubscription', () => {
    expect(actorKey(actor('a'))).not.toBe(actorKey(actor('a', 'future-site')));
    const original = create();
    const removed = changeSubscription(original, { ...input(), removed: true, expectedRevision: 1 }, 20);
    expect(removed).toMatchObject({ revision: 2, enabled: false, removedAt: 20 });
    expect(() => changeSubscription(removed, input(), 30)).toThrow();
    const restored = changeSubscription(removed, { ...input(), expectedRevision: 2 }, 30);
    expect(restored.revision).toBe(3); expect(restored.removedAt).toBeUndefined();
  });
  it('rejects pages from paused, cancelled and superseded runs without accepting their checkpoint', () => {
    const sub = begin();
    const paused = changeSubscription(sub, { ...input(), enabled: false, expectedRevision: 1 }, 12);
    expect(() => advanceScan(paused, 1, 'run-1', sub.url, undefined, 13)).toThrow();
    const cancelled = changeSubscription(sub, { ...input(), removed: true, expectedRevision: 1 }, 12);
    expect(() => advanceScan(cancelled, 1, 'run-1', sub.url, undefined, 13)).toThrow();
    const restarted = startScan(sub, 1, 'run-2', true, 13);
    expect(() => advanceScan(restarted, 1, 'run-1', sub.url, undefined, 14)).toThrow();
  });
  it('resumes the persisted next page after restart and rejects loops or unexpected pages', () => {
    const sub = begin(); const secondUrl = sub.url + '/2';
    const first = advanceScan(sub, 1, 'run-1', sub.url, secondUrl, 12);
    const resumed = startScan(structuredClone(first), 1, 'new-worker-run', false, 13);
    expect(resumed.scan?.nextUrl).toBe(secondUrl);
    expect(() => advanceScan(resumed, 1, 'new-worker-run', sub.url, undefined, 14)).toThrow();
    expect(() => advanceScan(resumed, 1, 'new-worker-run', secondUrl, sub.url, 14)).toThrow();
    const done = advanceScan(resumed, 1, 'new-worker-run', secondUrl, undefined, 14);
    expect(done.scan).toMatchObject({ status: 'complete', pages: 2, visited: [sub.url, secondUrl] });
    expect(done.lastCheckedAt).toBe(14);
    expect(startScan(done, 1, 'fresh', false, 15).scan?.nextUrl).toBe(sub.url);
  });
  it('merges exact source edges without resetting read, hidden or first discovery', () => {
    const first = mergeDiscovery(undefined, create(), movie(), 15);
    const read = changeDiscoveryState(first, 'isRead', true, 0, 16);
    const hidden = changeDiscoveryState(read, 'isHidden', true, 1, 17);
    const second = mergeDiscovery(hidden, create(actor('b')), movie(), 30);
    expect(second).toMatchObject({ discoveredAt: 15, isRead: true, isHidden: true, stateRevision: 2 });
    expect(second.sources.map(s => s.subscriptionKey)).toEqual([actorKey(actor('a')), actorKey(actor('b'))]);
    expect(mergeDiscovery(second, create(), movie(), 40).sources).toHaveLength(2);
    expect(() => mergeDiscovery(second, create(actor('a', 'future-site')), movie('ABC-123', 'future-site'), 40)).toThrow();
    expect(() => changeDiscoveryState(second, 'isRead', false, 0, 40)).toThrow();
  });
  it('preserves descriptive fields absent from a later page and never mutates caller data', () => {
    const first = mergeDiscovery(undefined, create(), movie(), 15);
    const next = mergeDiscovery(first, create(), { ...movie(), fields: {} }, 20);
    expect(next.movie.fields.title).toEqual(first.movie.fields.title);
    expect(first.updatedAt).toBe(15);
    expect(() => startScan({ ...create(), revision: Number.MAX_SAFE_INTEGER } as SourceSubscription, 1, 'run', false, 20)).toThrow();
  });
});
