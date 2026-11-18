/** @file javbusViewedCapture.test.ts @description JavBus 详情自动录入已浏览并驱动列表标记与过滤 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { createSiteRegistry, javbusAdapter, javdbAdapter, missavAdapter } from '../../apps/extension/src/features/siteSupport';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const card = (code: string) => `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
const detail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>
</div></div>`;
const ref = (code: string) => ({ siteId: 'javbus', kind: 'movie', externalId: code });

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let rows: Map<string, string>;
/** 未写过的来源与 localMovieService.initial 同形：status untracked、updatedAt 0；写过则 updatedAt 非 0。 */
function view(code: string, extra: Record<string, unknown> = {}) {
  const status = rows.get(code) ?? 'untracked';
  return { ref: ref(code), status, isFavorite: false, bindingRevision: 0, updatedAt: rows.has(code) ? 1 : 0, authority: { kind: 'local' }, ...extra };
}
const hosts = () => [...document.querySelectorAll<HTMLElement>('[data-site-movie-status]')];
const item = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`)!;
const setStatusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:SET_STATUS');
const reflowCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_LIST:REFLOW');
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-viewed' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers(); rows = new Map();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; refs?: Array<{ externalId: string }>; status?: string; isFavorite?: boolean };
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.externalId)) });
    else if (m.type === 'SITE_MOVIE:SET_STATUS') {
      rows.set(m.ref!.externalId, m.status!);
      callback?.({ success: true, movie: view(m.ref!.externalId) });
      // 模拟后台 notifyOtherTabs 回环，验证自动录入不重复触发。
      (globalThis as { __siteListener?: (msg: { type: string }) => void }).__siteListener?.({ type: 'SITE_MOVIE:CHANGED' });
    } else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  history.replaceState(null, '', '/'); document.body.replaceChildren();
});

describe('JavBus 已浏览自动录入', () => {
  it('进入作品页即写入已浏览，且来源徽标显示已浏览', async () => {
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(1);
    expect(setStatusCalls()[0][0]).toMatchObject({ type: 'SITE_MOVIE:SET_STATUS', ref: ref('ABC-001'), status: 'browsed' });
    expect(rows.get('ABC-001')).toBe('browsed');
    await tick();
    expect(setStatusCalls()).toHaveLength(1); // CHANGED 回环后不再重写
    const pressed = hosts()[0]?.shadowRoot?.querySelector<HTMLButtonElement>('[data-status="browsed"]');
    expect(pressed?.getAttribute('aria-pressed')).toBe('true');
  });

  it('「访问录入番号库」开关关闭后进入详情零自动录入', async () => {
    settings.userExperience.enableVisitRecording = false;
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(0);
    expect(rows.get('ABC-001')).toBeUndefined();
  });

  it('子开关「详情页进入即录入」关闭后同样停写（主开关保持开）', async () => {
    settings.userExperience.enableVisitRecordingDetail = false;
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(0);
  });

  it('已显式标记未标记的来源保持原样，不自动改写', async () => {
    rows.set('ABC-001', 'untracked'); // 用户此前手动点过「未标记」，行已持久化（updatedAt 非 0）
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(0);
    expect(rows.get('ABC-001')).toBe('untracked');
  });

  it('共用既有记录（legacy 关联）时不做本机自动写入', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
      const m = message as { type: string; ref?: { externalId: string } };
      if (m.type === 'SITE_MOVIE:GET') {
        callback?.({ success: true, movie: view(m.ref!.externalId, { status: 'want', updatedAt: 1, authority: { kind: 'legacy', legacyRecordId: 'old-1', via: 'proven-identity' } }) });
      } else if (m.type === 'SITE_MOVIE:SET_STATUS') { /* 不应发生 */ } else callback?.({ success: true });
    });
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(0);
  });

  it('列表页复用录入结果：已浏览徽标出现，开启隐藏后卡片隐藏并触发重排', async () => {
    settings.display.hideBrowsed = true;
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start(); await tick();
    expect(rows.get('ABC-001')).toBe('browsed');
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('XYZ-002')}</div>`;
    history.pushState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate'));
    await tick();
    expect(item('ABC-001').style.display).toBe('none');
    expect(item('ABC-001').hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(item('XYZ-002').style.display).not.toBe('none');
    expect(reflowCalls().length).toBeGreaterThan(0);
    settings.display.hideBrowsed = false;
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    expect(item('ABC-001').style.display).not.toBe('none');
    // 徽标：关闭隐藏后已浏览状态仍标注在卡片上
    settings.listEnhancement.showStatusBadge = true;
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    const badge = document.querySelector<HTMLElement>('[data-site-movie-card]')?.shadowRoot?.querySelector<HTMLElement>('.badge');
    expect(badge?.dataset.movieStatus).toBe('browsed');
  });
});

describe('站点自动录入能力位', () => {
  const registry = (...registrations: Parameters<typeof createSiteRegistry>[0]) => createSiteRegistry(registrations);
  it('JavBus 与 MissAV 声明详情页自动录入，JavDB 走遗留链路不经能力位', () => {
    expect(javbusAdapter.autoRecordViewedOnDetail).toBe(true);
    expect(javdbAdapter.autoRecordViewedOnDetail).toBeUndefined();
    expect(missavAdapter.autoRecordViewedOnDetail).toBe(true);
    document.body.innerHTML = detail();
    const page = registry({ adapter: javbusAdapter, origins: ['https://www.javbus.com'] })
      .parse({ url: 'https://www.javbus.com/ABC-001', document, pageInstanceId: 'cap' });
    if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
    expect(page.snapshot.context.autoRecordViewedOnDetail).toBe(true);
    document.body.replaceChildren();
  });
});
