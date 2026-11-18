/**
 * @file detailAnchorsRuntime.test.ts
 * @description WP-B2 #23 锚点优化装配闸：detailAnchors installer 在 JavBus/MissAV 详情页挂
 *              TOP + 磁力区（仅当适配器 bindings.nativeMagnets 在位）悬浮按钮；
 *              开关组合、按钮位形、bindings 失效守护、列表页不装配、dispose 清理逐站点锁定。
 *              JavDB 侧仍由遗留 anchorOptimizationManager 承担（assembleOn 排除，装配序由 siteContentAssemblyLock 锁定）。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const PANEL = '#jdb-detail-anchor-panel';

const javbusDetailMarkup = (code = 'ABC-001', withMagnets = true) => `<div class="container"><h3>${code} Test Title</h3><div class="movie"><div class="info"><p><span class="header">識別碼:</span> <span>${code}</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>${withMagnets ? '<table id="magnet-table"><tbody><tr><td>大衆之哥</td><td><a href="magnet:?xt=urn:btih:0123456789abcdef">磁力連結下載</a></td></tr></tbody></table>' : ''}</div></div>`;
const javbusListMarkup = '<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div></a></div></div>';

/** MissAV 详情合成 DOM（结构源 tests/fixtures/missav.ts；MissAV 无原生磁链表面）。 */
function missavDetailMarkup(path: string) {
  const canonical = `${window.location.origin}${path}`;
  const rows = [
    '<div class="text-secondary"><span>发行日期:</span><time datetime="2025-01-02">2025-01-02</time></div>',
    '<div class="text-secondary"><span>番号:</span><span class="font-medium">ABC-001</span></div>',
    '<div class="text-secondary"><span>标题:</span><span class="font-medium">Synthetic title</span></div>',
  ].join('');
  return `<link rel="canonical" href="${canonical}"><meta property="og:type" content="video.other"><meta property="og:image" content="https://fourhoi.com/sample/cover.jpg"><div class="flex"><div class="flex-1 order-first"><video data-poster="https://fourhoi.com/sample/cover.jpg"></video><div class="mt-4"><h1 class="text-base lg:text-lg text-nord6">ABC-001 Synthetic title</h1></div><div class="space-y-2">${rows}</div></div></div>`;
}

let current: any;
let dispose: (() => void) | undefined;

function buildSettings(site: 'javbus' | 'missav', mutate?: (s: any) => void) {
  const value = structuredClone(DEFAULT_SETTINGS);
  const origin = window.location.origin;
  const hosts: Record<string, string> = { javbus: 'https://www.javbus.com', javdb: 'https://javdb.com', missav: 'https://missav.ws' };
  for (const key of ['javbus', 'javdb', 'missav'] as const) {
    value.routes[key] = { primary: key === site ? origin : hosts[key], alternatives: [] };
  }
  value.userExperience.enableAnchorOptimization = true;
  mutate?.(value);
  return value;
}

async function start(site: 'javbus' | 'missav', path: string, markup: string) {
  dispose?.(); dispose = undefined;
  history.replaceState(null, '', path);
  document.body.innerHTML = markup;
  current = buildSettings(site);
  vi.mocked(getSettings).mockResolvedValue(current);
  const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: `da-${path}` });
  expect(page.snapshot.kind).toBe('detail');
  dispose = startSiteContent(current, { kind: 'site', page });
  await vi.advanceTimersByTimeAsync(0);
}

async function sendSettingsUpdated(next: any) {
  current = next;
  vi.mocked(getSettings).mockResolvedValue(next);
  listener?.({ type: 'settings-updated' });
  await vi.advanceTimersByTimeAsync(0);
}

let listener: ((message: { type?: string }) => void) | undefined;

