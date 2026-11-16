/**
 * @file missavClickEnhancement.test.ts
 * @description WP-A：MissAV 列表卡点击增强 installer（R5 声明站点装配半区）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const markup = '<div class="grid grid-cols-2">'
  + '<div class="thumbnail"><a class="text-secondary" href="/en/abc-001"><div class="relative"><img src="/a.jpg" alt="ABC-001"><div>ABC-001</div></div></a></div>'
  + '<div class="thumbnail"><a class="text-secondary" href="/en/xyz-002"><div class="relative"><img src="/b.jpg" alt="XYZ-002"><div>XYZ-002</div></div></a></div>'
  + '</div>';

let dispose: (() => void) | undefined;

function settings() {
  const value = structuredClone(DEFAULT_SETTINGS);
  value.routes.missav = { primary: window.location.origin, alternatives: [] };
  value.emby.recognitionEnabled = false;
  return value;
}

function start(current = settings()) {
  const target = selectContentRuntime(current, { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected new-site content');
  dispose = startSiteContent(current, target);
  return target;
}

function clickCard(href: string, init: MouseEventInit = {}) {
  const link = document.querySelector<HTMLAnchorElement>(`a.text-secondary[href="${href}"]`);
  if (!link) throw new Error(`Missing link ${href}`);
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  link.dispatchEvent(event);
  return event;
}

describe('missav click enhancement installer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/en');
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

  it('intercepts plain left click on movie card links', () => {
    start();
    expect(clickCard('/en/abc-001').defaultPrevented).toBe(true);
  });

  it('leaves modifier clicks to the browser', () => {
    start();
    expect(clickCard('/en/abc-001', { ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('opens card links in a background tab on context menu when enabled', () => {
    start();
    const link = document.querySelector<HTMLAnchorElement>('a.text-secondary[href="/en/abc-001"]');
    if (!link) throw new Error('Missing link');
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'OPEN_TAB_BACKGROUND',
      url: `${location.origin}/en/abc-001`,
    }));
  });

  it('does not intercept clicks when the click enhancement master switch is off', () => {
    const current = settings();
    current.listEnhancement.enableClickEnhancement = false;
    start(current);
    expect(clickCard('/en/abc-001').defaultPrevented).toBe(false);
  });

  it('does not attach the video preview markers on MissAV (native preview stays)', () => {
    start();
    expect(document.querySelector('.x-preview')).toBeNull();
  });
});
