/**
 * @file detailEntryPanelRuntime.test.ts
 * @description WP-B 装配闸：外部入口面板 installer 在 JavBus/MissAV 详情页挂载
 *              「在线可看」（G1 点击触发、挂载零外网请求）+ 外部搜索 + 字幕搜索入口；
 *              闸组合、番号缺失回退 slug、离开详情/释放清理、设置变更重挂逐站点锁定。
 *              JavDB 老链路不经 detailEntryPanel（装配序由 siteContentAssemblyLock 锁定）。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { defaultHttpClient } from '../../apps/extension/src/platform/network/httpClient';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
vi.mock('../../apps/extension/src/platform/network/httpClient', () => ({ defaultHttpClient: { getDocument: vi.fn() } }));
vi.mock('../../apps/extension/src/platform/storage/sessionResultCache', () => ({
    SESSION_RESULT_TTL: { onlineAvailability: 720000, relatedLists: 600000, fc2: 1200000, magnetsExternal: 480000, default: 600000 },
    clearSessionResultMemory: vi.fn(),
    getSessionResult: vi.fn(async () => null),
    setSessionResult: vi.fn(async () => undefined),
    getOrFetchSessionResult: vi.fn(async (_ns: string, _id: string, fetcher: () => Promise<unknown>) => ({ data: await fetcher(), fromCache: false })),
}));

const ONLINE_PANEL = '#jdb-online-availability-panel';
const EXTERNAL_PANEL = '#jdb-external-search-panel';
const SUBTITLE_PANEL = '#jdb-subtitle-search-panel';
const HOST = '#jdb-detail-entry-panel';

const javbusDetailMarkup = (code = 'ABC-001') => `<div class="container"><h3>${code} Test Title</h3><div class="movie"><div class="info"><p><span class="header">識別碼:</span> <span>${code}</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div></div></div>`;
const javbusListMarkup = '<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div></a></div></div>';

/** MissAV 详情合成 DOM（结构源 tests/fixtures/missav.ts，origin 换成本机 location.origin 以过 canonical===context.url）。 */
function missavDetailMarkup(path: string, withCode = true) {
  const canonical = `${window.location.origin}${path}`;
  const rows = [
    '<div class="text-secondary"><span>发行日期:</span><time datetime="2025-01-02">2025-01-02</time></div>',
    ...(withCode ? ['<div class="text-secondary"><span>番号:</span><span class="font-medium">ABC-001</span></div>'] : []),
    '<div class="text-secondary"><span>标题:</span><span class="font-medium">Synthetic title</span></div>',
    '<div class="text-secondary"><span>女优:</span><a href="' + canonical.replace(path, '') + '/dm31/cn/actresses/actor-a">Actor A</a></div>',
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
  value.emby.recognitionEnabled = false;
  value.searchEngines = [
    { id: 'google', name: 'Google', urlTemplate: 'https://www.google.com/search?q={{ID}}' },
    { id: 'scat', name: 'SubtitleCat', urlTemplate: 'https://subtitlecat.com/search?q={{ID}}', category: 'subtitle' },
  ];
  mutate?.(value);
  return value;
}

async function start(site: 'javbus' | 'missav', path: string, markup: string) {
  dispose?.(); dispose = undefined;
  history.replaceState(null, '', path);
  document.body.innerHTML = markup;
  current = buildSettings(site);
  vi.mocked(getSettings).mockResolvedValue(current);
  const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: `dep-${path}` });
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

const mismatchDoc = () => new DOMParser().parseFromString('<html><body>not found</body></html>', 'text/html');

