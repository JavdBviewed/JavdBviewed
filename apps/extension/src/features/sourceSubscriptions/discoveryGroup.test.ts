import { describe, expect, it } from 'vitest';
import { changeDiscoveryState, changeSubscription, mergeDiscovery } from './state';
import { projectDiscoveryState } from './discoveryGroup';
import { validateDiscoveredWork, type SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
function work(siteId = 'javbus'): SourceDiscoveredWork {
  const subscription = changeSubscription(undefined, { ref: { siteId, kind: 'actor', externalId: 'actor' }, name: 'Synthetic actor', url: `https://${siteId}.test/star/actor`, enabled: true, removed: false, expectedRevision: 0 }, 1);
  return mergeDiscovery(undefined, subscription, { ref: { siteId, kind: 'movie', externalId: 'SYN-001' }, sourceUrl: `https://${siteId}.test/SYN-001`, localeHint: 'und', fields: { title: { value: 'Synthetic movie', coverage: 'partial' } } }, 2);
}
describe('discovery state choices and group projection', () => {
  it('does not let a new default false or a choice in the other dimension veto a read choice', () => {
    const read = changeDiscoveryState(work(), 'isRead', true, 0, 3);
    const other = changeDiscoveryState(work('missav'), 'isHidden', false, 0, 3);
    expect(read.stateChoices).toEqual({ isRead: true });
    expect(projectDiscoveryState([read, work('future-site'), other])).toEqual({ isRead: true, isHidden: false, conflicts: { isRead: false, isHidden: false } });
  });
  it('keeps explicit true/false conflicts unread and visible without discarding either decision', () => {
    let first = changeDiscoveryState(work(), 'isRead', true, 0, 3);
    first = changeDiscoveryState(first, 'isHidden', true, 1, 4);
    let second = changeDiscoveryState(work('missav'), 'isRead', false, 0, 3);
    second = changeDiscoveryState(second, 'isHidden', false, 1, 4);
    expect(projectDiscoveryState([first, second])).toEqual({ isRead: false, isHidden: false, conflicts: { isRead: true, isHidden: true } });
    expect(projectDiscoveryState([second, first])).toEqual(projectDiscoveryState([first, second]));
  });
  it('retains per-dimension choices during a later discovery and backup validation', () => {
    const previous = changeDiscoveryState(work(), 'isRead', false, 0, 3);
    const sub = changeSubscription(undefined, { ref: { siteId: 'javbus', kind: 'actor', externalId: 'second' }, name: 'Second actor', url: 'https://javbus.test/star/second', enabled: true, removed: false, expectedRevision: 0 }, 4);
    const next = mergeDiscovery(previous, sub, previous.movie, 5);
    expect(next.stateChoices).toEqual({ isRead: false });
    expect(next.sources).toHaveLength(2);
    expect(() => validateDiscoveredWork(next)).not.toThrow();
  });
  it('conservatively preserves old explicit false when its dimension history is unavailable', () => {
    const legacy = { ...work('missav'), isRead: false, isHidden: true, stateRevision: 2 };
    const read = changeDiscoveryState(work(), 'isRead', true, 0, 3);
    expect(projectDiscoveryState([read, legacy])).toMatchObject({ isRead: false, isHidden: true, conflicts: { isRead: true, isHidden: false } });
    const changed = changeDiscoveryState(legacy, 'isHidden', false, 2, 5);
    expect(changed.stateChoices).toEqual({ isRead: false, isHidden: false });
  });
  it('distinguishes an explicit false set on a fresh record from no operation', () => {
    const hidden = changeDiscoveryState(work(), 'isHidden', true, 0, 3);
    expect(projectDiscoveryState([hidden, work('missav')]).isHidden).toBe(true);
    const visible = changeDiscoveryState(work('missav'), 'isHidden', false, 0, 3);
    expect(projectDiscoveryState([hidden, visible])).toMatchObject({ isHidden: false, conflicts: { isHidden: true } });
  });
  it.each([
    { stateChoices: { isRead: true }, isRead: false, stateRevision: 1 },
    { stateChoices: { isRead: false }, stateRevision: 0 },
    { stateChoices: { extra: true }, stateRevision: 1 },
    { stateChoices: { isRead: 'true' }, stateRevision: 1 },
    { stateChoices: null, stateRevision: 1 },
    { stateChoices: {}, isRead: true, stateRevision: 1 },
  ])('rejects inconsistent or malformed choices before restoration: %j', patch => {
    expect(() => validateDiscoveredWork({ ...work(), ...patch })).toThrow();
  });
  it('leaves persisted read/hidden booleans and choices unchanged on stale action', () => {
    const before = changeDiscoveryState(work(), 'isRead', true, 0, 3);
    const snapshot = structuredClone(before);
    expect(() => changeDiscoveryState(before, 'isRead', false, 0, 4)).toThrow();
    expect(before).toEqual(snapshot);
  });
});
