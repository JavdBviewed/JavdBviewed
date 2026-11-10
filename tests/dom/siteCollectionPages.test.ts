/** 收藏多页预览的用户确认、批次重试和停止边界。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSiteRegistry, javbusAdapter } from '../../apps/extension/src/features/siteSupport';
import { createCollectionFavoriteController } from '../../apps/extension/src/features/workMetadata/content/collectionFavoritePanel';
import { requestLocalMovie } from '../../apps/extension/src/features/workMetadata/localMovieClient';
vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient', () => ({ requestLocalMovie: vi.fn() }));
const url = (n = 1) => `${location.origin}/member/&mdl=favor&mod=ce&sort=0${n === 1 ? '' : `&page=${n}`}`;
const markup = (n: number, last = 3) => `<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-${n}"><div class="photo-info"><date>ABC-${n}</date></div></a></div></div>${n < last ? `<a id="next" href="${url(n + 1)}">Next</a>` : ''}`;
const registry = () => createSiteRegistry([{ adapter: javbusAdapter, origins: [location.origin] }]);
function page(n = 1, last = 3, live = false) {
  const doc = live ? document : new DOMParser().parseFromString(markup(n, last), 'text/html');
  if (live) doc.body.innerHTML = markup(n, last);
  return registry().parse({ url: url(n), document: doc, pageInstanceId: String(n) });
}
let controller: ReturnType<typeof createCollectionFavoriteController>;
const root = () => document.querySelector('[data-collection-favorite-import]')!.shadowRoot!;
const button = (label: string) => [...root().querySelectorAll('button')].find(b => b.textContent === label)!;
const saved = new Set<string>();
async function settle() { await vi.waitFor(() => expect(button('导入本页收藏')?.disabled ?? button('重新预览本页')?.disabled).toBe(false)); }
function start(readPage = vi.fn(async (target: string, _signal: AbortSignal) => page(Number(target.match(/page=(\d+)/)?.[1] || 1))), last = 3) {
  controller = createCollectionFavoriteController(vi.fn(), { resolve: raw => registry().resolve(raw), readPage });
  controller.update(page(1, last, true));
  return readPage;
}
beforeEach(() => {
  vi.clearAllMocks(); saved.clear(); window.history.replaceState({}, '', url());
  vi.mocked(requestLocalMovie).mockImplementation(async request => {
    const view = (ref: any) => ({ ref, status: 'untracked' as const, isFavorite: saved.has(ref.externalId), bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' as const } });
    if (request.type === 'SITE_MOVIE:GET_MANY') return { success: true, movies: request.refs.map(view) };
    if ('ref' in request) {
      if (request.type === 'SITE_MOVIE:SET_FAVORITE') saved.add(request.ref.externalId);
      return { success: true, movie: view(request.ref) };
    }
    throw Error('Unexpected request');
  });
});
afterEach(() => { controller?.dispose(); document.body.replaceChildren(); vi.restoreAllMocks(); });
it('reads a frozen multi-page preview and only writes after explicit confirmation', async () => {
  const read = start(); button('连同后续页预览').click(); await settle();
  expect(read.mock.calls.map(([target]) => target)).toEqual([url(2), url(3)]);
  expect(root().querySelectorAll('li')).toHaveLength(3); expect(saved.size).toBe(0);
  document.querySelector('#waterfall')!.insertAdjacentHTML('beforeend', markup(9, 9));
  controller.update(registry().parse({ url: url(), document, pageInstanceId: 'changed' })); // 新卡片不改本次预览。
  expect(root().querySelectorAll('li')).toHaveLength(3);
  button('确认添加').click(); await settle(); expect([...saved]).toEqual(['ABC-1', 'ABC-2', 'ABC-3']);
});
it('retries the same frozen batch after local preview preparation fails at the last page', async () => {
  const read = start(); vi.mocked(requestLocalMovie).mockRejectedValueOnce(Error('private failure'));
  button('连同后续页预览').click(); await settle();
  expect(root().textContent).not.toContain('private failure'); expect(saved.size).toBe(0);
  expect(button('重试本批预览')).toBeDefined(); expect(button('重试本批预览').hidden).toBe(false);
  button('重试本批预览').click(); await settle();
  expect(read).toHaveBeenCalledTimes(2); expect(root().querySelectorAll('li')).toHaveLength(3);
  button('确认添加').click(); await settle(); expect(saved.size).toBe(3);
});
it('does not skip an unprepared ten-page batch to fetch the next page', async () => {
  const read = start(vi.fn(async target => page(Number(target.match(/page=(\d+)/)?.[1] || 1), 11)), 11);
  vi.mocked(requestLocalMovie).mockRejectedValueOnce(Error('failed'));
  button('连同后续页预览').click(); await settle(); expect(read).toHaveBeenCalledTimes(9);
  button('重试本批预览').click(); await settle(); expect(read).toHaveBeenCalledTimes(9);
  expect(button('读取下一批预览').disabled).toBe(true);
  button('确认添加').click(); await settle(); expect(saved.size).toBe(10);
  button('读取下一批预览').click(); await settle(); expect(root().querySelectorAll('li')).toHaveLength(1);
  expect(saved.size).toBe(10); button('确认添加').click(); await settle(); expect(saved.size).toBe(11);
});
it('preserves successful pages and retries the exact failed URL after the partial preview is handled', async () => {
  let fail = true;
  const read = start(vi.fn(async target => { const n = Number(target.match(/page=(\d+)/)?.[1]); if (n === 3 && fail) throw Error('private'); return page(n); }));
  button('连同后续页预览').click(); await settle(); expect(root().querySelectorAll('li')).toHaveLength(2);
  button('确认添加').click(); await settle(); fail = false;
  button('读取下一批预览').click(); await settle();
  expect(read.mock.calls.map(([target]) => target)).toEqual([url(2), url(3), url(3)]);
  expect(root().querySelectorAll('li')).toHaveLength(1); expect(saved.size).toBe(2);
});
it('aborts the pending read on stop and preserves a retryable first page without late acceptance', async () => {
  let finish!: () => void; let signal!: AbortSignal;
  start(vi.fn((_, s) => { signal = s; return new Promise(resolve => { finish = () => resolve(page(2)); }); }));
  button('连同后续页预览').click(); await vi.waitFor(() => expect(signal).toBeDefined()); button('停止读取').click(); expect(signal.aborted).toBe(true);
  finish(); await settle(); expect(saved.size).toBe(0);
  expect(vi.mocked(requestLocalMovie)).not.toHaveBeenCalled();
  button('重试本批预览').click(); await settle(); expect(root().querySelectorAll('li')).toHaveLength(1);
});
it('disposes outstanding reads and cannot update a newly mounted panel', async () => {
  let finish!: () => void; let signal!: AbortSignal;
  start(vi.fn((_, s) => { signal = s; return new Promise(resolve => { finish = () => resolve(page(2)); }); }));
  button('连同后续页预览').click(); await vi.waitFor(() => expect(signal).toBeDefined()); controller.dispose(); expect(signal.aborted).toBe(true);
  start(); finish(); await Promise.resolve(); await Promise.resolve();
  expect(root().querySelectorAll('li')).toHaveLength(0); expect(saved.size).toBe(0);
  expect(vi.mocked(requestLocalMovie)).not.toHaveBeenCalled();
});
it('keeps closing available after preparation failure and reopening requires fresh authorization', async () => {
  start(); vi.mocked(requestLocalMovie).mockRejectedValueOnce(Error('failed'));
  button('连同后续页预览').click(); await settle(); expect(button('收起预览').hidden).toBe(false);
  button('收起预览').click(); expect(root().querySelectorAll('li')).toHaveLength(0);
  expect(button('连同后续页预览').hidden).toBe(false); expect(saved.size).toBe(0);
});