describe('detailAnchors runtime (WP-B2 #23 锚点优化)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listener = undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((fn) => { listener = fn as never; return true; });
    Object.defineProperty(window, 'scrollTo', { value: vi.fn(), configurable: true, writable: true });
  });
  afterEach(() => {
    dispose?.(); dispose = undefined;
    vi.useRealTimers();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('javbus 详情（有原生磁链表）：挂 TOP + 磁力区 两钮，默认位形 right-center', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    const panel = document.querySelector<HTMLElement>('body > ' + PANEL);
    expect(panel).toBeTruthy();
    expect(panel!.classList.contains('jdb-anchor-right-center')).toBe(true);
    const buttons = Array.from(panel!.querySelectorAll<HTMLButtonElement>('button'));
    expect(buttons.map(b => b.dataset.anchorTarget)).toEqual(['top', 'magnets']);
    // 磁力钮：点击滚动到原生磁链区（适配器 bindings，不重复解析）
    buttons.find(b => b.dataset.anchorTarget === 'magnets')!.click();
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
    const top = Number((window.scrollTo as any).mock.calls.at(-1)?.[0]?.top);
    expect(Number.isFinite(top)).toBe(true);
    // TOP 钮：回顶
    (window.scrollTo as any).mockClear();
    buttons.find(b => b.dataset.anchorTarget === 'top')!.click();
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('javbus 详情（无磁链表）：只挂 TOP；磁力钮不做失效守护不误滚', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', false));
    const panel = document.querySelector<HTMLElement>(PANEL);
    expect(panel).toBeTruthy();
    expect(panel!.querySelector('button[data-anchor-target="magnets"]')).toBeFalsy();
    expect(panel!.querySelector('button[data-anchor-target="top"]')).toBeTruthy();
  });

  it('磁力区钮点击时磁链根已被换页移除：守护回退不滚动不抛错', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    document.getElementById('magnet-table')!.remove();
    (window.scrollTo as any).mockClear();
    document.querySelector<HTMLButtonElement>(PANEL + ' button[data-anchor-target="magnets"]')!.click();
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('missav 详情：只挂 TOP（无原生磁链绑定面）', async () => {
    await start('missav', '/dm75/cn/abc-001', missavDetailMarkup('/dm75/cn/abc-001'));
    const panel = document.querySelector<HTMLElement>('body > ' + PANEL);
    expect(panel).toBeTruthy();
    expect(Array.from(panel!.querySelectorAll('button')).map(b => (b as HTMLButtonElement).dataset.anchorTarget)).toEqual(['top']);
  });

  it('开关组合（settings-updated）：总开关关闭撤面板；位形切换 right-bottom', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    expect(document.querySelector(PANEL)).toBeTruthy();

    await sendSettingsUpdated(buildSettings('javbus', s => { s.userExperience.enableAnchorOptimization = false; }));
    expect(document.querySelector(PANEL)).toBeFalsy();

    await sendSettingsUpdated(buildSettings('javbus', s => { s.anchorOptimization.buttonPosition = 'right-bottom'; }));
    const panel = document.querySelector<HTMLElement>(PANEL);
    expect(panel).toBeTruthy();
    expect(panel!.classList.contains('jdb-anchor-right-bottom')).toBe(true);
    expect(panel!.classList.contains('jdb-anchor-right-center')).toBe(false);
  });

  it('列表页不装配；dispose 清理面板与样式', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    expect(document.querySelector(PANEL)).toBeTruthy();
    expect(document.getElementById('jdb-detail-anchor-panel-style')).toBeTruthy();
    dispose?.(); dispose = undefined;
    expect(document.querySelector(PANEL)).toBeFalsy();
    expect(document.getElementById('jdb-detail-anchor-panel-style')).toBeFalsy();

    history.replaceState(null, '', '/');
    document.body.innerHTML = javbusListMarkup;
    const listSettings = buildSettings('javbus');
    vi.mocked(getSettings).mockResolvedValue(listSettings);
    const page = createContentSiteRegistry(listSettings).parse({ url: location.href, document, pageInstanceId: 'da-list' });
    expect(page.snapshot.kind).toBe('list');
    dispose = startSiteContent(listSettings, { kind: 'site', page });
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector(PANEL)).toBeFalsy();
  });
});
