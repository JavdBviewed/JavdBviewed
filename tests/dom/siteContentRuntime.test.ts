/**
 * @file siteContentRuntime.test.ts
 * @description 新站只读入口的动态页面与释放
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const markup = '<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div><div class="photo-frame"><img title="Title" src="/cover.jpg"></div></a></div></div>';
let dispose: (() => void) | undefined;
let listener: ((message: unknown) => void) | undefined;
function settings() {
  const value = structuredClone(DEFAULT_SETTINGS);
  value.routes.javbus = { primary: window.location.origin, alternatives: [] };
  value.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  value.emby.recognitionEnabled = false;
  return value;
}
function start() {
  const target = selectContentRuntime(settings(), { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected new-site content');
  dispose = startSiteContent(settings(), target);
  return target;
}
describe('new-site content runtime', () => {
  beforeEach(() => {
    vi.useFakeTimers(); history.replaceState(null, '', '/'); document.body.innerHTML = markup;
    vi.mocked(getSettings).mockResolvedValue(settings());
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(callback => { listener = callback; });
  });
  afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); listener = undefined; history.replaceState(null, '', '/'); });

  it('keeps the live in-memory page updated and stops after unloading', async () => {
    const target = start();
    document.querySelector('img')?.setAttribute('title', 'Updated title'); await vi.advanceTimersByTimeAsync(0);
    if (target.page.snapshot.kind === 'unsupported') throw new Error('Expected content');
    expect(target.page.snapshot.movies[0].title?.value).toBe('Updated title');
    window.dispatchEvent(new Event('beforeunload'));
    document.querySelector('img')?.setAttribute('title', 'Late title'); await vi.advanceTimersByTimeAsync(1000);
    expect(target.page.snapshot.movies[0].title?.value).toBe('Updated title');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles pushState, unsupported routes and a return to a supported list', async () => {
    const target = start();
    history.pushState(null, '', '/page/2'); await vi.advanceTimersByTimeAsync(600);
    if (target.page.snapshot.kind === 'unsupported') throw new Error('Expected content');
    expect(target.page.snapshot.context.url).toBe(location.origin + '/page/2');
    history.pushState(null, '', '/forum/'); await vi.advanceTimersByTimeAsync(600);
    expect(target.page.snapshot.kind).toBe('unsupported');
    history.pushState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); await vi.advanceTimersByTimeAsync(0);
    expect(target.page.snapshot.kind).toBe('list');
  });

  it('rejects an old-route observation when the URL changes before its mutation callback', async () => {
    const target = start();
    history.pushState(null, '', '/page/3');
    document.querySelector('img')?.setAttribute('title', 'New page title');
    await vi.advanceTimersByTimeAsync(0);
    if (target.page.snapshot.kind === 'unsupported') throw new Error('Expected content');
    expect(target.page.snapshot.context.url).toBe(location.origin + '/page/3');
    expect(target.page.snapshot.movies[0].title?.value).toBe('New page title');
  });

  it('withholds old detail metadata until the DOM agrees with a changed detail URL', async () => {
    const detail = (code: string) => `<div class="container"><h3>${code} Title</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>${code}</span></p></div></div></div>`;
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail('ABC-001');
    const target = start();
    history.pushState(null, '', '/XYZ-002'); await vi.advanceTimersByTimeAsync(600);
    expect(target.page.snapshot).toEqual({ kind: 'unsupported', reason: 'missing-content' });
    expect(target.page.bindings.movies).toHaveLength(0);
    document.body.innerHTML = detail('XYZ-002'); await vi.advanceTimersByTimeAsync(0);
    if (target.page.snapshot.kind !== 'detail') throw new Error('Expected new detail');
    expect(target.page.snapshot.movies[0]).toMatchObject({ ref: { externalId: 'XYZ-002' }, code: { normalized: 'XYZ-002' }, title: { value: 'Title' } });
  });

  it('recognizes content rendered after a supported route change', async () => {
    const target = start();
    document.body.innerHTML = '<div>Loading</div>';
    history.pushState(null, '', '/page/2'); await vi.advanceTimersByTimeAsync(600);
    expect(target.page.snapshot.kind).toBe('unsupported');
    document.body.innerHTML = markup; await vi.advanceTimersByTimeAsync(0);
    expect(target.page.snapshot.kind).toBe('list');
  });

  it('releases the runtime when settings remove its registered origin', async () => {
    const target = start();
    const next = settings(); next.routes.javbus.primary = 'https://www.javbus.com';
    vi.mocked(getSettings).mockResolvedValue(next); listener?.({ type: 'settings-updated' });
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector('img')?.setAttribute('title', 'Late title'); await vi.advanceTimersByTimeAsync(600);
    if (target.page.snapshot.kind === 'unsupported') throw new Error('Expected original snapshot');
    expect(target.page.snapshot.movies[0].title?.value).toBe('Title');
    expect(vi.getTimerCount()).toBe(0);
  });
});
