/** @file siteMovieCardRuntime.test.ts @description 列表/收藏卡片与本地状态共享 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const card = (code: string) => `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
const ref = (code: string) => ({ siteId: 'javbus', kind: 'movie', externalId: code });
const view = (code: string, status = 'untracked') => ({ ref: ref(code), status, isFavorite: favorites.get(code) === true, bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' } });
let dispose: (() => void) | undefined;
let settings: typeof DEFAULT_SETTINGS;
let rows: Map<string, string>;
let favorites: Map<string, boolean>;
let listener: ((message: { type: string; settings?: typeof settings }) => void) | undefined;
const hosts = () => [...document.querySelectorAll<HTMLElement>('[data-site-movie-card]')];
const action = (index: number, status: string) => hosts()[index]?.shadowRoot?.querySelector<HTMLButtonElement>(`[data-status="${status}"]`);
const batchCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_MOVIE:GET_MANY');
async function tick() { await vi.advanceTimersByTimeAsync(0); }
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'cards' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}
beforeEach(() => {
  vi.useFakeTimers(); rows = new Map(); favorites = new Map(); listener = undefined;
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  settings.listEnhancement.enableStatusQuickAction = true;
  vi.mocked(getSettings).mockResolvedValue(settings);
  history.replaceState(null, '', '/'); document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}${card('ABC-001')}</div>`;
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => { listener = fn; });
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: message.refs.map((r: { externalId: string }) => view(r.externalId, rows.get(r.externalId))) });
    else if (message.type === 'SITE_MOVIE:SET_FAVORITE') { favorites.set(message.ref.externalId, message.isFavorite); callback?.({ success: true, movie: view(message.ref.externalId, rows.get(message.ref.externalId)) }); }
    else if (message.type === 'SITE_MOVIE:SET_STATUS') { rows.set(message.ref.externalId, message.status); callback?.({ success: true, movie: view(message.ref.externalId, message.status) }); }
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); history.replaceState(null, '', '/'); });
describe('site movie cards', () => {
  it('loads distinct refs in a batch and changes every duplicate card without native navigation', async () => {
    rows.set('XYZ-002', 'viewed'); start(); await tick();
    expect(hosts()).toHaveLength(3); expect(batchCalls()).toHaveLength(1);
    expect(batchCalls()[0][0].refs).toEqual([ref('ABC-001'), ref('XYZ-002')]);
    expect(action(1, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
    expect(hosts().every(host => !host.closest('a'))).toBe(true);
    action(0, 'want')?.click(); await tick();
    expect(action(0, 'want')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(2, 'want')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(1, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
    expect(location.pathname).toBe('/');
  });
  it('reads appended cards and replaces controls for a reused native card', async () => {
    start(); await tick();
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', card('NEW-003')); await tick();
    expect(hosts()).toHaveLength(4); expect(batchCalls().at(-1)?.[0].refs).toEqual([ref('NEW-003')]);
    const first = document.querySelector('.item'); if (!first) throw new Error('Missing card'); first.innerHTML = card('REUSE-004').replace(/^<div class="item">|<\/div>$/g, '');
    await tick(); expect(hosts()).toHaveLength(4);
    const button = first.querySelector('[data-site-movie-card]')?.shadowRoot?.querySelector<HTMLButtonElement>('[data-status="viewed"]');
    button?.click(); await tick(); expect(rows.get('REUSE-004')).toBe('viewed'); expect(rows.has('ABC-001')).toBe(false);
  });
  it('rejects an old card click immediately after its link changes, before the observer runs', async () => {
    start(); await tick();
    const old = action(0, 'viewed');
    document.querySelector('a.movie-box')?.setAttribute('href', '/REUSE-004');
    old?.click(); await tick();
    expect(rows.size).toBe(0);
  });
  it('supports the native favorites route and respects badge/action/master settings live', async () => {
    history.replaceState(null, '', '/member/&mdl=favor&mod=ce&sort=0'); settings.listEnhancement.enableStatusQuickAction = false;
    start(); await tick(); expect(hosts()).toHaveLength(3); expect(action(0, 'want')).toBeNull();
    expect(hosts()[0].shadowRoot?.textContent).toContain('未标记');
    settings.listEnhancement.showStatusBadge = false; listener?.({ type: 'settings-updated', settings }); await tick();
    expect(hosts()).toHaveLength(0);
    settings.listEnhancement.enableStatusQuickAction = true; listener?.({ type: 'settings-updated', settings }); await tick(); expect(action(0, 'want')).toBeTruthy();
    settings.listEnhancement.enabled = false; listener?.({ type: 'settings-updated', settings }); await tick(); expect(hosts()).toHaveLength(0);
  });
  it('keeps the old state on a failed write and allows a retry', async () => {
    rows.set('ABC-001', 'want'); start(); await tick();
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((_m, cb) => cb?.({ success: false, error: '保存失败，请重试' }));
    action(0, 'viewed')?.click(); await tick();
    expect(action(0, 'want')?.getAttribute('aria-pressed')).toBe('true'); expect(hosts()[0].shadowRoot?.textContent).toContain('保存失败');
    action(0, 'viewed')?.click(); await tick(); expect(rows.get('ABC-001')).toBe('viewed');
  });
  it('ignores a departed page batch and refreshes invalidation received during an older read', async () => {
    let reply: ((value: unknown) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((_m, cb) => { reply = cb; });
    start(); await tick(); listener?.({ type: 'SITE_MOVIE:CHANGED' }); rows.set('ABC-001', 'viewed');
    reply?.({ success: true, movies: [view('ABC-001', 'want'), view('XYZ-002')] }); await tick();
    expect(action(0, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((_m, cb) => { reply = cb; });
    listener?.({ type: 'SITE_MOVIE:CHANGED' }); await tick();
    history.pushState(null, '', '/forum/'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
    reply?.({ success: true, movies: [view('ABC-001', 'want'), view('XYZ-002')] }); await tick(); expect(hosts()).toHaveLength(0);
  });
  it('refreshes another source bound to the same legacy record after a local card write', async () => {
    let shared = 'want';
    const linked = (code: string) => ({ ...view(code, shared), bindingRevision: 2, authority: { kind: 'legacy', legacyRecordId: 'exact-old-key' } });
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
      if (message.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: message.refs.map((r: { externalId: string }) => linked(r.externalId)) });
      else { shared = message.status; callback?.({ success: true, movie: linked(message.ref.externalId) }); }
    });
    start(); await tick(); action(0, 'viewed')?.click(); await tick();
    expect(action(1, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(2, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
  });
  it('keeps a cross-tab invalidation queued during a save', async () => {
    start(); await tick(); let reply: ((value: unknown) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((_m, cb) => { reply = cb; });
    action(0, 'want')?.click(); listener?.({ type: 'SITE_MOVIE:CHANGED' }); rows.set('ABC-001', 'viewed');
    reply?.({ success: true, movie: view('ABC-001', 'want') }); await tick();
    expect(action(0, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
  });
  it('splits a long page into bounded batches and releases every owned host', async () => {
    document.querySelector('#waterfall')?.replaceChildren();
    document.querySelector('#waterfall')?.insertAdjacentHTML('beforeend', Array.from({ length: 103 }, (_, i) => card(`ABC-${String(i).padStart(3, '0')}`)).join(''));
    start(); await tick(); expect(hosts()).toHaveLength(103); expect(batchCalls().map(([m]) => m.refs.length)).toEqual([100, 3]);
    dispose?.(); await tick(); expect(hosts()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });
});

it('shows positive shared media badges and never substitutes the hand-marked viewed state', async () => {
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type !== 'SITE_MOVIE:GET_MANY') return;
    callback?.({ success: true, movies: message.refs.map((r: { externalId: string }) => ({ ...view(r.externalId, 'want'), authority: { kind: 'legacy', legacyRecordId: 'old' }, media: { state: 'ready', inLibrary: true, realWatched: true, pinned: { realWatched: true } } })) });
  });
  start(); await tick();
  expect(hosts()[0].shadowRoot?.textContent).toContain('已入库'); expect(hosts()[0].shadowRoot?.textContent).toContain('真实已看（手动）');
  expect(action(0, 'want')?.getAttribute('aria-pressed')).toBe('true'); expect(action(0, 'viewed')?.getAttribute('aria-pressed')).toBe('false');
});

it('favorites update duplicate cards without changing status or navigating the native link', async () => {
  rows.set('ABC-001', 'viewed'); start(); await tick();
  const favorite = () => hosts()[0]?.shadowRoot?.querySelector<HTMLButtonElement>('[data-favorite]');
  favorite()?.click(); await tick();
  expect(favorites.get('ABC-001')).toBe(true); expect(rows.get('ABC-001')).toBe('viewed');
  expect(hosts()[2]?.shadowRoot?.querySelector('[data-favorite]')?.getAttribute('aria-pressed')).toBe('true');
  expect(location.pathname).toBe('/');
  const stale = favorite(); document.querySelector('a.movie-box')?.setAttribute('href', '/REUSE-004');
  stale?.click(); await tick(); expect(favorites.get('ABC-001')).toBe(true); expect(favorites.has('REUSE-004')).toBe(false);
});

// ── 读在途时的点击不许丢（2026-12-04 缺陷）────────────────────────────────
// 装配层任何一次状态刷新（跨页签失效、焦点恢复、演员判定数据就绪）都会把全部卡片置脏重读；
// 此前这段窗口里用户的点击既被 disabled 吞掉、又被 save 的在途判断丢弃，等于点了没反应。
describe('site movie cards queued clicks', () => {
  const writeCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_MOVIE:SET_STATUS');
  const favoriteCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_MOVIE:SET_FAVORITE');
  /** 排一次装配层状态刷新并把它的回包按住，返回放行函数——按住的就是"读在途"那段窗口。 */
  async function holdRefreshRead() {
    let reply: ((value: unknown) => void) | undefined;
    let refs: Array<{ externalId: string }> = [];
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((message, callback) => {
      if (message.type === 'SITE_MOVIE:GET_MANY') { reply = callback; refs = message.refs; return; }
      callback?.({ success: true });
    });
    listener?.({ type: 'SITE_MOVIE:CHANGED' }); await tick();
    if (!reply) throw new Error('装配层没有排上这次状态重读');
    return async () => {
      reply?.({ success: true, movies: refs.map(r => view(r.externalId, rows.get(r.externalId))) });
      await tick();
    };
  }

  it('honours a tier click that lands while a status re-read is in flight', async () => {
    start(); await tick();
    const release = await holdRefreshRead();
    // 读在途不许把按钮置灰：置灰＝浏览器直接吞掉这一击，用户点了完全没反应。
    expect(action(0, 'want')?.disabled).toBe(false);
    action(2, 'want')?.click();
    expect(action(2, 'want')?.dataset.pending).toBe('true');
    expect(hosts()[2]?.shadowRoot?.textContent).toContain('正在保存');
    expect(hosts()[2]?.getAttribute('aria-busy')).toBe('true');
    expect(writeCalls()).toHaveLength(0);
    await release();
    expect(rows.get('ABC-001')).toBe('want');
    expect(action(0, 'want')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(2, 'want')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(2, 'want')?.dataset.pending).toBe('false');
    expect(hosts()[2]?.getAttribute('aria-busy')).toBe('false');
  });

  it('keeps only the last tier when the same card is clicked repeatedly during one re-read', async () => {
    start(); await tick();
    const release = await holdRefreshRead();
    action(0, 'want')?.click(); action(0, 'viewed')?.click(); action(0, 'browsed')?.click(); await tick();
    expect(writeCalls()).toHaveLength(0);
    expect(action(0, 'browsed')?.dataset.pending).toBe('true');
    expect(action(0, 'viewed')?.dataset.pending).toBe('false');
    await release();
    expect(writeCalls().map(([m]) => m.status)).toEqual(['browsed']);
    expect(rows.get('ABC-001')).toBe('browsed');
    expect(action(0, 'browsed')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('does not rewrite a tier the re-read had already saved', async () => {
    start(); await tick();
    const release = await holdRefreshRead();
    action(0, 'viewed')?.click();
    expect(action(0, 'viewed')?.dataset.pending).toBe('true');
    rows.set('ABC-001', 'viewed');
    await release();
    expect(writeCalls()).toHaveLength(0);
    expect(action(0, 'viewed')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(0, 'viewed')?.dataset.pending).toBe('false');
    expect(hosts()[0]?.shadowRoot?.textContent).not.toContain('正在保存');
  });

  it('does not repeat a tier whose write is already in flight', async () => {
    start(); await tick();
    let write: ((value: unknown) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce((_message, callback) => { write = callback; });
    action(0, 'want')?.click(); await tick();
    action(0, 'want')?.click(); action(0, 'want')?.click(); await tick();
    expect(writeCalls()).toHaveLength(1);
    expect(action(0, 'want')?.dataset.pending).toBe('true');
    write?.({ success: true, movie: view('ABC-001', 'want') }); await tick();
    expect(writeCalls()).toHaveLength(1);
    expect(action(0, 'want')?.getAttribute('aria-pressed')).toBe('true');
    expect(action(0, 'want')?.dataset.pending).toBe('false');
  });

  it('replays a favorite click queued during the same re-read window', async () => {
    start(); await tick();
    const release = await holdRefreshRead();
    const favorite = () => hosts()[0]?.shadowRoot?.querySelector<HTMLButtonElement>('[data-favorite]');
    expect(favorite()?.disabled).toBe(false);
    favorite()?.click();
    expect(favorite()?.dataset.pending).toBe('true');
    expect(favoriteCalls()).toHaveLength(0);
    await release();
    expect(favorites.get('ABC-001')).toBe(true);
    expect(favorite()?.dataset.pending).toBe('false');
    expect(hosts()[2]?.shadowRoot?.querySelector('[data-favorite]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('voids a queued tier when the page changes generation before the re-read lands', async () => {
    start(); await tick();
    const release = await holdRefreshRead();
    action(0, 'viewed')?.click();
    expect(action(0, 'viewed')?.dataset.pending).toBe('true');
    history.pushState(null, '', '/forum/'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
    await release();
    expect(writeCalls()).toHaveLength(0);
    expect(rows.has('ABC-001')).toBe(false);
    expect(hosts()).toHaveLength(0);
  });

  it('voids a queued tier when the card is re-bound to another movie before the re-read lands', async () => {
    rows.set('REUSE-004', 'want'); start(); await tick();
    const release = await holdRefreshRead();
    // 第二张卡是 XYZ-002（本片独有），把它换成另一部片：这张卡上排着的档位必须作废。
    action(1, 'viewed')?.click();
    expect(action(1, 'viewed')?.dataset.pending).toBe('true');
    const second = document.querySelectorAll('.item')[1]; if (!second) throw new Error('Missing card');
    second.innerHTML = card('REUSE-004').replace(/^<div class="item">|<\/div>$/g, '');
    await tick();
    await release();
    expect(writeCalls().map(([m]) => m.ref.externalId)).not.toContain('XYZ-002');
    expect(writeCalls().map(([m]) => m.ref.externalId)).not.toContain('REUSE-004');
    expect(rows.get('REUSE-004')).toBe('want');
    expect(rows.has('XYZ-002')).toBe(false);
  });
});
