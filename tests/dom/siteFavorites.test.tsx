/**
 * @file siteFavorites.test.tsx
 * @description 收藏中心「各站的拓展收藏」：失败不藏行、确认后才重载、空窗继续、迟到的读丢弃、取消带组令牌
 * @module tests/dom
 *
 * 立约原因（12-07 补回缺口二）：这段汇总原先长在「来源资料」页（pages/sources/SourceFavorites.tsx），
 * 那页整页删除后，站点详情页与列表卡片上的"收藏到拓展"变成只写不读——
 * 用户点得动收藏，却没有任何地方能看到自己收藏了哪些、也没法在那里取消。
 * 番号库那颗「我的收藏」走的是旧库 viewedRecords.isFavorite，盖不住这些新站来源。
 *
 * 本文件是被删的 `tests/dom/sourceFavorites.test.tsx` 五条用例逐条搬到新落点，判据一字未减：
 * 读的还是 SITE_MOVIE:QUERY_FAVORITES，取消还是 SITE_MOVIE:SET_FAVORITE，
 * 取消时仍要带上这一组当前显示的那份令牌（group.token）。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SiteFavorites } from '../../apps/extension/src/apps/dashboard/components/SiteFavorites';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: vi.fn() }));
const send = vi.mocked(sendRuntimeMessage);
let root: Root | undefined;
let host: HTMLDivElement;
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item = { key: 'key', ref: { siteId: 'future-site', kind: 'movie', externalId: 'ABC-001' }, status: 'viewed', bindingRevision: 2, authority: 'local', title: 'Saved <b>title</b>' };
async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root?.render(createElement(SiteFavorites, { refreshKey: 1 })); });
}
function button(text: string) {
  const found = [...host.querySelectorAll('button')].find(b => b.textContent === text);
  if (!found) throw new Error('button missing');
  return found;
}
async function click(text: string) { await act(async () => { button(text).click(); }); }
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.resetAllMocks();
});

it('shows a state-only favorite safely and retains the row on a failed cancel', async () => {
  send.mockResolvedValueOnce({ success: true, page: { items: [item], nextCursor: null } }); await mount();
  expect(host.textContent).toContain('Saved <b>title</b>'); expect(host.querySelector('b')).toBeNull();
  send.mockResolvedValueOnce({ success: false, error: 'failed' }); await click('取消收藏');
  expect(host.textContent).toContain('Saved <b>title</b>'); expect(host.textContent).toContain('取消收藏未成功');
  expect(send.mock.calls[1][0]).toEqual({ type: 'SITE_MOVIE:SET_FAVORITE', ref: item.ref, isFavorite: false, expectedBindingRevision: 2 });
});

it('reloads after confirmed cancel rather than hiding the row before storage succeeds', async () => {
  send.mockResolvedValueOnce({ success: true, page: { items: [item], nextCursor: null } }); await mount();
  send.mockResolvedValueOnce({ success: true, movie: { isFavorite: false } }).mockResolvedValueOnce({ success: true, page: { items: [], nextCursor: null } });
  await click('取消收藏'); expect(host.textContent).toContain('还没有收藏影片'); expect(host.textContent).not.toContain('Saved <b>title</b>');
});

it('keeps a continuation for an empty scan window and preserves the committed page on failure', async () => {
  send.mockResolvedValueOnce({ success: true, page: { items: [], nextCursor: 'after-one' } }); await mount();
  expect(button('下一页').disabled).toBe(false); expect(host.textContent).toContain('还有记录');
  send.mockRejectedValueOnce(new Error('offline')); await click('下一页'); expect(host.textContent).toContain('第 1 页');
  send.mockResolvedValueOnce({ success: true, page: { items: [item], nextCursor: null } }); await click('重试'); expect(host.textContent).toContain('第 2 页');
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ after: 'after-one' });
});

it('drops a late query when hidden or unmounted', async () => {
  let finish: (value: unknown) => void = () => {};
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); await mount();
  await act(async () => { root?.unmount(); }); root = undefined;
  await act(async () => { finish({ success: true, page: { items: [item], nextCursor: null } }); }); expect(host.textContent).toBe('');
});

it('discloses group removal and preserves the displayed token when cancelling', async () => {
  const group = { token: 'a'.repeat(64), count: 2, conflicts: { status: false, favorite: true, lists: [] } };
  send.mockResolvedValueOnce({ success: true, page: { items: [{ ...item, group }], nextCursor: null } }); await mount();
  expect(host.textContent).toContain('取消会应用到这组来源'); expect(host.textContent).toContain('收藏选择不一致');
  send.mockResolvedValueOnce({ success: false, error: 'changed' }); await click('取消收藏');
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'SITE_MOVIE:SET_FAVORITE', expectedGroupToken: group.token, isFavorite: false });
});
