/**
 * @file javbusContentFilterAdaptation.test.ts
 * @description JavBus 内容过滤补齐：
 *   - 真站卡片第二枚 <date>（发行日期）驱动日期范围规则；
 *   - 「显示过滤统计」按用户设置输出新站口径（关键词 ∪ 状态/演员/类别卡片过滤，并集去重）；
 *   - 关键词隐藏/恢复后经 afterApplyHook 请求原生重排；
 *   - 关键词规则与状态过滤同卡命中时互不拆台（无论谁先隐藏、谁先退出，另一方仍生效）。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../apps/extension/src/platform/browser/toast', () => ({ showToast: vi.fn() }));
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { contentFilterManager } from '../../apps/extension/src/features/contentFilter';
import { refreshJavbusListLayout } from '../../apps/extension/src/features/siteSupport/adapters/javbusLayout';
import { showToast } from '../../apps/extension/src/platform/browser/toast';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import type { KeywordFilterRule } from '../../apps/extension/src/types';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

/** 贴近真站结构：封面 img[title] 是标题；.photo-info 里两枚 <date>（番号 / 发行日期）；.item-tag 有原生按钮。 */
const card = (code: string, title: string, releaseDate = '2026-01-01') =>
  `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}">`
  + `<div class="photo-frame"><img src="https://example.invalid/${code}.jpg" title="${title}"></div>`
  + `<div class="photo-info"><span>${title}<br><div class="item-tag"><button type="button" disabled title="包含高清HD的磁力連結">高清</button></div>`
  + `<date>${code}</date> / <date>${releaseDate}</date></span></div></a></div>`;

const rule = (over: Partial<KeywordFilterRule> = {}): KeywordFilterRule => ({
  id: 'r1', name: 'kw', keyword: 'Synthetic', isRegex: false, caseSensitive: false,
  action: 'hide', enabled: true, fields: ['title'], ...over,
});

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let statuses: Map<string, string>;
let reflowRequests: Array<Record<string, unknown>>;
let listener: ((message: { type?: string; settings?: typeof DEFAULT_SETTINGS; keywordRules?: KeywordFilterRule[] }) => void) | undefined;
let masonry: { options: { itemSelector: string }; reload: ReturnType<typeof vi.fn>; reloadItems: ReturnType<typeof vi.fn>; layout: ReturnType<typeof vi.fn> };

const item = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`);
const hidden = (code: string) => item(code)?.style.display === 'none';
const filterSummary = () => document.querySelector<HTMLElement>('[data-site-movie-filter]')?.shadowRoot?.querySelector<HTMLElement>('[role="status"]')?.textContent ?? '';
const view = (code: string) => ({ ref: { siteId: 'javbus', kind: 'movie', externalId: code }, status: statuses.get(code) ?? 'untracked', isFavorite: false, bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' } });
const settle = async () => { for (let i = 0; i < 8; i += 1) await vi.advanceTimersByTimeAsync(120); };

function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-filter-adaptation' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(showToast).mockClear();
  statuses = new Map();
  reflowRequests = [];
  listener = undefined;
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  settings.userExperience.enableContentFilter = true;
  settings.listEnhancement.enabled = true;
  settings.listEnhancement.showStatusBadge = true;
  settings.listEnhancement.enableStatusQuickAction = true;
  settings.contentFilter.keywordRules = [];
  history.replaceState(null, '', '/');
  masonry = { options: { itemSelector: '.item' }, reload: vi.fn(), reloadItems: vi.fn(), layout: vi.fn() };
  (window as unknown as { jQuery?: unknown }).jQuery = () => ({ data: () => masonry });
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => { listener = fn as typeof listener; });
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type?: string; refs?: Array<{ externalId: string }>; ref?: { externalId: string } };
    if (m.type === 'SITE_LIST:REFLOW') {
      reflowRequests.push(message as Record<string, unknown>);
      const ok = refreshJavbusListLayout(location.href);
      callback?.({ success: ok });
      return;
    }
    if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: (m.refs ?? []).map(r => view(r.externalId)) });
    else if (m.type === 'SITE_MOVIE:GET' && m.ref) callback?.({ success: true, movie: view(m.ref.externalId) });
    else callback?.({ success: true });
  });
});

afterEach(() => {
  dispose?.(); dispose = undefined;
  contentFilterManager.destroy();
  delete (window as unknown as { jQuery?: unknown }).jQuery;
  vi.useRealTimers();
  history.replaceState(null, '', '/');
  document.body.replaceChildren();
  document.getElementById('javdb-javbus-card-layout-styles')?.remove();
});

describe('JavBus 发行日期规则（第二枚 <date>）', () => {
  it('日期范围规则按发行日期命中并隐藏，范围外与缺少发行日期的卡如实保留', async () => {
    settings.contentFilter.keywordRules = [rule({
      id: 'date-rule', keyword: '', fields: ['title'],
      releaseDateRange: { enabled: true, comparison: 'before', endDate: '2020-01-01' },
    })];
    document.body.innerHTML = `<div id="waterfall">${card('OLD-001', 'Old Synthetic title', '2019-05-05')}${card('NEW-002', 'New Synthetic title', '2026-01-01')}${card('NOD-003', 'No date Synthetic title', '')}</div>`;
    start(); await settle();
    expect(hidden('OLD-001')).toBe(true);
    expect(item('OLD-001')?.getAttribute('data-filter-applied')).toBe('hide');
    expect(hidden('NEW-002')).toBe(false);
    expect(hidden('NOD-003')).toBe(false);
  });

  it('release-date 字段关键词可匹配：番号所在的 first <date> 不会被误当成日期', async () => {
    settings.contentFilter.keywordRules = [rule({ id: 'date-field', keyword: '2026-01-01', fields: ['release-date'] })];
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'First Synthetic title', '2026-01-01')}${card('2026', 'Second Synthetic title', '2019-05-05')}</div>`;
    start(); await settle();
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('2026')).toBe(false);
  });
});

