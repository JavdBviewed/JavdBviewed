/**
 * @file SettingsSectionNav.tsx
 * @description Shared in-page section navigation for React settings subpages
 * @module apps/dashboard/pages/settings/shared
 *
 * 滚动跟随（reading-1 修复，2026-11-20）：原 IntersectionObserver「本批变化条目取最靠上」
 * 胜者规则有三处硬伤——边界同批被 DOM 序更靠前的段反抢（闪回）、纯离开批（无相交条目）
 * 不更新（粘滞，实测滚到底 is-active 永远停在「入口」）、末段永不相够带区（最后一段
 * 永远不亮）。现改为几何重算：以「最后一条越过阅读线（0.2×视口高）的可见段」为活跃段，
 * 页面触底时强制点亮末段；由 rAF 节流的 scroll/resize 监听驱动，受控模式（activeId
 * 传入）与点击导航锁（1200ms）语义不变。
 *
 * 浮动面板挂载（reading-2 修复，2026-11-20）：#tab-settings 的 `contain: layout`
 * （tabs.css cycle-9 A1，性能决策不可动）会劫持 position:fixed 后代的包含块，面板被
 * 钉回文档流随页面 1:1 滚动。沿用仓内 body 挂载浮层先例（listPickerRuntime）：
 * 桌面断点（min-width: 1101px，与 CSS 断点镜像）下将面板 portal 到 document.body，
 * 根类名追加 settings-section-nav--floating，CSS 的 fixed 规则随之从
 * `.settings-section-nav-layout` 后代限定改为该类名（见 settingsSectionNav.css）。
 * portal 前在原地快照页面级作用域 CSS 变量（drive115.css 经祖先作用域覆盖
 * --settings-section-nav-accent，portal 后会失配）搬到 portal 节点内联样式上，
 * 首帧由 useLayoutEffect 在 paint 前完成，无闪跳。≤1100px 与无 matchMedia/SSR 环境
 * 一律维持行内渲染（sticky chips），行为不变。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import './settingsSectionNav.css';

export type SettingsSectionNavItem = {
  id: string;
  label: string;
  shortLabel?: string;
  description?: string;
  hidden?: boolean;
  badge?: string;
};

type SettingsSectionNavProps = {
  items: SettingsSectionNavItem[];
  title?: string;
  activeId?: string | null;
  className?: string;
  getSectionElement?: (id: string) => HTMLElement | null;
  onNavigate?: (id: string) => void;
};

type SettingsSectionNavLayoutProps = {
  items: SettingsSectionNavItem[];
  children: ReactNode;
  title?: string;
  className?: string;
  asideClassName?: string;
  contentClassName?: string;
  navClassName?: string;
  /** 锚点元素解析器；默认 document.getElementById */
  getSectionElement?: (id: string) => HTMLElement | null;
  /** 自定义跳转行为；未提供时使用 getSectionElement + scrollIntoView */
  onNavigate?: (id: string) => void;
};

/** 桌面浮动断点：与 settingsSectionNav.css 的 1100/1101px 分界保持镜像 */
const DESKTOP_FLOATING_QUERY = '(min-width: 1101px)';

/** portal 前快照的组件级 CSS 变量；页面级作用域覆盖（如 drive115 accent）靠它随行 */
const FLOATING_SCOPED_CSS_VARS = [
  '--settings-section-nav-accent',
  '--settings-section-nav-width',
  '--settings-section-nav-floating-edge',
  '--settings-section-nav-z-index',
] as const;

export function getVisibleSectionNavItems(
  items: SettingsSectionNavItem[],
): SettingsSectionNavItem[] {
  return items.filter((item) => !item.hidden);
}

export function resolveInitialActiveSectionId(
  items: SettingsSectionNavItem[],
): string | null {
  return getVisibleSectionNavItems(items)[0]?.id ?? null;
}

