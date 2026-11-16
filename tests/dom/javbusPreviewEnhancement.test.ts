/**
 * @file javbusPreviewEnhancement.test.ts
 * @description WP-A：JavBus 列表悬停预览 installer（复用 previewHoverController + TEST 番号免网络链路）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const card = (code: string, withDate = true) =>
  `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-info">${withDate ? `<date>${code}</date>` : ''}</div><div class="photo-frame"><img title="${code} Title" src="/${code}.jpg"></div></a></div>`;
const markup = `<div id="waterfall">${card('TEST-001')}</div>`;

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

const host = () => document.querySelector<HTMLElement>('#waterfall .item .photo-frame');

function hoverIn() {
  const img = host()?.querySelector('img');
  if (!img) throw new Error('Missing cover image');
  img.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
}

function hoverOut() {
  const img = host()?.querySelector('img');
  if (!img) throw new Error('Missing cover image');
  img.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
}

describe('javbus list preview installer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/');
    document.body.innerHTML = markup;
    localStorage.clear();
    vi.mocked(getSettings).mockResolvedValue(settings());
    vi.mocked(chrome.runtime.sendMessage).mockClear();
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
    history.replaceState(null, '', '/');
    localStorage.clear();
  });

  it('marks the photo-frame cover host as previewable', () => {
    start();
    expect(host()?.classList.contains('x-preview')).toBe(true);
  });

  it('loads a TEST-code preview video into the host after the hover delay', async () => {
    start();
    hoverIn();
    expect(host()?.querySelector('video')).toBeNull();
    await vi.advanceTimersByTimeAsync(1100);
    const video = host()?.querySelector('video');
    expect(video).toBeTruthy();
    expect(video?.getAttribute('src') ?? video?.querySelector('source')?.src ?? '').toContain('BigBuckBunny.mp4');
    expect(video?.volume).toBeCloseTo(settings().listEnhancement.previewVolume ?? 0.2, 5);
    hoverOut();
    expect(host()?.querySelector('video')).toBeNull();
  });

  it('skips cards without a parsed code', () => {
    document.body.innerHTML = `<div id="waterfall">${card('NOVIDEO', false)}</div>`;
    start();
    const bareHost = document.querySelector<HTMLElement>('#waterfall .item .photo-frame');
    expect(bareHost?.classList.contains('x-preview')).toBeFalsy();
  });

  it('does not mark hosts when the preview master switch is off', () => {
    const current = settings();
    current.listEnhancement.enableVideoPreview = false;
    start(current);
    expect(host()?.classList.contains('x-preview')).toBeFalsy();
  });

  it('does not mark hosts when only list-scope preview is off', () => {
    const current = settings();
    current.listEnhancement.enableVideoPreviewList = false;
    start(current);
    expect(host()?.classList.contains('x-preview')).toBeFalsy();
  });

  it('applies preview volume from settings when configured', async () => {
    const current = settings();
    current.listEnhancement.previewVolume = 0.6;
    start(current);
    hoverIn();
    await vi.advanceTimersByTimeAsync(1100);
    expect(host()?.querySelector('video')?.volume).toBeCloseTo(0.6, 5);
  });
});
