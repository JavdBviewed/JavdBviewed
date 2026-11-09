/** @file siteFavoritesSender.test.ts @description 收藏集合查询不向内容页开放 @module tests/extension */
import { expect, it, vi } from 'vitest';
const calls = vi.hoisted(() => ({ scan: vi.fn(async () => ({ records: [], hasMore: false })), get: vi.fn() }));
vi.mock('../../apps/extension/src/platform/storage/siteMovieStore', () => ({ scanSiteMovieRecords: calls.scan }));
vi.mock('../../apps/extension/src/platform/storage/indexedDb', () => ({ viewedGetMany: calls.get }));
import { handleSiteMovieFavorites } from '../../apps/extension/src/apps/background/siteMovieFavoritesHandler';
const query = { type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25 };
const sender = () => ({ id: chrome.runtime.id, frameId: 0, url: chrome.runtime.getURL('dashboard/dashboard.html') });
it.each([{ url: 'https://www.javbus.com/ABC-001' }, { frameId: 1 }, { id: 'other' }])('refuses a non-dashboard sender before database access: %o', async change => {
  expect((await handleSiteMovieFavorites(query, { ...sender(), ...change })).success).toBe(false); expect(calls.scan).not.toHaveBeenCalled();
});
it('allows its own dashboard and rejects malformed requests', async () => {
  expect(await handleSiteMovieFavorites(query, sender())).toEqual({ success: true, page: { items: [], nextCursor: null } });
  expect((await handleSiteMovieFavorites({ ...query, extra: true }, sender())).success).toBe(false); expect(calls.scan).toHaveBeenCalledTimes(1);
});
