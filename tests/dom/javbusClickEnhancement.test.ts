/**
 * @file javbusClickEnhancement.test.ts
 * @description WP-A：JavBus 列表卡点击增强 installer（左键统一跳转 + 右键后台打开 + 总开关回退）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const markup = '<div id="waterfall">'
  + '<div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div><div class="photo-frame"><img title="Title A" src="/a.jpg"></div></a></div>'
  + '<div class="item"><a class="movie-box" href="/XYZ-002"><div class="photo-info"><date>XYZ-002</date></div><div class="photo-frame"><img title="Title B" src="/b.jpg"></div></a></div>'
  + '</div>';

let dispose: (() => void) | undefined;

function settings() {
  const value = structuredClone(DEFAULT_SETTINGS);
  value.routes.javbus = { primary: window.location.origin, alternatives: [] };
  value.emby.recognitionEnabled = false;
  return value;
}

function start(current = settings()) {
  const target = selectContentRuntime(current, { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected new-site content');
  dispose = startSiteContent(current, target);
  return target;
}

function clickLink(href: string, init: MouseEventInit = {}) {
  const link = document.querySelector<HTMLAnchorElement>(`a.movie-box[href="${href}"]`);
  if (!link) throw new Error(`Missing link ${href}`);
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  link.dispatchEvent(event);
  return event;
}

describe('javbus click enhancement installer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/');
    document.body.innerHTML = markup;
    vi.mocked(getSettings).mockResolvedValue(settings());
    vi.mocked(chrome.runtime.sendMessage).mockClear();
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
    history.replaceState(null, '', '/');
  });

  it('intercepts plain left click on movie-box links', () => {
    start();
    expect(clickLink('/ABC-001').defaultPrevented).toBe(true);
  });

  it('leaves modifier clicks to the browser', () => {
    start();
    expect(clickLink('/ABC-001', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(clickLink('/XYZ-002', { metaKey: true }).defaultPrevented).toBe(false);
    expect(clickLink('/XYZ-002', { shiftKey: true }).defaultPrevented).toBe(false);
  });

  it('opens movie-box links in a background tab on context menu when enabled', () => {
    start();
    const link = document.querySelector<HTMLAnchorElement>('a.movie-box[href="/ABC-001"]');
    if (!link) throw new Error('Missing link');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'OPEN_TAB_BACKGROUND',
      url: `${location.origin}/ABC-001`,
    }));
  });

  it('does not intercept context menu when right-click background is disabled', () => {
    const current = settings();
    current.listEnhancement.enableRightClickBackground = false;
    start(current);
    const link = document.querySelector<HTMLAnchorElement>('a.movie-box[href="/ABC-001"]');
    if (!link) throw new Error('Missing link');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not intercept clicks when the click enhancement master switch is off', () => {
    const current = settings();
    current.listEnhancement.enableClickEnhancement = false;
    start(current);
    expect(clickLink('/ABC-001').defaultPrevented).toBe(false);
  });

  it('stops intercepting after settings reconfigure turns the switch off', async () => {
    start();
    expect(clickLink('/ABC-001').defaultPrevented).toBe(true);
    const next = settings();
    next.listEnhancement.enableClickEnhancement = false;
    vi.mocked(getSettings).mockResolvedValue(next);
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
    (listener as (message: unknown) => void)?.({ type: 'settings-updated' });
    await vi.advanceTimersByTimeAsync(0);
    expect(clickLink('/XYZ-002').defaultPrevented).toBe(false);
  });

  it('covers cards appended after the first page cycle', async () => {
    start();
    const waterfall = document.querySelector('#waterfall');
    if (!waterfall) throw new Error('Missing waterfall');
    const extra = document.createElement('div');
    extra.className = 'item';
    extra.innerHTML = '<a class="movie-box" href="/NEW-003"><div class="photo-info"><date>NEW-003</date></div><div class="photo-frame"><img title="New" src="/c.jpg"></div></a>';
    waterfall.appendChild(extra);
    await vi.advanceTimersByTimeAsync(0);
    expect(clickLink('/NEW-003').defaultPrevented).toBe(true);
  });

  it('leaves non-card anchors untouched', () => {
    start();
    const anchor = document.createElement('a');
    anchor.href = '/forum/';
    anchor.textContent = 'forum';
    document.body.appendChild(anchor);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    anchor.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
