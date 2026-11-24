/**
 * @file javbusScrollPaging.test.ts
 * @description WP-A：JavBus 滚动翻页 spike（消费 a#next 绑定 → 抓取解析 → 去重追加 → 指针迁移 → SITE_LIST:REFLOW）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const item = (code: string) =>
  `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-info"><date>${code}</date></div><div class="photo-frame"><img title="${code} Title" src="/${code}.jpg"></div></a></div>`;
const markup = `<div id="waterfall">${item('TEST-001')}</div><a id="next" href="/page/2">Next</a>`;
const page2Html = `<html><body><div id="waterfall">${item('TEST-002')}${item('TEST-001')}</div><a id="next" href="/page/3">Next</a></body></html>`;

let dispose: (() => void) | undefined;
let fetchMock: ReturnType<typeof vi.fn>;

function settings() {
  const value = structuredClone(DEFAULT_SETTINGS);
  value.routes.javbus = { primary: window.location.origin, alternatives: [] };
  value.emby.recognitionEnabled = false;
  return value;
}

function start(current = enabledSettings()) {
  const target = selectContentRuntime(current, { url: location.href, document, pageInstanceId: 'test' });
  if (target.kind !== 'site') throw new Error('Expected new-site content');
  dispose = startSiteContent(current, target);
  return target;
}

function enabledSettings() {
  const current = settings();
  current.listEnhancement.enableScrollPaging = true;
  return current;
}

describe('javbus scroll paging spike', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    history.replaceState(null, '', '/');
    document.body.innerHTML = markup;
    vi.mocked(getSettings).mockResolvedValue(enabledSettings());
    vi.mocked(chrome.runtime.sendMessage).mockClear();
    fetchMock = vi.fn(async () => ({ status: 200, text: async () => page2Html }));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    history.replaceState(null, '', '/');
  });

  it('appends the next page once, dedupes seen refs, migrates a#next and requests reflow', async () => {
    start();
    window.dispatchEvent(new Event('scroll'));
    // 加载中重复触发只发一次请求
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${location.origin}/page/2`);
    const cards = document.querySelectorAll('#waterfall .item');
    expect(cards).toHaveLength(2);
    expect(document.querySelector('a.movie-box[href="/TEST-002"]')).toBeTruthy();
    expect(document.querySelectorAll('a.movie-box[href="/TEST-001"]')).toHaveLength(1);
    expect(document.querySelector('a#next')?.getAttribute('href')).toBe('/page/3');
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'SITE_LIST:REFLOW' }));
  });

  it('keeps appended cards covered by click enhancement through the observation cycle', async () => {
    start();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    const link = document.querySelector<HTMLAnchorElement>('a.movie-box[href="/TEST-002"]');
    if (!link) throw new Error('Missing appended card');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('loads further pages along the migrated pointer', async () => {
    const page3Html = '<html><body><div id="waterfall">' + item('TEST-004') + '</div></body></html>';
    fetchMock.mockImplementation(async (url: string) => ({
      status: 200,
      text: async () => (String(url).includes('/page/3') ? page3Html : page2Html),
    }));
    start();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelectorAll('#waterfall .item')).toHaveLength(2);
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenLastCalledWith(`${location.origin}/page/3`);
    expect(document.querySelectorAll('#waterfall .item')).toHaveLength(3);
    // 末页无 next：指针移除，再次滚动不再抓取
    expect(document.querySelector('a#next')).toBeNull();
    fetchMock.mockClear();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays inactive when scroll paging is disabled', async () => {
    const current = settings();
    // 滚动翻页默认已翻为开，关闭场景必须显式构造，否则用例实际在测默认值
    current.listEnhancement.enableScrollPaging = false;
    start(current);
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('arms a cooldown on a non-2xx response and resumes afterwards', async () => {
    fetchMock.mockImplementation(async () => ({ status: 429, text: async () => 'rate limited' }));
    start();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('#waterfall .item')).toHaveLength(1);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'SITE_LIST:REFLOW' }));
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementation(async () => ({ status: 200, text: async () => page2Html }));
    await vi.advanceTimersByTimeAsync(45_000);
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('#waterfall .item')).toHaveLength(2);
  });

  it('stops on a route change: state resets and a fresh pointer is consumable', async () => {
    start();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    history.pushState(null, '', '/page/9');
    await vi.advanceTimersByTimeAsync(600);
    // 新路由页仍带 a#next（href 已被改写为 /page/3），滚动可继续消费
    expect(document.querySelector('a#next')?.getAttribute('href')).toBe('/page/3');
    fetchMock.mockClear();
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
