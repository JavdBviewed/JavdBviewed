/**
 * @file SettingsSectionNav.test.tsx
 * @description Shared React settings section navigation render contract
 * @module apps/dashboard/pages/settings/shared
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SettingsSectionNav,
  computeActiveSectionId,
  getVisibleSectionNavItems,
  resolveInitialActiveSectionId,
  type SettingsSectionNavItem,
} from './SettingsSectionNav';

const here = dirname(fileURLToPath(import.meta.url));
const sectionNavCss = readFileSync(join(here, 'settingsSectionNav.css'), 'utf8').replace(/\r\n/g, '\n');

const items: SettingsSectionNavItem[] = [
  { id: 'section-general', label: '常规设置', shortLabel: '常规' },
  { id: 'section-hidden', label: '隐藏项', hidden: true },
  { id: 'section-advanced', label: '高级设置', shortLabel: '高级', badge: 'Beta' },
];

describe('SettingsSectionNav', () => {
  it('filters hidden items through the shared model helper', () => {
    expect(getVisibleSectionNavItems(items).map((item) => item.id)).toEqual([
      'section-general',
      'section-advanced',
    ]);
  });

  it('uses the first visible section as the initial active item', () => {
    expect(resolveInitialActiveSectionId(items)).toBe('section-general');
    expect(resolveInitialActiveSectionId([{ id: 'x', label: 'X', hidden: true }])).toBeNull();
  });

  it('renders desktop navigation and mobile chips from the same item list', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsSectionNav, {
        items,
        activeId: 'section-advanced',
      }),
    );

    expect(html).toContain('aria-label="设置页分组导航"');
    expect(html).toContain('settings-section-nav__desktop');
    expect(html).toContain('settings-section-nav__mobile');
    expect(html).toContain('常规设置');
    expect(html).toContain('高级设置');
    expect(html).toContain('Beta');
    expect(html).not.toContain('隐藏项');
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('data-section-nav-target="section-advanced"');
    expect(html).toContain('type="button"');
  });

  it('uses short labels for mobile chips when available', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionNav, { items }));

    expect(html).toContain('settings-section-nav__chip-label');
    expect(html).toContain('>常规</span>');
  });

  it('pins the floating desktop panel to the viewport via the body-portal class (not layout-scoped fixed)', () => {
    const layoutRule = ['.settings-section-nav-layout {', '  width: 100%;', '}'].join('\n');
    const contentRule = [
      '.settings-section-nav-content {',
      '  min-width: 0;',
      '  width: 100%;',
      '}',
    ].join('\n');
    const floatingRule = [
      '.settings-section-nav--floating {',
      '  position: fixed;',
      '  top: 50%;',
      '  right: max(var(--settings-section-nav-floating-edge, 50px), env(safe-area-inset-right, 0px));',
      '  left: auto;',
      '  z-index: var(--settings-section-nav-z-index, 30);',
      '  width: var(--settings-section-nav-width, 180px);',
      '  transform: translateY(-50%);',
      '}',
    ].join('\n');

    expect(sectionNavCss).toContain(layoutRule);
    expect(sectionNavCss).toContain(contentRule);
    expect(sectionNavCss).toContain(floatingRule);
    expect(sectionNavCss).toContain('max-height: calc(100vh - 100px);');
    expect(sectionNavCss).not.toContain('grid-template-columns: minmax(0, 1fr) minmax(148px, 180px);');

    // 负锁（bug 语义固化）：#tab-settings 的 contain:layout 会劫持 fixed 包含块，
    // 桌面 fixed 规则不得再限定在 .settings-section-nav-layout 后代作用域下，
    // 否则面板随文档滚动（2026-11 报障读法2 的根因形态）。
    expect(sectionNavCss).not.toMatch(
      /\.settings-section-nav-layout \.settings-section-nav \{[^}]*position:\s*fixed/,
    );
    // 负锁：--settings-section-nav-floating-top 死代码链（JS 写入、无 CSS 消费方）不得复活。
    expect(sectionNavCss).not.toContain('--settings-section-nav-floating-top');
    expect(readFileSync(join(here, 'SettingsSectionNav.tsx'), 'utf8')).not.toContain(
      '--settings-section-nav-floating-top',
    );
  });

  it('keeps the ≤1100px in-flow sticky chips fallback layout-scoped', () => {
    // ≤1100px 走行内 sticky（面板在 aside 内，非 portal），该作用域规则必须保留。
    const stickyBlock = sectionNavCss.slice(
      sectionNavCss.indexOf('@media (max-width: 1100px)'),
    );
    expect(stickyBlock).toContain('.settings-section-nav-layout .settings-section-nav {');
    expect(stickyBlock).toContain('position: sticky;');
  });

  it('renders the inline panel (no floating class) in server/static contexts without matchMedia', () => {
    const html = renderToStaticMarkup(createElement(SettingsSectionNav, { items }));
    expect(html).toContain('class="settings-section-nav"');
    expect(html).not.toContain('settings-section-nav--floating');
  });

  it('reserves a right gutter for the floating panel on mid-size desktop viewports', () => {
    // 1101~1659px 视口内，fixed 浮动面板与 1200px 居中内容列必然重叠，
    // 必须给内容列让出「面板宽 + 贴边距离」的右缘空间，避免盖住内容右侧按钮。
    const gutterRule = [
      '@media (min-width: 1101px) and (max-width: 1659px) {',
      '  .settings-section-nav-layout .settings-section-nav-content {',
      '    width: auto;',
      '    margin-right: calc(var(--settings-section-nav-width, 180px) + var(--settings-section-nav-floating-edge, 50px) + 24px);',
      '  }',
      '}',
    ].join('\n');

    expect(sectionNavCss).toContain(gutterRule);
  });

  it('allows callers to control active state as null', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsSectionNav, {
        items,
        activeId: null,
      }),
    );

    expect(html).not.toContain('aria-current="true"');
  });
});

const spyItems: SettingsSectionNavItem[] = [
  { id: 'scan', label: '扫描' },
  { id: 'entry', label: '入口' },
  { id: 'filter', label: '过滤' },
  { id: 'cleanup', label: '清理' },
];

/** 以文档顶偏移构造假段：rect.top = docTop - scrollY */
function fakeSectionResolver(docTops: Record<string, number>, scrollY: number) {
  return (id: string) => {
    const docTop = docTops[id];
    if (docTop === undefined) return null;
    const height = id === 'filter' ? 1500 : 120;
    return {
      getBoundingClientRect: () => ({ top: docTop - scrollY, height }),
    } as unknown as HTMLElement;
  };
}