describe('JavBus 过滤统计（显示过滤计数）', () => {
  it('缺省显示：关键词隐藏 + 新站状态过滤并集去重后输出两行 toast', async () => {
    settings.display.hideViewed = true;
    settings.contentFilter.keywordRules = [rule()];
    statuses.set('ABC-001', 'viewed');
    statuses.set('DEF-002', 'viewed');
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'Synthetic keyword and viewed')}${card('DEF-002', 'Ordinary viewed only')}${card('GHI-003', 'Synthetic keyword only')}</div>`;
    start(); await settle();
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('DEF-002')).toBe(true);
    expect(hidden('GHI-003')).toBe(true);
    const calls = vi.mocked(showToast).mock.calls.filter(([text]) => String(text).startsWith('过滤: '));
    expect(calls).toHaveLength(1);
    // 并集=3（ABC 同时命中两边只算一次）；明细分列两边各计一次：状态/演员/类别 2，关键字 2。
    expect(calls[0][0]).toBe('过滤: 隐藏3 高亮0 模糊0 标记0\n隐藏明细: 状态/演员/类别2 · 关键字2');
    expect(calls[0][1]).toBe('info');
  });

  it('用户关闭「显示过滤统计」时不出计数 toast，过滤本身仍生效', async () => {
    (settings.contentFilter as { showFilteredCount?: boolean }).showFilteredCount = false;
    settings.contentFilter.keywordRules = [rule()];
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'Synthetic keyword only')}</div>`;
    start(); await settle();
    expect(hidden('ABC-001')).toBe(true);
    expect(vi.mocked(showToast).mock.calls.filter(([text]) => String(text).startsWith('过滤: '))).toHaveLength(0);
  });
});

describe('JavBus 关键词隐藏 → 原生重排', () => {
  it('关键词规则隐藏卡片后请求 SITE_LIST:REFLOW，让 masonry 排除被隐藏的砖块', async () => {
    settings.contentFilter.keywordRules = [rule()];
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'Synthetic keyword only')}${card('DEF-002', 'Ordinary title stays')}</div>`;
    start(); await settle();
    expect(reflowRequests.length).toBeGreaterThanOrEqual(1);
    expect(masonry.reload).toHaveBeenCalled();
    // 最近一次重排时 masonry 选择器排除了关键词隐藏的砖块，只保留可见卡。
    expect(masonry.options.itemSelector).toBe('.item:not([data-site-movie-filter-hidden]):not([data-hidden-by-filter="true"]):not(.content-filter-hidden)');
    expect(document.querySelectorAll(masonry.options.itemSelector)).toHaveLength(1);
    expect(item('DEF-002')?.matches(masonry.options.itemSelector)).toBe(true);
  });

  it('页面没有原生 masonry 时（普通文档流夹具）关键词隐藏不抛错、不误回滚', async () => {
    delete (window as unknown as { jQuery?: unknown }).jQuery;
    settings.contentFilter.keywordRules = [rule()];
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'Synthetic keyword only')}${card('DEF-002', 'Ordinary title stays')}</div>`;
    start(); await settle();
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('DEF-002')).toBe(false);
  });
});

