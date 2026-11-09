/**
 * @file siteMovieStatusRuntime.test.ts
 * @description JavBus真实入口的本地状态交互与页面生命周期
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const detail = (code = 'ABC-001') => `<div class="container"><h3>${code} Test movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>${code}</span></p></div></div></div>`;
let dispose: (() => void) | undefined;
let status = 'untracked';
let failSave = false;
const panel = () => document.querySelector('[data-site-movie-status]')?.shadowRoot;
const button = (value: string) => panel()?.querySelector<HTMLButtonElement>(`[data-status="${value}"]`);
async function tick() { await vi.advanceTimersByTimeAsync(0); }
function start() {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected JavBus page');
  dispose = startSiteContent(settings, target);
}
beforeEach(() => {
  vi.useFakeTimers(); status = 'untracked'; failSave = false;
  history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:SET_STATUS' && failSave) { callback?.({ success: false, error: '保存失败，请重试' }); return; }
    if (message.type === 'SITE_MOVIE:SET_STATUS') status = message.status;
    callback?.({ success: true, movie: { ref: message.ref, status, authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1 } });
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); history.replaceState(null, '', '/'); });
describe('JavBus local status flow', () => {
  it('shows local status, persists an explicit action and reads it after remount', async () => {
    start(); await tick();
    expect(button('want')).toBeDefined(); expect(button('want')?.disabled).toBe(false);
    button('want')?.click(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
    expect(panel()?.textContent).toContain('已保存');
    dispose?.(); document.body.innerHTML = detail(); start(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
  });
  it('does not claim success or replace the selected state when storage rejects', async () => {
    status = 'want'; start(); await tick(); failSave = true;
    button('viewed')?.click(); await tick();
    expect(button('want')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('viewed')?.getAttribute('aria-pressed')).toBe('false');
    expect(panel()?.textContent).toContain('保存失败');
    expect(button('viewed')?.disabled).toBe(false);
  });
  it('keeps a single panel on metadata changes without including extension text in the title', async () => {
    start(); await tick();
    document.querySelector('h3')?.append(' updated'); await tick();
    expect(document.querySelectorAll('[data-site-movie-status]')).toHaveLength(1);
    expect(document.querySelector('h3')?.textContent).toBe('ABC-001 Test movie updated');
  });
  it('removes controls immediately when the route no longer describes the current detail', async () => {
    start(); await tick(); expect(panel()).toBeTruthy();
    history.pushState(null, '', '/XYZ-002'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
    expect(panel()).toBeUndefined();
    document.body.innerHTML = detail('XYZ-002'); await tick();
    expect(panel()).toBeTruthy();
  });
  it('refreshes after an invalidation arrives during an older read', async () => {
    let listener: ((message: { type: string }) => void) | undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { listener = callback; });
    let firstReply: ((value: unknown) => void) | undefined; let reads = 0;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
      if (reads++ === 0) { firstReply = callback; return; }
      callback?.({ success: true, movie: { ref: message.ref, status: 'viewed', authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 2 } });
    });
    start(); listener?.({ type: 'SITE_MOVIE:CHANGED' });
    firstReply?.({ success: true, movie: { status: 'want', authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1 } });
    await tick();
    expect(button('viewed')?.getAttribute('aria-pressed')).toBe('true');
  });
  it('releases controls and ignores late read results after page disposal', async () => {
    let reply: ((value: unknown) => void) | undefined;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((_message, callback) => { reply = callback; });
    start(); expect(panel()).toBeTruthy(); dispose?.(); reply?.({ success: true, movie: { status: 'viewed', authority: { kind: 'local' } } }); await tick();
    expect(panel()).toBeUndefined(); expect(vi.getTimerCount()).toBe(0);
  });
});
