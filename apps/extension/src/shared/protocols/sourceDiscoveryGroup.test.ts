import { describe, expect, it } from 'vitest';
import { parseSourceSubscriptionRequest } from './sourceSubscription';
import { siteMovieKey } from './siteMovie';
const key = siteMovieKey({ siteId: 'javbus', kind: 'movie', externalId: 'SYN-001' });
const request = () => ({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key, field: 'isRead', value: true, expectedMembers: [{ key, bindingRevision: 1, stateRevision: 0 }] });
describe('group discovery requests', () => {
  it('accepts bounded complete membership and group lists without widening the original messages', () => {
    expect(parseSourceSubscriptionRequest(request())).toEqual(request());
    expect(parseSourceSubscriptionRequest({ type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'unread' })).toEqual({ type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'unread' });
    expect(parseSourceSubscriptionRequest({ ...request(), expectedMembers: [{ key, bindingRevision: 1, stateRevision: null }] })).toMatchObject({ expectedMembers: [{ stateRevision: null }] });
  });
  it('rejects a list-shaped filter without string coercion', () => {
    expect(() => parseSourceSubscriptionRequest({ type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: ['all'] })).toThrow();
  });
  it.each([
    { expectedMembers: [] },
    { expectedMembers: [{ key, bindingRevision: 1, stateRevision: 0 }, { key, bindingRevision: 1, stateRevision: 0 }] },
    { expectedMembers: [{ key, bindingRevision: -1, stateRevision: 0 }] },
    { expectedMembers: [{ key, bindingRevision: 1, stateRevision: -1 }] },
    { expectedMembers: [{ key, bindingRevision: 1, stateRevision: 0, value: true }] },
    { expectedMembers: [{ key: 'bad', bindingRevision: 1, stateRevision: 0 }] },
    { expectedMembers: Array.from({ length: 65 }, (_, n) => ({ key: siteMovieKey({ siteId: 'javbus', kind: 'movie', externalId: String(n) }), bindingRevision: 1, stateRevision: 0 })) },
    { key: 'bad' }, { field: ['isRead'] }, { field: 'watched' }, { value: 1 }, { expectedRevision: 1 },
  ])('rejects invalid group operation %j', patch => { expect(() => parseSourceSubscriptionRequest({ ...request(), ...patch })).toThrow(); });
});

it('accepts the displayed automatic identity token and rejects malformed tokens', () => {
  const action = { ...request(), expectedGroupToken: 'a'.repeat(64) };
  expect(parseSourceSubscriptionRequest(action)).toEqual(action);
  for (const token of ['', 'a'.repeat(63), 'A'.repeat(64), 1, null]) expect(() => parseSourceSubscriptionRequest({ ...action, expectedGroupToken: token })).toThrow();
});
