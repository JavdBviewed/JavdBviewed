/**
 * @file settingsSectionNav.scrollspy.dom.test.tsx
 * @description 本页导航滚动跟随（几何重算）与桌面浮动 portal 的 DOM 级行为锁
 * @module tests/dom
 *
 * 对应 2026-11-20 报障两读法：
 * - reading-1：滚动经过各段时 is-active / aria-current 实时随动，
 *   旧 IntersectionObserver 的粘滞（永远停在「入口」）与闪回不得复现（负锁）。
 * - reading-2：>1100px（matchMedia 命中）时面板 portal 到 document.body，
 *   挂 settings-section-nav--floating，页面级作用域 CSS 变量随行快照。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SettingsSectionNav,
  type SettingsSectionNavItem,
} from '../../apps/extension/src/apps/dashboard/pages/settings/shared/SettingsSectionNav';


const spyItems: SettingsSectionNavItem[] = [
  { id: 'scan', label: '扫描' },
  { id: 'entry', label: '入口' },
  { id: 'filter', label: '过滤' },
  { id: 'cleanup', label: '清理' },
];

const DOC_TOPS: Record<string, number> = { scan: 300, entry: 720, filter: 860, cleanup: 2200 };
const VIEWPORT_HEIGHT = 800;
const SCROLL_HEIGHT = 2927;

const geometry = { scrollY: 0 };

function setScrollY(scrollY: number): void {
  geometry.scrollY = scrollY;
  Object.defineProperty(window, 'scrollY', { configurable: true, value: scrollY });
}

function stubViewport(): void {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEWPORT_HEIGHT });
  Object.defineProperty(document.documentElement, 'scrollHeight', {
    configurable: true,
    value: SCROLL_HEIGHT,
  });
  setScrollY(0);
}

/** 按文档顶偏移构造段元素；rect.top = docTop - scrollY（filter 为 1500px 高段） */
function makeSectionResolver(): (id: string) => HTMLElement | null {
  const elements: Record<string, HTMLElement> = {};
  for (const item of spyItems) {
    const el = document.createElement('section');
    el.getBoundingClientRect = () => ({
      top: DOC_TOPS[item.id] - geometry.scrollY,
      height: item.id === 'filter' ? 1500 : 120,
    }) as DOMRect;
    elements[item.id] = el;
  }
  return (id: string) => elements[id] ?? null;
}

let host: HTMLDivElement;
let root: Root;

function mountNav(): void {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      createElement(SettingsSectionNav, {
        items: spyItems,
        getSectionElement: makeSectionResolver(),
      }),
    );
  });
}

async function scrollTo(scrollY: number): Promise<void> {
  setScrollY(scrollY);
  await act(async () => {
    window.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => setTimeout(resolve, 40)); // 等 rAF 节流刷帧
  });
}

function activeTarget(): string | null {
  const active = host.querySelector('.settings-section-nav__item.is-active')
    ?? document.body.querySelector(':scope > .settings-section-nav--floating .settings-section-nav__item.is-active');
  if (!active) return null;
  const aria = active.getAttribute('aria-current');
  expect(aria).toBe('true'); // aria-current 必须与 is-active 随动
  for (const btn of host.querySelectorAll('.settings-section-nav__item')) {
    if (btn !== active) expect(btn.getAttribute('aria-current')).toBeNull();
  }
  return active.getAttribute('data-section-nav-target');
}

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('SettingsSectionNav scroll-spy（reading-1 几何重算随动）', () => {
  it('advances is-active through sections while scrolling, including past a tall section and to page bottom', async () => {
    stubViewport();
    mountNav();
    expect(activeTarget()).toBe('scan');

    await scrollTo(600); // entry 顶 120 ≤ 阅读线 160，filter 顶 260 未过
    expect(activeTarget()).toBe('entry');

    // 负锁（旧 IO 病 1+2）：filter 刚越线时不得闪回 scan/entry、不得因同批离开粘滞
    await scrollTo(750);
    expect(activeTarget()).toBe('filter');

    // 负锁（旧 IO 病 3）：触底时短末段够不到阅读线也必须点亮
    await scrollTo(2127); // maxScroll = 2927 - 800
    expect(activeTarget()).toBe('cleanup');

    // 回滚单调跟随
    await scrollTo(600);
    expect(activeTarget()).toBe('entry');

    await scrollTo(0);
    expect(activeTarget()).toBe('scan');
  });

  it('suppresses scroll-driven updates during the 1200ms click-navigation lock', async () => {
    stubViewport();
    const scrollCalls: string[] = [];
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function stub(this: Element) {
      const id = (this as HTMLElement).id;
      scrollCalls.push(id || 'anon');
    };
    try {
      mountNav();
      expect(activeTarget()).toBe('scan');

      const filterBtn = host.querySelector<HTMLButtonElement>(
        '.settings-section-nav__item[data-section-nav-target="filter"]',
      );
      expect(filterBtn).not.toBeNull();
      act(() => {
        filterBtn!.click();
      });
      expect(activeTarget()).toBe('filter');

      // 锁定期内滚动：按几何应回到 scan（scrollY=300：scan 顶 0≤160，entry 顶 420 未过）
      await scrollTo(300);
      expect(activeTarget()).toBe('filter'); // 锁生效，不被滚动改写

      // 锁释放后恢复跟随（负锁：粘滞不得变成永久）
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1300));
      });
      await scrollTo(300);
      expect(activeTarget()).toBe('scan');
      expect(scrollCalls).toContain('anon'); // scrollIntoView 被调用（合成段无 id）
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});

describe('SettingsSectionNav floating portal（reading-2 视口固定）', () => {
  it('portals the panel to document.body with the floating class and scoped var snapshot when the desktop query matches', () => {
    stubViewport();
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        media: '(min-width: 1101px)',
        addEventListener,
        removeEventListener,
      })),
    });
    const originalGetComputedStyle = window.getComputedStyle;
    Object.defineProperty(window, 'getComputedStyle', {
      configurable: true,
      value: () => ({
        getPropertyValue: (name: string) =>
          name === '--settings-section-nav-accent' ? 'rgb(18, 171, 52)' : '',
      }),
    });
    try {
      mountNav();
      // 首帧行内 + paint 前 portal：断言最终落位 body
      expect(host.querySelector('.settings-section-nav')).toBeNull();
      const panel = document.body.querySelector(':scope > .settings-section-nav');
      expect(panel).not.toBeNull();
      expect(panel!.classList.contains('settings-section-nav--floating')).toBe(true);
      expect((panel as HTMLElement).style.getPropertyValue('--settings-section-nav-accent')).toBe(
        'rgb(18, 171, 52)',
      );
      expect(addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

      // 滚动跟随在 portal 形态下同样工作
      expect(
        panel!.querySelector('.settings-section-nav__item.is-active')?.getAttribute(
          'data-section-nav-target',
        ),
      ).toBe('scan');
    } finally {
      Object.defineProperty(window, 'getComputedStyle', {
        configurable: true,
        value: originalGetComputedStyle,
      });
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  it('keeps the panel inline (no floating class) when the desktop query does not match', () => {
    stubViewport();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        media: '(min-width: 1101px)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    try {
      mountNav();
      const panel = host.querySelector('.settings-section-nav');
      expect(panel).not.toBeNull();
      expect(panel!.classList.contains('settings-section-nav--floating')).toBe(false);
      expect(document.body.querySelector(':scope > .settings-section-nav')).toBeNull();
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});