function stubViewport(scrollY: number, innerHeight = 800, scrollHeight = 2927) {
  vi.stubGlobal('window', { innerHeight, scrollY });
  vi.stubGlobal('document', { documentElement: { scrollHeight } });
}

describe('computeActiveSectionId（滚动跟随几何重算，reading-1 修复）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null when no anchor element resolves（异步内容未挂载时不改写初值）', () => {
    stubViewport(0);
    expect(computeActiveSectionId(spyItems, () => null)).toBeNull();
  });

  it('keeps the first item active while nothing crosses the reading line', () => {
    stubViewport(0);
    // 文档顶偏移均低于阅读线 0.2×800=160（rect.top>160）
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 860, cleanup: 2200 }, 0);
    expect(computeActiveSectionId(spyItems, resolve)).toBe('scan');
  });

  it('activates the latest section whose top crossed the reading line', () => {
    stubViewport(600);
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 860, cleanup: 2200 }, 600);
    // tops: scan -300, entry 120（越过）, filter 260（未越过）, cleanup 1600
    expect(computeActiveSectionId(spyItems, resolve)).toBe('entry');
  });

  it('advances to a tall section the moment it crosses（旧 IO 在此粘滞在「入口」）', () => {
    stubViewport(750);
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 860, cleanup: 2200 }, 750);
    // tops: scan -450, entry -30, filter 110（刚越过 160）→ 过滤
    expect(computeActiveSectionId(spyItems, resolve)).toBe('filter');
  });

  it('never regresses to a DOM-earlier section sharing the batch（旧 topmost 胜者规则闪回）', () => {
    stubViewport(600);
    // scan 与 entry 同帧都在阅读线上方：取 DOM 序更晚（更近用户滚动方向）的 entry
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 2100, cleanup: 2200 }, 600);
    expect(computeActiveSectionId(spyItems, resolve)).toBe('entry');
  });

  it('lights the last section at page bottom（旧实现「清理」永远不亮）', () => {
    stubViewport(2127); // maxScroll = 2927 - 800 = 2127 → 触底
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 860, cleanup: 2600 }, 2127);
    // cleanup docTop 2600 → 视口顶 473 > 阅读线，常规规则够不到；触底补偿必须点亮
    expect(computeActiveSectionId(spyItems, resolve)).toBe('cleanup');
  });

  it('skips zero-height sections（门控/页签隐藏段不参与）', () => {
    stubViewport(600);
    const resolve = ((id: string) => {
      if (id === 'entry') return { getBoundingClientRect: () => ({ top: -100, height: 0 }) } as unknown as HTMLElement;
      const docTops: Record<string, number> = { scan: 300, filter: 700, cleanup: 2200 };
      return { getBoundingClientRect: () => ({ top: docTops[id] - 600, height: 120 }) } as unknown as HTMLElement;
    }) as (id: string) => HTMLElement | null;
    // entry 隐藏（height 0）：即便其 top -100 已过线也不参与；filter 100≤160 过线 → filter
    expect(computeActiveSectionId(spyItems, resolve)).toBe('filter');
  });

  it('ignores hidden nav items entirely', () => {
    stubViewport(600);
    const hidden = spyItems.map((item) => (item.id === 'entry' ? { ...item, hidden: true } : item));
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 730, cleanup: 2200 }, 600);
    // entry 被隐藏：即便其 top -120 已过线也不参与；filter 130 过线 → filter
    expect(computeActiveSectionId(hidden, resolve)).toBe('filter');
  });

  it('does not bottom-snap on non-scrollable pages', () => {
    stubViewport(0, 800, 600); // scrollHeight < innerHeight
    const resolve = fakeSectionResolver({ scan: 300, entry: 720, filter: 860, cleanup: 2200 }, 0);
    expect(computeActiveSectionId(spyItems, resolve)).toBe('scan');
  });

  it('returns null server-side', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    expect(computeActiveSectionId(spyItems, () => null)).toBeNull();
  });
});
