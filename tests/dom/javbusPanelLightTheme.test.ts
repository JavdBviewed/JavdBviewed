/** @file javbusPanelLightTheme.test.ts @description JavBus 注入面板固定白天主题：能力位透传与面板样式 color-scheme 覆盖正反断言 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { applyPanelLightTheme, createSiteRegistry, javbusAdapter, javdbAdapter, missavAdapter } from '../../apps/extension/src/features/siteSupport';
import { createMovieStatusController } from '../../apps/extension/src/features/workMetadata/content/movieStatusPanel';
import { createSourceMovieCaptureController } from '../../apps/extension/src/features/workMetadata/content/sourceMovieCapture';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { missavDetail } from '../fixtures/missav';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

/** 运行时追加的白天覆盖声明：CSS 源文件不含该字面量，出现即能力位生效。 */
const LIGHT = ':host{color-scheme:light}';

const card = (code: string) => `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
const javbusDetail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>
</div></div>`;
const javdbDetail = () => `<div class="movie-panel-info"><h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">ABC-001 Fixture</span></h2></div>`;
const ref = (siteId: string, code: string) => ({ siteId, kind: 'movie', externalId: code });

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
const hosts = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const panelStyle = (selector: string) => hosts(selector)[0]?.shadowRoot?.querySelector('style')?.textContent ?? null;
const nestedPanelStyle = (root: HTMLElement | undefined | null, selector: string) => root?.shadowRoot?.querySelector<HTMLElement>(selector)?.shadowRoot?.querySelector('style')?.textContent ?? null;
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-panel-light' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}
function parseWith(adapter: typeof javbusAdapter, origins: string[], url: string) {
  document.body.innerHTML = adapter === javbusAdapter ? javbusDetail() : adapter === javdbAdapter ? javdbDetail() : missavDetail();
  const page = createSiteRegistry([{ adapter, origins }]).parse({ url, document, pageInstanceId: 'panel-light' });
  if (page.snapshot.kind === 'unsupported') throw new Error(`parse failed: ${page.snapshot.reason}`);
  return page;
}

beforeEach(() => {
  vi.useFakeTimers();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.userExperience.enableSourceInfoPanel = true; // 2026-11-22 面板默认关；本文件锁主题注入，显式开面板
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; refs?: Array<{ externalId: string }> };
    const emptyView = (id: string) => ({ ref: ref('javbus', id), status: 'untracked', isFavorite: false, bindingRevision: 0, updatedAt: 0, authority: { kind: 'local' } });
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: emptyView(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => emptyView(r.externalId)) });
    else callback?.({ success: true });
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  history.replaceState(null, '', '/'); document.body.replaceChildren();
});

describe('panelLightTheme 能力位与注册表透传', () => {
  it('JavBus 声明仅有白天形态，JavDB 与 MissAV 不声明', () => {
    expect(javbusAdapter.panelLightTheme).toBe(true);
    expect(javdbAdapter.panelLightTheme).toBeUndefined();
    expect(missavAdapter.panelLightTheme).toBeUndefined();
  });

  it('注册表按适配器能力位向 context 注入 panelLightTheme', () => {
    const bus = parseWith(javbusAdapter, ['https://www.javbus.com'], 'https://www.javbus.com/ABC-001');
    expect(bus.snapshot.context.panelLightTheme).toBe(true);
    const db = parseWith(javdbAdapter, ['https://javdb.com'], 'https://javdb.com/v/abc-001');
    expect(db.snapshot.context.panelLightTheme).toBe(false);
    const ms = parseWith(missavAdapter, ['https://missav.ws'], 'https://missav.ws/dm75/cn/abc-001-uncensored-leak');
    expect(ms.snapshot.context.panelLightTheme).toBe(false);
    document.body.replaceChildren();
  });

  it('helper 开启时追加覆盖且不破坏原样式，关闭时零改动', () => {
    const bus = parseWith(javbusAdapter, ['https://www.javbus.com'], 'https://www.javbus.com/ABC-001');
    const on = document.createElement('style'); on.textContent = '.a{color:light-dark(#fff,#000)}';
    applyPanelLightTheme(on, bus.snapshot.context);
    expect(on.textContent).toBe('.a{color:light-dark(#fff,#000)}\n' + LIGHT);
    const off = document.createElement('style'); off.textContent = '.a{color:light-dark(#fff,#000)}';
    applyPanelLightTheme(off, { ...bus.snapshot.context, panelLightTheme: false });
    expect(off.textContent).toBe('.a{color:light-dark(#fff,#000)}');
    document.body.replaceChildren();
  });
});

describe('JavBus 注入面板固定白天（真实内容管线）', () => {
  it('详情页状态面板、内嵌原生收藏区与来源捕获面板样式均追加 color-scheme 覆盖', async () => {
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = javbusDetail();
    start(); await tick();
    expect(hosts('[data-site-movie-status]').length).toBeGreaterThan(0);
    expect(panelStyle('[data-site-movie-status]')).toContain(LIGHT);
    const statusHost = hosts('[data-site-movie-status]')[0];
    expect(statusHost?.shadowRoot?.querySelector('[data-native-favorite]')).toBeTruthy();
    expect(nestedPanelStyle(statusHost, '[data-native-favorite]')).toContain(LIGHT);
    expect(panelStyle('[data-site-movie-source]')).toContain(LIGHT);
  });
});

describe('对照站点保持主题自适应（未声明能力位）', () => {
  it('JavDB 详情页挂载的状态与来源面板不含覆盖，且保留原 light-dark 声明', () => {
    const page = parseWith(javdbAdapter, ['https://javdb.com'], 'https://javdb.com/v/abc-001');
    const status = createMovieStatusController();
    const source = createSourceMovieCaptureController();
    status.update(page); source.update(page);
    expect(panelStyle('[data-site-movie-status]')).not.toBeNull();
    expect(panelStyle('[data-site-movie-status]')).not.toContain(LIGHT);
    expect(nestedPanelStyle(hosts('[data-site-movie-status]')[0], '[data-native-favorite]')).not.toContain(LIGHT);
    const sourceStyle = panelStyle('[data-site-movie-source]');
    if (sourceStyle !== null) expect(sourceStyle).not.toContain(LIGHT);
    status.dispose(); source.dispose();
    document.body.replaceChildren();
  });

  it('MissAV 详情页挂载的状态面板不含覆盖', () => {
    const page = parseWith(missavAdapter, ['https://missav.ws'], 'https://missav.ws/dm75/cn/abc-001-uncensored-leak');
    const status = createMovieStatusController();
    status.update(page);
    expect(panelStyle('[data-site-movie-status]')).not.toBeNull();
    expect(panelStyle('[data-site-movie-status]')).not.toContain(LIGHT);
    expect(nestedPanelStyle(hosts('[data-site-movie-status]')[0], '[data-native-favorite]')).not.toContain(LIGHT);
    status.dispose();
    document.body.replaceChildren();
  });
});
