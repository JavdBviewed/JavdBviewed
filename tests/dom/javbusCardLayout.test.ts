/**
 * @file javbusCardLayout.test.ts
 * @description JavBus 瀑布流（等宽不等高 masonry）卡片快捷按钮布局与重排协调：
 *   - 快捷按钮宿主走文档流挂在 a.movie-box 之后，不覆盖封面/信息，不写死高度/坐标；
 *   - 卡片挂载 / 动态追加 / 卡片尺寸变化时防抖请求 SITE_LIST:REFLOW（原生 masonry 重新量高），不重复注入；
 *   - 释放时撤样式、断观察、清计时器。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { refreshJavbusListLayout } from '../../apps/extension/src/features/siteSupport/adapters/javbusLayout';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const card = (code: string, title = `${code} Synthetic long title for masonry height`) =>
  `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}">`
  + `<div class="photo-frame"><img src="https://example.invalid/${code}.jpg" title="${title}"></div>`
  + `<div class="photo-info"><span>${title}<br><div class="item-tag"><button type="button" title="包含高清HD的磁力連結">高清</button></div>`
  + `<date>${code}</date> / <date>2026-01-01</date></span></div></a></div>`;

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let reflowRequests: Array<Record<string, unknown>>;
let masonry: { options: { itemSelector: string }; reload: ReturnType<typeof vi.fn>; reloadItems: ReturnType<typeof vi.fn>; layout: ReturnType<typeof vi.fn> };

const hosts = () => [...document.querySelectorAll<HTMLElement>('[data-site-movie-card]')];
const brick = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`);
const view = (code: string) => ({ ref: { siteId: 'javbus', kind: 'movie', externalId: code }, status: 'untracked', isFavorite: false, bindingRevision: 0, updatedAt: 1, authority: { kind: 'local' } });
const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };

function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-card-layout' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers();
  reflowRequests = [];
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  settings.userExperience.enableContentFilter = false;
  settings.listEnhancement.enabled = true;
  settings.listEnhancement.showStatusBadge = true;
  settings.listEnhancement.enableStatusQuickAction = true;
  history.replaceState(null, '', '/');
  document.body.innerHTML = `<div id="waterfall">${card('ABC-001')}${card('DEF-002', 'short')}</div><a id="next" href="/page/2">Next</a>`;
  masonry = { options: { itemSelector: '.item' }, reload: vi.fn(), reloadItems: vi.fn(), layout: vi.fn() };
  (window as unknown as { jQuery?: unknown }).jQuery = () => ({ data: () => masonry });
  vi.mocked(getSettings).mockResolvedValue(settings);
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(() => undefined);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type?: string; refs?: Array<{ externalId: string }> };
    if (m.type === 'SITE_LIST:REFLOW') {
      reflowRequests.push(message as Record<string, unknown>);
      // 模拟后台校验后调用站点 MAIN 世界的原生重排入口（真实链路由 siteListLayoutHandler 执行）。
      const ok = refreshJavbusListLayout(location.href);
      callback?.({ success: ok });
      return;
    }
    if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: (m.refs ?? []).map(r => view(r.externalId)) });
    else callback?.({ success: true });
  });
});

afterEach(() => {
  dispose?.(); dispose = undefined;
  delete (window as unknown as { jQuery?: unknown }).jQuery;
  delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver;
  vi.useRealTimers();
  history.replaceState(null, '', '/');
  document.body.replaceChildren();
  document.getElementById('javdb-javbus-card-layout-styles')?.remove();
});

describe('JavBus 快捷按钮：masonry 卡片自适应布局', () => {
  it('按钮宿主以文档流块挂在每张卡的 a.movie-box 之后，不绝对定位、不写死高度、不进入链接', async () => {
    start(); await tick(0);
    expect(hosts()).toHaveLength(2);
    for (const host of hosts()) {
      const item = host.closest<HTMLElement>('.item');
      if (!item) throw new Error('Missing brick');
      expect(host.parentElement).toBe(item);
      expect(host.getAttribute('data-site-movie-card-layout')).toBe('flow');
      expect(host.previousElementSibling?.matches('a.movie-box')).toBe(true);
      expect(host.closest('a')).toBeNull();
      expect(host.shadowRoot?.querySelector('style')).toBeTruthy();
      // shadow 内按钮齐全：4 档状态 + 收藏。
      const buttons = [...(host.shadowRoot?.querySelectorAll<HTMLButtonElement>('.actions button') ?? [])];
      expect(buttons.map(b => b.dataset.status ?? 'favorite')).toEqual(['untracked', 'browsed', 'want', 'viewed', 'favorite']);
    }
    // 组件样式源声明 flow 宿主：静态定位 + 允许按钮组换行，不出现固定高度/底部偏移。
    // （vitest 不处理 ?inline 文本，这里直接核对真实 CSS 源文件。）
    const componentCss = readFileSync(join(process.cwd(), 'apps/extension/src/features/workMetadata/content/movieStatusCards.css'), 'utf8');
    expect(componentCss).toContain(':host([data-site-movie-card-layout="flow"])');
    expect(componentCss).toMatch(/:host\(\[data-site-movie-card-layout="flow"\]\) \{\s*position: static;/);
    expect(componentCss).toContain('flex-wrap: wrap');
    const flowBlock = componentCss.slice(componentCss.indexOf(':host([data-site-movie-card-layout="flow"])'));
    expect(flowBlock).not.toMatch(/(^|[^-\w])height:\s*\d+px/);
    expect(flowBlock).not.toMatch(/(^|[^-\w])bottom:\s*\d+px/);
    // 站点级适配样式：一份、走正常文档流、宽度随卡片自适应、只作用于扩展自己的宿主。
    const styles = document.querySelectorAll('#javdb-javbus-card-layout-styles');
    expect(styles).toHaveLength(1);
    const css = styles[0].textContent ?? '';
    expect(css).toContain('[data-site-movie-card][data-site-movie-card-layout="flow"]');
    expect(css).toMatch(/position:\s*static\s*!important/);
    expect(css).toMatch(/max-width:\s*100%\s*!important/);
    expect(css).not.toMatch(/height:\s*\d+px/);
    expect(css).not.toMatch(/bottom:\s*\d+px/);
    // 外层文档样式压过 shadow :host 的旧绝对定位。
    const host = hosts()[0];
    const computed = getComputedStyle(host);
    expect(computed.position).toBe('static');
    expect(computed.top).not.toBe('8px');
  });

  it('首屏多张卡挂载只合并成一次原生重排，重排后不再循环发请求', async () => {
    start(); await tick(0);
    expect(reflowRequests).toHaveLength(0); // 防抖窗口内不抢跑
    await tick(120);
    expect(reflowRequests).toHaveLength(1);
    expect(reflowRequests[0]).toEqual({ type: 'SITE_LIST:REFLOW' });
    expect(masonry.reload).toHaveBeenCalledTimes(1);
    await tick(1000);
    expect(reflowRequests).toHaveLength(1);
  });

  it('滚动翻页追加的新卡片各注入一次按钮，并再次请求原生重排（不重复、不丢）', async () => {
    start(); await tick(120);
    expect(reflowRequests).toHaveLength(1);
    const waterfall = document.getElementById('waterfall');
    if (!waterfall) throw new Error('Missing waterfall');
    waterfall.insertAdjacentHTML('beforeend', card('NEW-003') + card('NEW-004', 'short'));
    await tick(0);
    expect(hosts()).toHaveLength(4);
    expect(brick('NEW-003')?.querySelectorAll(':scope > [data-site-movie-card]')).toHaveLength(1);
    expect(brick('NEW-004')?.querySelectorAll(':scope > [data-site-movie-card]')).toHaveLength(1);
    for (const host of hosts()) expect(host.getAttribute('data-site-movie-card-layout')).toBe('flow');
    await tick(120);
    expect(reflowRequests).toHaveLength(2);
    expect(masonry.reload).toHaveBeenCalledTimes(2);
    // 站点观察器因卡片属性变化再次回调（换标题）：已挂宿主不重建、不叠加。
    brick('NEW-003')?.querySelector('img')?.setAttribute('title', 'NEW-003 Updated title for re-observe');
    await tick(120);
    expect(hosts()).toHaveLength(4);
    expect(brick('NEW-003')?.querySelectorAll(':scope > [data-site-movie-card]')).toHaveLength(1);
  });

  it('卡片内容异步变化（按钮区高度改变）时由 ResizeObserver 触发再次重排', async () => {
    class FakeResizeObserver {
      static instances: FakeResizeObserver[] = [];
      readonly observed = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) { FakeResizeObserver.instances.push(this); }
      observe(target: Element): void { this.observed.add(target); }
      unobserve(target: Element): void { this.observed.delete(target); }
      disconnect(): void { this.observed.clear(); }
    }
    (window as unknown as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
    start(); await tick(120);
    expect(reflowRequests).toHaveLength(1);
    const observer = FakeResizeObserver.instances[0];
    if (!observer) throw new Error('ResizeObserver was not created');
    const firstBrick = brick('ABC-001');
    if (!firstBrick) throw new Error('Missing brick');
    expect(observer.observed.has(firstBrick)).toBe(true);
    // 模拟“正在读取…”变成“已看 · 收藏”反馈条后宿主变高 → 砖块尺寸变化。
    observer.callback([{ target: firstBrick } as unknown as ResizeObserverEntry], observer as unknown as ResizeObserver);
    await tick(120);
    expect(reflowRequests).toHaveLength(2);
    expect(masonry.reload).toHaveBeenCalledTimes(2);
  });

  it('释放运行时撤掉样式与观察器，之后的卡片变化不再注入按钮也不再请求重排', async () => {
    start(); await tick(120);
    expect(reflowRequests).toHaveLength(1);
    dispose?.(); dispose = undefined;
    expect(document.getElementById('javdb-javbus-card-layout-styles')).toBeNull();
    expect(hosts()).toHaveLength(0);
    document.getElementById('waterfall')?.insertAdjacentHTML('beforeend', card('LATE-005'));
    await tick(500);
    expect(hosts()).toHaveLength(0);
    expect(reflowRequests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
