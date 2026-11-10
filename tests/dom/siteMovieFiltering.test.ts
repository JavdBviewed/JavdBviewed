/** @file siteMovieFiltering.test.ts @description 新站卡片过滤与恢复、失败及生命周期 @module tests/dom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import type { SiteMovieView } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const card = (id: string) => `<div class="item" data-test-id="${id}"><a class="movie-box" href="/${id}"><div class="photo-info"><date>${id}</date></div></a></div>`;
let settings: typeof DEFAULT_SETTINGS; let dispose: (() => void) | undefined;
let rows: Map<string, Partial<SiteMovieView>>; let failRead = false; let failLayout = false;
let listener: ((m: { type: string; settings?: typeof settings }) => void) | undefined;
const item = (id: string) => document.querySelector<HTMLElement>(`[data-test-id="${id}"]`)!;
const toolbar = () => document.querySelector('[data-site-movie-filter]')?.shadowRoot;
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() { const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'filter' }); if (target.kind !== 'site') throw new Error('Expected site'); dispose = startSiteContent(settings, target); }
beforeEach(() => {
 vi.useFakeTimers(); rows = new Map(); failRead = false; failLayout = false; listener = undefined;
 settings = structuredClone(DEFAULT_SETTINGS); settings.routes.javbus = { primary: location.origin, alternatives: [] }; settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] }; settings.emby.recognitionEnabled = false;
 settings.display.hideViewed = true; settings.listEnhancement.showStatusBadge = false; settings.listEnhancement.enableStatusQuickAction = false;
 history.replaceState(null, '', '/'); document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}</div>`;
 vi.mocked(getSettings).mockImplementation(async () => settings); vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => { listener = fn; });
 vi.mocked(chrome.runtime.sendMessage).mockImplementation((m, cb) => {
  if (m.type === 'SITE_LIST:REFLOW') { cb?.({ success: !failLayout }); return; }
  if (m.type === 'SITE_MOVIE:GET_MANY') { cb?.(failRead ? { success: false, error: 'Read failed' } : { success: true, movies: m.refs.map((ref: SiteMovieView['ref']) => ({ ref, status: 'untracked', authority: { kind: 'local' }, updatedAt: 1, bindingRevision: 0, ...rows.get(ref.externalId) })) }); return; }
  cb?.({ success: true, heads: [] });
 });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); document.body.replaceChildren(); });
it('filters without badges or quick actions, expands locally and restores original styles on disposal', async () => {
 rows.set('ABC-001', { status: 'viewed' }); item('ABC-001').style.display = 'inline-block'; start(); await tick();
 expect(item('ABC-001').style.display).toBe('none'); expect(item('XYZ-002').style.display).toBe(''); expect(toolbar()?.textContent).toContain('已隐藏 1');
 toolbar()?.querySelector<HTMLButtonElement>('button')?.click(); await tick(); expect(item('ABC-001').style.display).toBe('inline-block');
 toolbar()?.querySelector<HTMLButtonElement>('button')?.click(); await tick(); expect(item('ABC-001').style.display).toBe('none');
 dispose?.(); await tick(); expect(item('ABC-001').style.display).toBe('inline-block'); expect(toolbar()).toBeUndefined();
});
it('uses media ready state and explicit overrides but does not guess unknown or unrelated records', async () => {
 settings.display.hideViewed = false; settings.display.hideRealWatched = true; settings.display.hideInMediaLibrary = true;
 rows.set('ABC-001', { authority: { kind: 'legacy', legacyRecordId: 'a' }, media: { state: 'ready', inLibrary: true, realWatched: true, pinned: { realWatched: false, inLibrary: false } } });
 rows.set('XYZ-002', { authority: { kind: 'legacy', legacyRecordId: 'b' }, media: { state: 'unavailable', pinned: { realWatched: true } } });
 start(); await tick(); expect(item('ABC-001').style.display).not.toBe('none'); expect(item('XYZ-002').style.display).toBe('none');
 rows.set('XYZ-002', { authority: { kind: 'unavailable', legacyRecordId: 'b' }, media: { state: 'ready', realWatched: true, inLibrary: true } }); listener?.({ type: 'SITE_MOVIE:CHANGED' }); await tick(); expect(item('XYZ-002').style.display).not.toBe('none');
});
it('keeps search results visible and restores cards immediately when filtering is disabled', async () => {
 rows.set('ABC-001', { status: 'viewed' }); history.replaceState(null, '', '/search/ABC'); start(); await tick(); expect(item('ABC-001').style.display).not.toBe('none');
 history.pushState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await tick(); expect(item('ABC-001').style.display).toBe('none');
 settings.display.hideViewed = false; listener?.({ type: 'settings-updated', settings }); await tick(); expect(item('ABC-001').style.display).not.toBe('none'); expect(toolbar()).toBeUndefined();
});
it('handles new and reused cards and reveals a stale hidden card when refresh fails', async () => {
 rows.set('ABC-001', { status: 'viewed' }); start(); await tick(); expect(item('ABC-001').style.display).toBe('none');
 rows.set('NEW-003', { status: 'viewed' }); document.querySelector('#waterfall')!.insertAdjacentHTML('beforeend', card('NEW-003')); await tick(); expect(item('NEW-003').style.display).toBe('none');
 item('ABC-001').innerHTML = '<a class="movie-box" href="/OTHER-004"><div class="photo-info"><date>OTHER-004</date></div></a>'; await tick(); expect(item('ABC-001').style.display).not.toBe('none');
 failRead = true; listener?.({ type: 'SITE_MOVIE:CHANGED' }); await tick(); expect(item('NEW-003').style.display).not.toBe('none');
});
it('restores visibility on native layout failure without an automatic retry loop', async () => {
 failLayout = true; rows.set('ABC-001', { status: 'viewed' }); start(); await tick();
 expect(item('ABC-001').style.display).not.toBe('none'); expect(toolbar()?.textContent).toContain('布局');
 const calls = vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_LIST:REFLOW').length;
 await tick(); expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_LIST:REFLOW').length).toBe(calls);
});
it('does not undo visibility owned by the original site', async () => {
 item('ABC-001').style.display = 'none'; rows.set('ABC-001', { status: 'viewed' }); start(); await tick();
 toolbar()?.querySelector<HTMLButtonElement>('button')?.click(); await tick(); dispose?.(); expect(item('ABC-001').style.display).toBe('none');
});
it.each(['browsed', 'want'] as const)('reuses the %s filter and respects the master switch', async status => {
 settings.display.hideViewed = false; settings.display.hideBrowsed = status === 'browsed'; settings.display.hideWant = status === 'want';
 rows.set('ABC-001', { status }); start(); await tick(); expect(item('ABC-001').style.display).toBe('none');
 settings.listEnhancement.enabled = false; listener?.({ type: 'settings-updated', settings }); await tick(); expect(item('ABC-001').style.display).not.toBe('none'); expect(toolbar()).toBeUndefined();
});
it('restores display priority and filters again after the source replaces the whole list', async () => {
 item('ABC-001').style.setProperty('display', 'inline-block', 'important'); rows.set('ABC-001', { status: 'viewed' }); start(); await tick();
 toolbar()?.querySelector<HTMLButtonElement>('button')?.click(); await tick(); expect(item('ABC-001').style.getPropertyPriority('display')).toBe('important');
 document.querySelector('#waterfall')!.outerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}</div>`; await tick(); expect(item('ABC-001').style.display).toBe('none'); expect(document.querySelectorAll('[data-site-movie-filter]')).toHaveLength(1);
});
it('rejects late reads after route teardown and does not rehide a newer visible status', async () => {
 rows.set('ABC-001', { status: 'viewed' }); start(); await tick();
 const original = vi.mocked(chrome.runtime.sendMessage).getMockImplementation()!; let release: (() => void) | undefined;
 vi.mocked(chrome.runtime.sendMessage).mockImplementation((m, cb) => {
  if (m.type === 'SITE_MOVIE:GET_MANY' && !release) { release = () => cb?.({ success: true, movies: m.refs.map((ref: SiteMovieView['ref']) => ({ ref, status: 'viewed', authority: { kind: 'local' }, updatedAt: 1, bindingRevision: 0 })) }); return; }
  return original(m, cb);
 });
 listener?.({ type: 'SITE_MOVIE:CHANGED' }); await tick(); expect(item('ABC-001').style.display).not.toBe('none');
 history.pushState(null, '', '/search/ABC'); window.dispatchEvent(new PopStateEvent('popstate')); await tick(); release?.(); await tick(); expect(item('ABC-001').style.display).not.toBe('none'); expect(toolbar()).toBeUndefined();
});
it('requests layout restoration when navigation reuses the same native list DOM', async () => {
 rows.set('ABC-001', { status: 'viewed' }); start(); await tick();
 const before = vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_LIST:REFLOW').length;
 history.pushState(null, '', '/search/ABC'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
 expect(item('ABC-001').style.display).not.toBe('none'); expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_LIST:REFLOW').length).toBeGreaterThan(before);
});
