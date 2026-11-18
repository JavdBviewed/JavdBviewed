/**
 * @file siteMovieNativeFavorite.test.ts
 * @description 详情页原站收藏区：与拓展收藏语义分离、探测未就绪整块隐藏、显式点击单品写、未确认不自动重试
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { writeNativeFavorite } from '../../apps/extension/src/features/workMetadata/nativeFavoriteWrite';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const ANCHOR_TOKEN = 'synthetic-page-token-1';
function detail(code: string, opts: { anchor?: string; token?: string } = {}): string {
  const anchor = opts.anchor !== undefined ? `<div class="info"><button class="mypointer" value="${opts.anchor}">收藏</button></div>` : '<div class="info"></div>';
  const token = opts.token ? `<input id="token" type="hidden" value="${opts.token}">` : '';
  return `<div class="container"><h3>${code} Test movie</h3><div class="movie">${anchor}${token}</div></div>`;
}
let dispose: (() => void) | undefined;
let fetchSpy: ReturnType<typeof vi.fn>;
let journal: unknown[] = [];
const nativeHost = () => document.querySelector('[data-site-movie-status]')?.shadowRoot?.querySelector<HTMLElement>('[data-native-favorite]');
const native = () => nativeHost()?.shadowRoot;
const nativeButton = () => native()?.querySelector<HTMLButtonElement>('button');
const nativeStatus = () => native()?.querySelector<HTMLElement>('.status');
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
  vi.useFakeTimers(); journal = [];
  history.replaceState(null, '', '/ABC-001');
  document.body.innerHTML = detail('ABC-001', { anchor: 'ABC-001', token: ANCHOR_TOKEN });
  fetchSpy = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ act: 'ok', code: 'ABC-001', token: 'synthetic-page-token-2' }) } as Response));
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    if (message.type === 'SITE_MOVIE:READ_NATIVE_JOURNAL') { callback?.({ success: true, nativeJournal: structuredClone(journal) }); return; }
    if (message.type === 'SITE_MOVIE:WRITE_NATIVE_FAVORITE') {
      if (journal.length && (journal[journal.length - 1] as { result: string }).result === 'unknown') { callback?.({ success: false, error: '上一次原站写结果未确认，请先核对原站再操作' }); return; }
      journal.push(message.journal);
      callback?.({ success: true, nativeJournal: structuredClone(journal) }); return;
    }
    callback?.({ success: true, movie: { ref: message.ref, status: 'untracked', isFavorite: false, authority: { kind: 'local' }, bindingRevision: 0, updatedAt: 1 } });
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); history.replaceState(null, '', '/'); });
describe('detail page native favorite section', () => {
  it('renders a native section distinct from the local favorite button', async () => {
    start(); await tick();
    expect(native()).toBeTruthy();
    expect(nativeHost()?.hidden).toBe(false);
    expect(native()!.textContent).toContain('原站收藏');
    expect(native()!.textContent).not.toContain('待真实登录态验证');
    const local = document.querySelector('[data-site-movie-status]')?.shadowRoot?.querySelector('[data-favorite]');
    expect(local?.textContent).toBe('收藏到拓展');
  });
  it('hides the whole native block when the page has no login anchor', async () => {
    history.replaceState(null, '', '/ABC-001');
    document.body.innerHTML = detail('ABC-001', {});
    start(); await tick();
    expect(nativeHost()?.hidden).toBe(true);
    expect(nativeButton()?.disabled).toBe(true);
  });
  it('sends exactly one request for the clicked movie and confirms success', async () => {
    vi.stubGlobal('fetch', fetchSpy);
    start(); await tick();
    expect(nativeButton()?.disabled).toBe(false);
    nativeButton()!.click(); await tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/ajax/addfavorite.php?code=ABC-001&token=synthetic-page-token-1&floor=');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('include');
    expect(journal).toHaveLength(1);
    expect((journal[0] as { result: string }).result).toBe('known-success');
    expect(nativeStatus()!.textContent).toContain('已确认写入原站收藏');
    expect(nativeButton()?.disabled).toBe(true);
    expect(nativeButton()?.textContent).toContain('已写入原站');
  });
  it('does not send when the page anchor points to another movie', async () => {
    vi.stubGlobal('fetch', fetchSpy);
    history.replaceState(null, '', '/ABC-001');
    document.body.innerHTML = detail('ABC-001', { anchor: 'XYZ-002', token: ANCHOR_TOKEN });
    start(); await tick();
    nativeButton()!.click(); await tick();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(nativeStatus()!.textContent).toContain('页面目标与本片不符');
  });
  it('shows the unconfirmed state for a dropped request and never auto-retries', async () => {
    const flaky = vi.fn(async () => { throw new Error('synthetic network drop'); });
    vi.stubGlobal('fetch', flaky);
    start(); await tick();
    nativeButton()!.click(); await tick();
    expect(flaky).toHaveBeenCalledTimes(1);
    expect(nativeStatus()!.textContent).toContain('结果未确认');
    expect(nativeStatus()!.textContent).toContain('不会自动重试');
    expect(nativeButton()?.disabled).toBe(true);
    await tick(); await tick();
    expect(flaky).toHaveBeenCalledTimes(1);
  });
  it('blocks a second write while the last result is unconfirmed', async () => {
    const flaky = vi.fn(async () => { throw new Error('synthetic network drop'); });
    vi.stubGlobal('fetch', flaky);
    journal.push({ id: 'un-00000001', siteId: 'javbus', origin: location.origin, ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, target: 'ABC-001', intent: 'favorite', at: 1, result: 'unknown' });
    start(); await tick();
    expect(nativeButton()?.disabled).toBe(true);
    expect(nativeStatus()!.textContent).toContain('结果未确认');
    nativeButton()?.click();
    await tick();
    expect(flaky).not.toHaveBeenCalled();
  });
});
