/** @file javbusContentFilter.test.ts @description contentFilter 关键词引擎经站点声明面在 JavBus 列表页生效 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { createSiteRegistry, javbusAdapter, javdbAdapter, missavAdapter } from '../../apps/extension/src/features/siteSupport';
import { contentFilterManager } from '../../apps/extension/src/features/contentFilter';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import type { KeywordFilterRule } from '../../apps/extension/src/types';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const card = (code: string, title: string) =>
  `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg" title="${title}"></div><div class="photo-info"><span>${code}<br>${title}</span><date>${code}</date></div></a></div>`;
const list = (...codes: Array<[string, string]>) => `<div id="waterfall">${codes.map(([c, t]) => card(c, t)).join('')}</div>`;
const detail = () => `<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">
  <div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>
  <div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>
</div></div>`;

const rule = (over: Partial<KeywordFilterRule> = {}): KeywordFilterRule => ({
  id: 'r1', name: 'kw', keyword: 'Synthetic', isRegex: false, caseSensitive: false,
  action: 'hide', enabled: true, fields: ['title'], ...over,
});

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
const item = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`)!;
const applied = () => document.querySelectorAll('[data-filter-applied]');
async function tick(ms = 1600) { await vi.advanceTimersByTimeAsync(ms); }
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-filter' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  settings.userExperience.enableContentFilter = true;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => callback?.({ success: true }));
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(() => undefined);
});
afterEach(() => {
  dispose?.(); dispose = undefined;
  // contentFilterManager 是全局单例：逐用例销毁，避免 observer/isInitialized 泄漏到下一个用例。
  contentFilterManager.destroy();
  vi.useRealTimers();
  history.replaceState(null, '', '/'); document.body.replaceChildren();
});

describe('JavBus 关键词过滤（contentFilter 声明式适配）', () => {
  it('标题规则命中即隐藏，未命中卡片保留', async () => {
    settings.contentFilter.keywordRules = [rule()];
    history.replaceState(null, '', '/');
    document.body.innerHTML = list(['ABC-001', 'Synthetic uncensored movie'], ['DEF-002', 'Ordinary uncensored movie']);
    start(); await tick();
    expect(item('ABC-001').dataset.filterApplied).toBe('hide');
    expect(item('ABC-001').style.display).toBe('none');
    expect(item('DEF-002').hasAttribute('data-filter-applied')).toBe(false);
    expect(item('DEF-002').style.display).not.toBe('none');
  });

  it('番号规则经声明面命中（.photo-info date 提取 video-code）', async () => {
    settings.contentFilter.keywordRules = [rule({ fields: ['video-code'], keyword: 'ABC-001' })];
    history.replaceState(null, '', '/');
    document.body.innerHTML = list(['ABC-001', 'Synthetic uncensored movie'], ['DEF-002', 'Ordinary uncensored movie']);
    start(); await tick();
    expect(item('ABC-001').dataset.filterApplied).toBe('hide');
    expect(item('DEF-002').hasAttribute('data-filter-applied')).toBe(false);
  });

  it('用户开关关闭时不装配、不隐藏', async () => {
    settings.userExperience.enableContentFilter = false;
    settings.contentFilter.keywordRules = [rule()];
    history.replaceState(null, '', '/');
    document.body.innerHTML = list(['ABC-001', 'Synthetic uncensored movie']);
    start(); await tick();
    expect(applied()).toHaveLength(0);
  });

  it('类别规则在 JavBus 列表卡无数据源时不命中（如实不造假）', async () => {
    settings.contentFilter.keywordRules = [rule({ fields: ['genre'] })];
    history.replaceState(null, '', '/');
    document.body.innerHTML = list(['ABC-001', 'Synthetic uncensored movie']);
    start(); await tick();
    expect(applied()).toHaveLength(0);
  });

  it('详情页不应用过滤；切回列表后动态卡片仍被隐藏', async () => {
    settings.contentFilter.keywordRules = [rule()];
    history.replaceState(null, '', '/ABC-001');
    document.body.innerHTML = detail();
    start(); await tick();
    expect(applied()).toHaveLength(0);
    history.replaceState(null, '', '/');
    document.body.innerHTML = list(['ABC-001', 'Synthetic uncensored movie'], ['DEF-002', 'Ordinary uncensored movie']);
    await tick(1000);
    expect(item('ABC-001').dataset.filterApplied).toBe('hide');
    expect(item('DEF-002').hasAttribute('data-filter-applied')).toBe(false);
  });

  it('适配器声明面：javbus 有 profile 并经注册表注入 context，javdb/missav 无', () => {
    expect(javbusAdapter.contentFilterProfile?.titleSelectors).toContain('img[title]');
    expect(javbusAdapter.contentFilterProfile?.codeSelectors).toContain('.photo-info date');
    expect(javbusAdapter.contentFilterProfile?.detailPageSelectors).toContain('.movie .info');
    expect(javdbAdapter.contentFilterProfile).toBeUndefined();
    expect(missavAdapter.contentFilterProfile).toBeUndefined();
    history.replaceState(null, '', '/ABC-001');
    document.body.innerHTML = detail();
    const page = createSiteRegistry([{ adapter: javbusAdapter, origins: ['https://www.javbus.com'] }])
      .parse({ url: 'https://www.javbus.com/ABC-001', document, pageInstanceId: 'filter-profile' });
    if (page.snapshot.kind === 'unsupported') throw new Error(page.snapshot.reason);
    expect(page.snapshot.context.contentFilterProfile?.titleSelectors).toContain('img[title]');
  });
});
