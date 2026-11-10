import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSourceSchedulingState, updateSourceSchedulingState } from './sourceSchedulingStore';
import { parseSourceSubscriptionRequest } from '../../shared/protocols/sourceSubscription';
import { SOURCE_SCHEDULING_KEY, parseSourceSchedulingState } from '../../shared/protocols/sourceSubscriptionScheduling';
import { resolveChromeStorageAssetPolicy, getWebDAVRestorableStorageKeys } from '../../shared/dataAssets/assetRegistry';
const storage: Record<string, unknown> = {};
const set = vi.fn(async (value: Record<string, unknown>) => { Object.assign(storage, structuredClone(value)); });
beforeEach(() => {
  delete storage[SOURCE_SCHEDULING_KEY];set.mockClear();
  vi.stubGlobal('chrome', { storage: { local: { get: async () => structuredClone(storage), set } } });
});
describe('device scheduling persistence', () => {
  it('serializes independent updates without dropping an actor', async () => {
    const add = (id: string) => updateSourceSchedulingState(state => ({ ...state, revision: state.revision + 1, entries: [...state.entries, { ref: { siteId: 'javbus', kind: 'actor', externalId: id }, intervalMinutes: 60, revision: state.revision + 1, subscriptionRevision: 1, nextCheckAt: 1 }] }));
    await Promise.all([add('a'), add('b')]);
    expect((await readSourceSchedulingState()).entries.map(entry => entry.ref.externalId)).toEqual(['a', 'b']);
  });
  it('rejects failed writes and recovers the queue without acknowledging lost authorization', async () => {
    set.mockRejectedValueOnce(new Error('quota'));
    await expect(updateSourceSchedulingState(state => ({ ...state, revision: 1 }))).rejects.toThrow('quota');
    expect((await readSourceSchedulingState()).revision).toBe(0);
    await updateSourceSchedulingState(state => ({ ...state, revision: 2 }));expect((await readSourceSchedulingState()).revision).toBe(2);
  });
  it('does not replace corrupt authorization with a successful empty state', async () => {
    storage[SOURCE_SCHEDULING_KEY] = { version: 9 };
    await expect(updateSourceSchedulingState(state => state)).rejects.toThrow();expect(set).not.toHaveBeenCalled();
    expect(storage[SOURCE_SCHEDULING_KEY]).toEqual({ version: 9 });
  });
  it('excludes device execution authorization from backup, restore and Cloud', () => {
    const policy = resolveChromeStorageAssetPolicy(SOURCE_SCHEDULING_KEY)!;
    expect(policy.webdav.backup).toBe(false);expect(policy.webdav.restore).toBe(false);
    expect(policy.cloud.full).toBe(false);expect(policy.cloud.incremental).toBe(false);
    expect(getWebDAVRestorableStorageKeys()).not.toContain(SOURCE_SCHEDULING_KEY);
  });
  it('rejects malformed or oversized activity', () => {
    const activity = { ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' }, name: 'Actor', automatic: true, startedAt: 1, updatedAt: 2, pages: 0 };
    const state = { version: 1, revision: 0, entries: [] };
    for (const patch of [{ name: '' }, { name: '\ud800' }, { name: 'a\n' }, { pages: 1001 }, { automatic: 'yes' }, { extra: true }]) expect(() => parseSourceSchedulingState({ ...state, active: { ...activity, ...patch } })).toThrow();
    expect(parseSourceSchedulingState({ ...state, active: activity }).active?.name).toBe('Actor');
  });
  it('accepts only the explicit schedule choices and rejects extra authorization fields', () => {
    const input = { type: 'SOURCE_SUBSCRIPTION:SCHEDULE', ref: { siteId: 'javbus', kind: 'actor', externalId: 'a' }, expectedRevision: 1 };
    for (const intervalMinutes of [0, 60, 360, 720, 1440]) expect(parseSourceSubscriptionRequest({ ...input, intervalMinutes })).toMatchObject({ intervalMinutes });
    for (const intervalMinutes of [-1, 1, 59, 61, 1441, '60', Infinity, NaN]) expect(() => parseSourceSubscriptionRequest({ ...input, intervalMinutes })).toThrow();
    expect(() => parseSourceSubscriptionRequest({ ...input, intervalMinutes: 60, authorized: true })).toThrow();
  });

});
