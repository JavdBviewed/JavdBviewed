import { beforeEach, describe, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), settings: vi.fn(), groups: vi.fn(), groupUpdate: vi.fn() }));
vi.mock('../../utils/storage', () => ({ getSettings: io.settings }));
vi.mock('../../platform/storage/sourceSubscriptionStore', () => ({ readSourceSubscription: io.read, updateSourceSubscription: io.update, commitSourceDiscoveryPage: vi.fn(), listSourceSubscriptions: vi.fn(), listSourceDiscoveries: vi.fn(), updateSourceDiscovery: vi.fn() }));
vi.mock('../../platform/storage/sourceDiscoveryGroupStore', () => ({ listSourceDiscoveryGroups: io.groups, updateSourceDiscoveryGroup: io.groupUpdate }));
import { handleSourceSubscription } from './sourceSubscriptionMessageRouter';
const ref = { siteId: 'javbus', kind: 'actor', externalId: 'a' };
const sender = { id: 'test', frameId: 0, tab: { id: 1 }, url: 'https://www.javbus.com/star/a', origin: 'https://www.javbus.com' } as chrome.runtime.MessageSender;
beforeEach(() => { io.read.mockReset().mockResolvedValue(undefined);io.update.mockReset();io.settings.mockResolvedValue({});vi.stubGlobal('chrome', { runtime: { id: 'test', getURL: (path: string) => `chrome-extension://test/${path}` }, tabs: { get: vi.fn(async () => ({ url: sender.url })) } }); });
describe('source subscription sender authority', () => {
  it('allows only the exact current actor and top frame to read its subscription', async () => {
    expect((await handleSourceSubscription({ type: 'SOURCE_SUBSCRIPTION:GET', ref }, sender)).success).toBe(true);
    for (const other of [{ ...sender, frameId: 1 }, { ...sender, id: 'foreign' }, { ...sender, origin: 'https://evil.test' }, { ...sender, url: 'https://www.javbus.com/star/b' }]) {
      expect((await handleSourceSubscription({ type: 'SOURCE_SUBSCRIPTION:GET', ref }, other)).success).toBe(false);
    }
    expect(io.read).toHaveBeenCalledTimes(1);
  });
  it('does not allow a content page to enumerate, scan or change arbitrary actor URLs', async () => {
    for (const request of [{ type: 'SOURCE_SUBSCRIPTION:RUNTIME' }, { type: 'SOURCE_SUBSCRIPTION:SCHEDULE', ref, expectedRevision: 1, intervalMinutes: 60 }, { type: 'SOURCE_SUBSCRIPTION:LIST' }, { type: 'SOURCE_SUBSCRIPTION:SCAN', ref, expectedRevision: 1, restart: false }, { type: 'SOURCE_SUBSCRIPTION:SET', ref, name: 'Actor', url: 'https://www.javbus.com/star/a/2', enabled: true, removed: false, expectedRevision: 0 }]) {
      expect((await handleSourceSubscription(request, sender)).success).toBe(false);
    }
    expect(io.update).not.toHaveBeenCalled();
  });
  it('does not echo internal storage errors or data to the caller', async () => {
    io.read.mockRejectedValueOnce(new Error('Synthetic secret exception value'));
    const result = await handleSourceSubscription({ type: 'SOURCE_SUBSCRIPTION:GET', ref }, sender);
    expect(result.success).toBe(false);expect(JSON.stringify(result)).not.toContain('Synthetic secret');
  });
});

it('restricts group lists and atomic group actions to the top-level Dashboard', async () => {
  const key = JSON.stringify(['site', 1, 'javbus', 'movie', 'SYN-001']);
  const list = { type: 'SOURCE_SUBSCRIPTION:GROUPS', filter: 'all' };
  const action = { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key, field: 'isRead', value: true, expectedMembers: [{ key, bindingRevision: 0, stateRevision: 0 }] };
  const dash = { id: 'test', frameId: 0, url: 'chrome-extension://test/dashboard/dashboard.html' } as chrome.runtime.MessageSender;
  io.groups.mockResolvedValue({ groups: [] });io.groupUpdate.mockResolvedValue(undefined);
  for (const other of [sender, { ...dash, frameId: 1 }, { ...dash, id: 'foreign' }, { ...dash, url: 'chrome-extension://test/popup/popup.html' }]) {
    expect((await handleSourceSubscription(list, other)).success).toBe(false);
    expect((await handleSourceSubscription(action, other)).success).toBe(false);
  }
  expect(io.groups).not.toHaveBeenCalled();expect(io.groupUpdate).not.toHaveBeenCalled();
  expect((await handleSourceSubscription(list, dash)).success).toBe(true);
  expect((await handleSourceSubscription(action, dash)).success).toBe(true);
  io.groupUpdate.mockRejectedValueOnce(new Error('Synthetic private storage details'));
  const failed = await handleSourceSubscription(action, dash);expect(failed.success).toBe(false);expect(JSON.stringify(failed)).not.toContain('Synthetic private');
});
