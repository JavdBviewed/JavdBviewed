/** @file siteCollectionImport.test.ts @description 当前收藏页导入预览、确认和页面释放 @module tests/dom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const card = (id: string) => `<div class="item"><a class="movie-box" href="/${id}"><div class="photo-frame"><img title="Synthetic ${id}"></div><div class="photo-info"><date>${id}</date></div></a></div>`;
const url = '/member/&mdl=favor&mod=ce&sort=0';
let dispose: (() => void) | undefined; const saved = new Set<string>(); let fail = ''; let hold: (() => void) | undefined; let delayed = false;
const panel = () => document.querySelector('[data-collection-favorite-import]')?.shadowRoot;
const button = (text: string) => [...panel()!.querySelectorAll('button')].find(b => b.textContent === text)!;
async function tick() { await vi.advanceTimersByTimeAsync(0); }
function start() { const settings = structuredClone(DEFAULT_SETTINGS); settings.routes.javbus = { primary: location.origin, alternatives: [] }; settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] }; settings.emby.recognitionEnabled = false; const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'collection' }); if (target.kind !== 'site') return; dispose = startSiteContent(settings, target); }
beforeEach(() => {
  vi.useFakeTimers(); saved.clear(); fail = ''; delayed = false; hold = undefined;
  window.history.replaceState({}, '', url); document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}</div>`;
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const view = (ref: any) => ({ ref, status: 'want', isFavorite: saved.has(ref.externalId), bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' } });
    if (message.type === 'SITE_MOVIE:GET_MANY') { callback?.({ success: true, movies: message.refs.map(view) }); return; }
    if (message.type === 'SITE_MOVIE:GET') { callback?.({ success: true, movie: view(message.ref) }); return; }
    if (message.type === 'SITE_MOVIE:SET_FAVORITE') {
      const reply = () => { if (message.ref.externalId === fail) callback?.({ success: false, error: 'private data' }); else { saved.add(message.ref.externalId); callback?.({ success: true, movie: view(message.ref) }); } };
      if (delayed) hold = reply; else reply(); return;
    }
    callback?.({ success: true, heads: [] });
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); document.body.replaceChildren(); });
it('mounts outside native links and requires a preview and explicit confirmation before writing', async () => {
  start(); await tick(); expect(panel()).toBeTruthy(); expect(document.querySelector('[data-collection-favorite-import]')?.closest('a')).toBeNull();
  expect(saved.size).toBe(0); button('导入本页收藏').click(); await tick(); expect(saved.size).toBe(0);
  expect(panel()?.textContent).toContain('待添加 2'); expect(panel()?.textContent).toContain('Synthetic ABC-001');
  button('确认添加').click(); await tick(); expect([...saved]).toEqual(['ABC-001', 'XYZ-002']);
  expect(panel()?.textContent).toContain('新增 2'); expect(document.querySelector('[data-site-movie-card]')?.shadowRoot?.textContent).toContain('收藏');
});
it('freezes preview members while new cards arrive and only imports new members after a new preview', async () => {
  start(); button('导入本页收藏').click(); await tick(); document.querySelector('#waterfall')!.insertAdjacentHTML('beforeend', card('NEW-003')); await tick();
  expect(panel()?.textContent).toContain('本页已加载 3'); expect(panel()?.querySelectorAll('li').length).toBe(2);
  button('确认添加').click(); await tick(); expect(saved.has('NEW-003')).toBe(false);
  button('重新预览本页').click(); await tick(); expect(panel()?.textContent).toContain('待添加 1'); button('确认添加').click(); await tick(); expect(saved.size).toBe(3);
});
it('shows failure without private errors, retries unconfirmed items and keeps successful items', async () => {
  fail = 'XYZ-002'; start(); button('导入本页收藏').click(); await tick(); button('确认添加').click(); await tick();
  expect(panel()?.textContent).toContain('未确认 1'); expect(panel()?.textContent).not.toContain('private data'); expect(saved.size).toBe(1);
  fail = ''; button('重试未确认项').click(); await tick(); expect(saved.size).toBe(2); expect(panel()?.textContent).toContain('新增 2');
  const writes = vi.mocked(chrome.runtime.sendMessage).mock.calls.map(([m]) => m).filter(m => m.type === 'SITE_MOVIE:SET_FAVORITE');
  expect(writes.map(m => m.ref.externalId)).toEqual(['ABC-001', 'XYZ-002', 'XYZ-002']);
});
it('stops after the in-flight item and can explicitly continue the remaining preview', async () => {
  delayed = true; start(); button('导入本页收藏').click(); await tick(); button('确认添加').click(); await tick(); button('停止添加').click();
  hold?.(); await tick(); expect([...saved]).toEqual(['ABC-001']); expect(panel()?.textContent).toContain('待添加 1');
  delayed = false; button('继续添加').click(); await tick(); expect(saved.size).toBe(2);
});
it('leaving the collection page invalidates the run before any further write and removes the panel', async () => {
  delayed = true; start(); button('导入本页收藏').click(); await tick(); button('确认添加').click(); await tick();
  window.history.pushState({}, '', '/search/new'); window.dispatchEvent(new PopStateEvent('popstate')); hold?.(); await tick();
  expect(panel()).toBeUndefined(); expect([...saved]).toEqual(['ABC-001']);
});
it('disposal and an unparseable replacement never auto-continue or create empty deletion work', async () => {
  start(); button('导入本页收藏').click(); await tick(); dispose?.(); await tick(); expect(panel()).toBeUndefined(); expect(saved.size).toBe(0);
  document.body.innerHTML = '<div id="waterfall"></div>'; start(); await tick(); expect(panel()).toBeUndefined(); expect(saved.size).toBe(0);
});
