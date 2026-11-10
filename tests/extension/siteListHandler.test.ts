/** @file siteListHandler.test.ts @description 清单集合入口只授权Dashboard，失败不伪造成功 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { handleSiteListMessage } from '../../apps/extension/src/apps/background/siteListMessageHandler';
import { listsGetAll, listsGet, viewedPatchListIds, viewedQuery } from '../../apps/extension/src/platform/storage/indexedDb';
vi.mock('../../apps/extension/src/platform/storage/indexedDb', () => ({ listsGetAll: vi.fn(), listsGet: vi.fn(), viewedPatchListIds: vi.fn(), viewedQuery: vi.fn() }));
vi.mock('../../apps/extension/src/platform/storage/siteMovieStore', () => ({ scanSiteMovieRecords: vi.fn(async () => ({ records: [], hasMore: false })) }));
const sender = () => ({ id: chrome.runtime.id, frameId: 0, url: chrome.runtime.getURL('dashboard/dashboard.html#tab-sources') });
it('rejects page and child-frame reads', async () => {
 for (const change of [{ url: 'https://www.javbus.com/' }, { frameId: 1 }, { id: 'other' }]) expect((await handleSiteListMessage({ type: 'SITE_LIST:OPTIONS' }, { ...sender(), ...change })).success).toBe(false);
 expect(listsGetAll).not.toHaveBeenCalled();
});
it('reads only active local list options and refuses deleted collection queries', async () => {
 vi.mocked(listsGetAll).mockResolvedValue([{ id: 'L', name: 'One', source: 'local', type: 'local', createdAt: 1, updatedAt: 1 }, { id: 'D', name: 'Gone', source: 'local', type: 'local', createdAt: 1, updatedAt: 1, deletedAt: 2 }]);
 expect(await handleSiteListMessage({ type: 'SITE_LIST:OPTIONS' }, sender())).toEqual({ success: true, lists: [{ id: 'L', name: 'One' }] });
 vi.mocked(listsGet).mockResolvedValue(undefined);expect((await handleSiteListMessage({ type: 'SITE_LIST:QUERY', listId: 'D', limit: 25 }, sender())).success).toBe(false);expect(viewedQuery).not.toHaveBeenCalled();
});
it('requires an actual guarded legacy record result when removing', async () => {
 vi.mocked(viewedPatchListIds).mockResolvedValue({ changed: false });expect((await handleSiteListMessage({ type: 'SITE_LIST:REMOVE_LEGACY', listId: 'L', videoId: 'V' }, sender())).success).toBe(false);
 expect(viewedPatchListIds).toHaveBeenCalledWith('V', 'L', 'remove', { requireLocalList: true });
});