describe('JavBus 关键词规则 × 状态过滤同卡协作', () => {
  const setupTwoMechanisms = () => {
    settings.display.hideViewed = true;
    statuses.set('ABC-001', 'viewed');
    statuses.set('DEF-002', 'viewed');
    document.body.innerHTML = `<div id="waterfall">${card('ABC-001', 'Synthetic both mechanisms')}${card('DEF-002', 'Ordinary viewed only')}${card('GHI-003', 'Synthetic keyword only')}</div>`;
  };

  it('先关键词后状态：关键词退出时状态仍隐藏该卡，状态退出后才恢复；工具栏计数含同卡', async () => {
    setupTwoMechanisms();
    settings.contentFilter.keywordRules = [rule()];
    start(); await settle();
    expect(item('ABC-001')?.hasAttribute('data-hidden-by-filter')).toBe(true);
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(filterSummary()).toContain('已隐藏 2 部影片');

    // 关键词规则清空：ABC-001 仍被状态过滤隐藏（display 归状态过滤所有），GHI-003 恢复。
    contentFilterManager.updateKeywordRules([]);
    settings.contentFilter.keywordRules = [];
    await settle();
    expect(item('ABC-001')?.hasAttribute('data-hidden-by-filter')).toBe(false);
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(item('ABC-001')?.style.getPropertyValue('display')).toBe('none');
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('GHI-003')).toBe(false);
    expect(item('GHI-003')?.hasAttribute('data-filter-applied')).toBe(false);

    // 关闭 hideViewed：两张已看卡都恢复可见，无残留标记。
    settings.display.hideViewed = false;
    listener?.({ type: 'settings-updated', settings });
    await settle();
    expect(hidden('ABC-001')).toBe(false);
    expect(hidden('DEF-002')).toBe(false);
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(false);
    expect(item('ABC-001')?.style.getPropertyValue('display')).toBe('');
  });

  it('先状态后关键词：关键词命中已隐藏卡、关键词退出后状态仍生效，最后状态退出恢复', async () => {
    setupTwoMechanisms();
    start(); await settle();
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(item('ABC-001')?.hasAttribute('data-hidden-by-filter')).toBe(false);

    contentFilterManager.updateKeywordRules([rule()]);
    await settle();
    expect(item('ABC-001')?.hasAttribute('data-hidden-by-filter')).toBe(true);
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('DEF-002')).toBe(true);
    expect(hidden('GHI-003')).toBe(true);

    contentFilterManager.updateKeywordRules([]);
    await settle();
    expect(item('ABC-001')?.hasAttribute('data-hidden-by-filter')).toBe(false);
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(true);
    expect(hidden('ABC-001')).toBe(true);
    expect(hidden('GHI-003')).toBe(false);

    settings.display.hideViewed = false;
    console.log('DEBUG listener', typeof listener, 'beforeUpdate');
    listener?.({ type: 'settings-updated', settings });
    await settle();
    console.log('DEBUG ABC', item('ABC-001')?.getAttribute('style'), item('ABC-001')?.className, [...(item('ABC-001')?.attributes ?? [])].map(a => a.name).join(','));
    console.log('DEBUG DEF', item('DEF-002')?.getAttribute('style'), item('DEF-002')?.className, [...(item('DEF-002')?.attributes ?? [])].map(a => a.name).join(','));
    console.log('DEBUG summary', filterSummary());
    expect(hidden('ABC-001')).toBe(false);
    expect(hidden('DEF-002')).toBe(false);
    expect(item('ABC-001')?.hasAttribute('data-site-movie-filter-hidden')).toBe(false);
  });
});