/**
 * 几何重算当前应激活的分组（滚动跟随的唯一真相源，无状态、可单测）。
 * 规则（按可见项的文档顺序）：
 * 1. 页面触底（scrollY 距最大滚动 <2px）→ 末段点亮（短末段够不到阅读线是旧实现的
 *    既病之一，必须补偿）；
 * 2. 否则取「最后一条顶边 ≤ 阅读线（0.2×innerHeight）」的段——滚动自上而下时，
 *    某段顶边越过阅读线即成为活跃段，向下/向上滚动皆单调，无闪回、无粘滞；
 * 3. 尚无任何段越过阅读线（页面顶部）→ 首段；
 * 4. 高度 ≤0 的段（被门控/页签隐藏）不参与判定。
 */
export function computeActiveSectionId(
  items: SettingsSectionNavItem[],
  getSectionElement: (id: string) => HTMLElement | null,
): string | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  const entries = items
    .filter((item) => !item.hidden)
    .map((item) => ({ id: item.id, element: getSectionElement(item.id) }))
    .filter((entry): entry is { id: string; element: HTMLElement } => entry.element !== null);
  if (entries.length === 0) return null;

  const viewportHeight = window.innerHeight || 0;
  const scrollHeight = document.documentElement?.scrollHeight ?? 0;
  const maxScroll = scrollHeight - viewportHeight;
  if (maxScroll > 0 && window.scrollY >= maxScroll - 2) {
    return entries[entries.length - 1].id;
  }

  const readingLine = viewportHeight * 0.2;
  let activeId: string | null = null;
  for (const entry of entries) {
    const rect = entry.element.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.top <= readingLine) activeId = entry.id;
    else break;
  }
  return activeId ?? entries[0].id;
}

function joinClassNames(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}

function defaultGetSectionElement(id: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById(id);
}

function scrollToSection(element: HTMLElement): void {
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
}

export function SettingsSectionNavLayout({
  items,
  children,
  title,
  className,
  asideClassName,
  contentClassName,
  navClassName,
  getSectionElement,
  onNavigate,
}: SettingsSectionNavLayoutProps) {
  if (getVisibleSectionNavItems(items).length === 0) return <>{children}</>;

  return (
    <div className={joinClassNames('settings-section-nav-layout', className)}>
      <aside className={joinClassNames('settings-section-nav-aside', asideClassName)}>
        <SettingsSectionNav
          items={items}
          title={title}
          className={navClassName}
          getSectionElement={getSectionElement}
          onNavigate={onNavigate}
        />
      </aside>
      <div className={joinClassNames('settings-section-nav-content', contentClassName)}>
        {children}
      </div>
    </div>
  );
}

