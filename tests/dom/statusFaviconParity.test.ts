/** @file statusFaviconParity.test.ts @description 「更换网页图标」三站语义：映射纯函数 + JavBus 新运行时接线 + JavDB 遗留门控 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS, VIDEO_STATUS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { statusFaviconStateFor, statusFaviconUrlFor } from '../../apps/extension/src/features/videoStatus/statusFavicon';
import { updateFaviconForStatus } from '../../apps/extension/src/features/videoStatus/statusManager';
import { STATE, setCurrentFaviconState } from '../../apps/extension/src/features/contentState';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const detail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>
</div></div>`;
const ref = (code: string) => ({ siteId: 'javbus', kind: 'movie', externalId: code });
/** setFavicon 会追加 data-URI 强刷壳，首个 icon link 即当前生效图标。 */
const iconLink = () => document.querySelector<HTMLLinkElement>('head link[rel="icon"]');

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let rows: Map<string, string>;
function view(code: string) {
  const status = rows.get(code) ?? 'untracked';
  return { ref: ref(code), status, isFavorite: false, bindingRevision: 0, updatedAt: rows.has(code) ? 1 : 0, authority: { kind: 'local' } };
}
async function tick() { await vi.advanceTimersByTimeAsync(20); }

beforeEach(() => {
  vi.useFakeTimers(); rows = new Map();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; refs?: Array<{ externalId: string }> };
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.externalId)) });
    else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  document.head.innerHTML = ''; document.body.replaceChildren();
  history.replaceState(null, '', '/');
});

describe('favicon 状态映射（站点无关纯函数）', () => {
  it('已看→viewed、想看→want、无记录/untracked→original、其余已跟踪→browsed', () => {
    expect(statusFaviconStateFor(VIDEO_STATUS.VIEWED)).toBe('viewed');
    expect(statusFaviconStateFor(VIDEO_STATUS.WANT)).toBe('want');
    expect(statusFaviconStateFor(VIDEO_STATUS.UNTRACKED)).toBe('original');
    expect(statusFaviconStateFor(null)).toBe('original');
    expect(statusFaviconStateFor(VIDEO_STATUS.BROWSED)).toBe('browsed');
    expect(statusFaviconUrlFor('viewed')).toContain('switch-viewed.png');
    expect(statusFaviconUrlFor('want')).toContain('switch-want.png');
    expect(statusFaviconUrlFor('browsed')).toContain('switch-browsed.png');
  });
});

describe('JavBus 详情页图标接线（statusFavicon installer）', () => {
  beforeEach(() => { rows.set('ABC-001', 'browsed'); });
  const start = (pageInstanceId: string) => {
    const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId });
    if (target.kind !== 'site') throw new Error('Expected JavBus content');
    dispose = startSiteContent(settings, target);
  };

  it('开关开：进入已浏览详情，标签图标换为状态图标', async () => {
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start('fav'); await tick();
    expect(iconLink()?.href).toContain('assets/switch-browsed.png');
  });

  it('开关关保持原图标；中途开→贴上；再关→即时恢复', async () => {
    settings.userExperience.enableStatusFavicon = false;
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
    start('fav-off'); await tick();
    expect(iconLink()?.getAttribute('href')).toBe('/original.ico');
    settings.userExperience.enableStatusFavicon = true;
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    expect(iconLink()?.href).toContain('assets/switch-browsed.png');
    settings.userExperience.enableStatusFavicon = false;
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    // 控制器捕获的是解析后的绝对 href，恢复时带 ?t= 防缓存后缀
    expect(iconLink()?.getAttribute('href')).toMatch(/\/original\.ico\?t=\d+$/);
  });
});

describe('JavDB 遗留 statusManager 门控', () => {
  const FAV = 'https://javdb.com/favicon.ico';
  beforeEach(() => {
    document.head.innerHTML = `<link rel="icon" href="${FAV}">`;
    STATE.originalFaviconUrl = FAV;
    setCurrentFaviconState(null);
    STATE.settings = structuredClone(DEFAULT_SETTINGS);
    STATE.records = {};
  });
  afterEach(() => {
    STATE.settings = null as unknown as typeof STATE.settings;
    STATE.records = {};
    STATE.originalFaviconUrl = '';
    setCurrentFaviconState(null);
  });

  it('开关开：已看状态贴状态图标（既有行为零变化）', () => {
    updateFaviconForStatus(VIDEO_STATUS.VIEWED);
    expect(iconLink()?.href).toContain('assets/switch-viewed.png');
  });

  it('开关关：已贴状态图标时恢复站点原图标；本就未动时不碰 DOM', () => {
    updateFaviconForStatus(VIDEO_STATUS.VIEWED);
    expect(iconLink()?.href).toContain('switch-viewed.png');
    (STATE.settings as unknown as { userExperience: Record<string, unknown> }).userExperience.enableStatusFavicon = false;
    updateFaviconForStatus(VIDEO_STATUS.WANT);
    expect(iconLink()?.getAttribute('href')).toContain('/favicon.ico?t=');
    // 已恢复原图标后再调用不应重写 DOM
    const before = iconLink();
    updateFaviconForStatus(VIDEO_STATUS.VIEWED);
    expect(iconLink()).toBe(before);
  });
});