describe('detailEntryPanel runtime (WP-B 外部入口面板)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listener = undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((fn) => { listener = fn as never; return true; });
    vi.mocked(defaultHttpClient.getDocument).mockImplementation(async () => mismatchDoc());
  });
  afterEach(() => {
    dispose?.(); dispose = undefined;
    vi.useRealTimers();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('javbus 详情：三入口挂 .movie 内本容器，在线可看首帧未检测零外网请求，点击才探测', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    const host = document.querySelector<HTMLElement>('.movie ' + HOST);
    expect(host).toBeTruthy();
    // G1：挂载零请求，首帧「未检测」+「开始检测」按钮
    expect(defaultHttpClient.getDocument).not.toHaveBeenCalled();
    const online = host!.querySelector(ONLINE_PANEL);
    expect(online?.textContent).toContain('在线可看');
    expect(online?.textContent).toContain('未检测');
    const button = online?.querySelector<HTMLButtonElement>('.jdb-online-recheck');
    expect(button?.textContent).toBe('开始检测');
    // 搜索/字幕面板：复用 JavDB 同款结构与番号语义
    const external = host!.querySelector(EXTERNAL_PANEL);
    expect(external?.textContent).toContain('外部搜索');
    expect(String(external?.querySelector('a')?.getAttribute('href')).toLowerCase()).toContain('abc-001');
    const subtitle = host!.querySelector(SUBTITLE_PANEL);
    expect(subtitle?.textContent).toContain('字幕搜索');
    // 顺序：在线可看 → 外部搜索 → 字幕搜索
    const kids = Array.from(host!.children);
    expect(kids.indexOf(online!)).toBeLessThan(kids.indexOf(external!));
    expect(kids.indexOf(external!)).toBeLessThan(kids.indexOf(subtitle!));

    vi.mocked(defaultHttpClient.getDocument).mockImplementation(async (url: string) => (
      String(url).includes('jable.tv')
        ? new DOMParser().parseFromString(`<link rel="canonical" href="${url}"><meta property="og:type" content="video.movie"><div class="video-info"><div class="info-header">ABC-001</div></div><video></video>`, 'text/html')
        : mismatchDoc()
    ));
    button!.click();
    // 探测链在虚拟时钟里逐站推进（每站最长 ~8s，10 站需 ~80s 窗口），固定窗口而非 runAll（避免其它控制器的周期定时器被当作死循环）
    await vi.advanceTimersByTimeAsync(120000);
    expect(defaultHttpClient.getDocument).toHaveBeenCalled();
    const urls = vi.mocked(defaultHttpClient.getDocument).mock.calls.map(call => String(call[0]));
    expect(urls.some(u => u.toLowerCase().includes('abc-001'))).toBe(true);
    // renderResults 逐站重写面板并重挂按钮（JavDB 遗留同款行为）→ 从文档重查活节点断言终态
    const livePanel = document.querySelector<HTMLElement>(HOST + ' ' + ONLINE_PANEL);
    expect(livePanel?.textContent).toContain('Jable');
    expect(livePanel?.querySelector('.jdb-online-recheck')?.textContent).toBe('重检');
    expect(document.querySelectorAll(ONLINE_PANEL)).toHaveLength(1);
  });

  it('javbus：总闸关闭撤全部入口；在线可看子闸关闭只留搜索/字幕（settings-updated 重挂）', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    expect(document.querySelector(ONLINE_PANEL)).toBeTruthy();
    expect(document.querySelector(EXTERNAL_PANEL)).toBeTruthy();

    await sendSettingsUpdated(buildSettings('javbus', s => { s.videoEnhancement.enableExternalEntryPanel = false; }));
    expect(document.querySelector(HOST)?.querySelector(ONLINE_PANEL)).toBeFalsy();
    expect(document.querySelector(ONLINE_PANEL)).toBeFalsy();
    expect(document.querySelector(EXTERNAL_PANEL)).toBeFalsy();
    expect(document.querySelector(SUBTITLE_PANEL)).toBeFalsy();

    await sendSettingsUpdated(buildSettings('javbus', s => { s.videoEnhancement.enableOnlineAvailability = false; }));
    expect(document.querySelector(ONLINE_PANEL)).toBeFalsy();
    expect(document.querySelector(EXTERNAL_PANEL)).toBeTruthy();
    expect(document.querySelector(SUBTITLE_PANEL)).toBeTruthy();
  });

  it('missav 详情：三入口挂 .order-first 内本容器，搜索入口按番号语义', async () => {
    await start('missav', '/dm75/cn/abc-001', missavDetailMarkup('/dm75/cn/abc-001'));
    const host = document.querySelector<HTMLElement>('.order-first ' + HOST);
    expect(host).toBeTruthy();
    expect(host!.querySelector(ONLINE_PANEL)?.textContent).toContain('在线可看');
    expect(host!.querySelector(ONLINE_PANEL)?.textContent).toContain('未检测');
    expect(defaultHttpClient.getDocument).not.toHaveBeenCalled();
    const external = host!.querySelector(EXTERNAL_PANEL);
    expect(String(external?.querySelector('a')?.getAttribute('href')).toLowerCase()).toContain('abc-001');
    expect(host!.querySelector(SUBTITLE_PANEL)).toBeTruthy();
  });

  it('missav 番号字段缺失：回退详情 URL slug 绑定入口', async () => {
    await start('missav', '/dm75/cn/fuza-123', missavDetailMarkup('/dm75/cn/fuza-123', false));
    const host = document.querySelector<HTMLElement>('.order-first ' + HOST);
    expect(host?.querySelector(ONLINE_PANEL)).toBeTruthy();
    const external = host?.querySelector(EXTERNAL_PANEL);
    expect(String(external?.querySelector('a')?.getAttribute('href')).toLowerCase()).toContain('fuza-123');
  });

  it('列表页不装配入口；dispose 清理面板与容器', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001'));
    expect(document.querySelector(HOST)).toBeTruthy();
    dispose?.(); dispose = undefined;
    expect(document.querySelector(HOST)).toBeFalsy();
    expect(document.querySelector(ONLINE_PANEL)).toBeFalsy();
    expect(document.querySelector(EXTERNAL_PANEL)).toBeFalsy();

    history.replaceState(null, '', '/');
    document.body.innerHTML = javbusListMarkup;
    const listSettings = buildSettings('javbus');
    vi.mocked(getSettings).mockResolvedValue(listSettings);
    const page = createContentSiteRegistry(listSettings).parse({ url: location.href, document, pageInstanceId: 'dep-list' });
    expect(page.snapshot.kind).toBe('list');
    dispose = startSiteContent(listSettings, { kind: 'site', page });
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector(HOST)).toBeFalsy();
    expect(document.querySelector(ONLINE_PANEL)).toBeFalsy();
  });
});