export function SettingsSectionNav({
  items,
  title = '本页导航',
  activeId,
  className,
  getSectionElement = defaultGetSectionElement,
  onNavigate,
}: SettingsSectionNavProps) {
  const navRef = useRef<HTMLDivElement | null>(null);
  const navigatingToRef = useRef<string | null>(null);
  const navigationReleaseTimerRef = useRef<number | null>(null);
  const visibleItems = useMemo(() => getVisibleSectionNavItems(items), [items]);
  const [observedActiveId, setObservedActiveId] = useState<string | null>(() =>
    resolveInitialActiveSectionId(items),
  );
  const currentActiveId =
    activeId === undefined ? observedActiveId ?? visibleItems[0]?.id ?? null : activeId;

  // 桌面浮动 portal：matchMedia 断点驱动。首帧行内渲染（保留页面级作用域链），
  // useLayoutEffect 快照作用域变量后切 floating，在 paint 前完成 portal，无闪跳。
  const [floating, setFloating] = useState(false);
  const floatingRef = useRef(false);
  const floatingScopedVarsRef = useRef<Record<string, string>>({});

  useLayoutEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia(DESKTOP_FLOATING_QUERY);

    const syncFloating = () => {
      const shouldBeFloating = mediaQuery.matches;
      if (shouldBeFloating === floatingRef.current) return;
      if (shouldBeFloating && navRef.current && typeof window.getComputedStyle === 'function') {
        const computed = window.getComputedStyle(navRef.current);
        const scoped: Record<string, string> = {};
        for (const name of FLOATING_SCOPED_CSS_VARS) {
          const value = computed.getPropertyValue(name).trim();
          if (value) scoped[name] = value;
        }
        floatingScopedVarsRef.current = scoped;
      }
      floatingRef.current = shouldBeFloating;
      setFloating(shouldBeFloating);
    };

    syncFloating();
    mediaQuery.addEventListener('change', syncFloating);
    return () => mediaQuery.removeEventListener('change', syncFloating);
  }, []);

  // 滚动跟随重算（非受控）。rAF 节流：一帧内多次 scroll 事件只重算一次。
  useEffect(() => {
    if (activeId !== undefined) return;
    if (typeof window === 'undefined') return;

    const recompute = () => {
      if (navigatingToRef.current !== null) return;
      const nextId = computeActiveSectionId(visibleItems, getSectionElement);
      if (nextId !== null) setObservedActiveId(nextId);
    };

    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        recompute();
      });
    };

    recompute();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [activeId, getSectionElement, visibleItems]);

  useEffect(() => () => {
    if (navigationReleaseTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(navigationReleaseTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const fallbackActiveId = visibleItems[0]?.id ?? null;
    if (!currentActiveId || !visibleItems.some((item) => item.id === currentActiveId)) {
      setObservedActiveId(fallbackActiveId);
    }
  }, [currentActiveId, visibleItems]);

  const handleNavigate = useCallback(
    (id: string) => {
      setObservedActiveId(id);
      navigatingToRef.current = id;
      if (navigationReleaseTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(navigationReleaseTimerRef.current);
      }
      if (typeof window !== 'undefined') {
        navigationReleaseTimerRef.current = window.setTimeout(() => {
          if (navigatingToRef.current === id) navigatingToRef.current = null;
          navigationReleaseTimerRef.current = null;
        }, 1200);
      } else {
        navigatingToRef.current = null;
      }

      if (onNavigate) {
        onNavigate(id);
        return;
      }
      const element = getSectionElement(id);
      if (element) scrollToSection(element);
    },
    [getSectionElement, onNavigate],
  );

  if (visibleItems.length === 0) return null;

  const renderButton = (item: SettingsSectionNavItem, variant: 'desktop' | 'mobile') => {
    const isActive = item.id === currentActiveId;
    const label = variant === 'mobile' ? item.shortLabel || item.label : item.label;
    return (
      <button
        key={`${variant}-${item.id}`}
        type="button"
        className={joinClassNames(
          variant === 'desktop'
            ? 'settings-section-nav__item'
            : 'settings-section-nav__chip',
          isActive && 'is-active',
        )}
        aria-current={isActive ? 'true' : undefined}
        data-section-nav-target={item.id}
        onClick={() => handleNavigate(item.id)}
      >
        <span
          className={
            variant === 'desktop'
              ? 'settings-section-nav__item-label'
              : 'settings-section-nav__chip-label'
          }
        >
          {label}
        </span>
        {item.badge ? <span className="settings-section-nav__badge">{item.badge}</span> : null}
      </button>
    );
  };

  const panel = (
    <div
      ref={navRef}
      className={joinClassNames(
        'settings-section-nav',
        className,
        floating && 'settings-section-nav--floating',
      )}
      style={floating ? (floatingScopedVarsRef.current as CSSProperties) : undefined}
    >
      <nav className="settings-section-nav__desktop" aria-label="设置页分组导航">
        <div className="settings-section-nav__title">{title}</div>
        <div className="settings-section-nav__list">
          {visibleItems.map((item) => renderButton(item, 'desktop'))}
        </div>
      </nav>
      <nav className="settings-section-nav__mobile" aria-label="设置页分组导航">
        <div className="settings-section-nav__chips">
          {visibleItems.map((item) => renderButton(item, 'mobile'))}
        </div>
      </nav>
    </div>
  );

  if (floating && typeof document !== 'undefined') {
    return createPortal(panel, document.body);
  }
  return panel;
}
