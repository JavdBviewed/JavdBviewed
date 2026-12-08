/**
 * @file enhancementCardDetailsA11y.test.tsx
 * @description 功能增强卡「子设置」的无障碍可达性判据 = 实际可见性（12-04 定级：可访问性回归，非已知取舍）。
 *   V4 改用 CSS 让选中卡的子设置常驻展开（enhancementSettingsPage.css「选中卡子设置常驻展开（替代 hover 悬停）」），
 *   但没回写 React 状态：EnhancementFeatureCard 仍按 hover 态打 aria-hidden，
 *   于是每张被选中却没被聚焦过的卡——肉眼整块展开、可点——在无障碍树里整块不存在。
 *   本文件两边不对称校验收住：
 *   1. 选中卡：aria-hidden=false，is-open 到位，子设置里的 role=switch 按无障碍树口径真查得到（未 hover、未聚焦）；
 *   2. 未选中卡：不在上屏范围内，子设置 aria-hidden=true 且整块查不到任何控件（不许一刀切成全可读）；
 *   3. 切卡后可达性跟着换：新上屏卡可达、被切走的卡恢复整块不可达。
 *   可达性用无障碍树口径数（jsdom 不做 CSS 层叠，只断属性会漏掉「看着可见却读不到」这类不一致）。
 * @module tests/dom
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsModel';
import {
  loadEnhancementSettingsForm,
  loadLastAppliedActorTags,
  persistEnhancementForm,
  readAiSelectedModelLabel,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions';
import { EnhancementSettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/EnhancementSettingsPage';
import {
  revealStoredSettingsSearchTarget,
  storeSettingsSearchTarget,
} from '../../apps/extension/src/features/settingsSearch';
import {
  encodeFeatureHash,
  toDashboardHash,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementFeatureTree';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 只替换加载/落盘缝，保留真实卡片与页面路由逻辑。 */
vi.mock(
  '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions',
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import('../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions')
    >();
    return {
      ...actual,
      loadEnhancementSettingsForm: vi.fn(),
      loadLastAppliedActorTags: vi.fn(),
      readAiSelectedModelLabel: vi.fn(),
      persistEnhancementForm: vi.fn(),
    };
  },
);

let host: HTMLDivElement;
let root: Root;

/** 挂载增强设置页并等「加载表单 → loading=false」的异步链在单个 act 内 settle。 */
async function mountPageLoaded(): Promise<void> {
  await act(async () => {
    root.render(createElement(EnhancementSettingsPage));
    for (let i = 0; i < 40; i++) {
      await Promise.resolve();
    }
  });
}

/** 无障碍树口径的可达性：自身或任一祖先带 aria-hidden="true" / hidden 就读不到。 */
function isReachable(element: Element, boundary: Element): boolean {
  let node: Element | null = element;
  while (node && node !== boundary.parentElement) {
    if (node.getAttribute('aria-hidden') === 'true') return false;
    if ((node as HTMLElement).hidden) return false;
    node = node.parentElement;
  }
  return true;
}

/** 等价于 testing-library 的 getByRole(container, 'switch')：只数无障碍树里真能拿到的 role 节点。 */
function reachableRoles(container: Element, role: string): Element[] {
  return Array.from(container.querySelectorAll(`[role="${role}"]`)).filter((el) => isReachable(el, container));
}

/** 子设置区里无障碍树可达的可交互控件（读屏用户真能操作到的那些）。 */
function reachableControls(container: Element): Element[] {
  const controls = container.querySelectorAll('input, select, textarea, button, [role="switch"]');
  return Array.from(controls).filter((el) => isReachable(el, container));
}

/** 某张卡的子设置容器。 */
function detailsOf(featureTitle: string): Element {
  const details = document.querySelector(`section[data-enhancement-feature="${featureTitle}"] .enhancement-feature-card__details`);
  if (!details) {
    throw new Error(`卡片「${featureTitle}」没有渲染子设置容器`);
  }
  return details;
}

/** 上屏那张卡的卡名。 */
function stageFeatureTitle(): string | null {
  return document.querySelector('section.enh-v4-stage-active')?.getAttribute('data-enhancement-feature') ?? null;
}

/** 走「存目标 → 导航 → 页面揭示」，模拟用户从设置搜索点进某条嵌套设置。 */
async function revealSearchHit(targetSelector: string, title: string): Promise<void> {
  const hash = '#tab-settings/enhancement-settings';
  storeSettingsSearchTarget({ hash, targetSelector, title });
  window.location.hash = hash;
  await act(async () => {
    const revealed = await revealStoredSettingsSearchTarget({ waitMs: 150, highlightMs: 30 });
    expect(revealed).toBe(true);
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  });
}

beforeEach(() => {
  document.body.innerHTML = '<div id="messageContainer"></div>';
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loadEnhancementSettingsForm.mockResolvedValue(structuredClone(DEFAULT_ENHANCEMENT_SETTINGS_FORM));
  loadLastAppliedActorTags.mockResolvedValue([]);
  readAiSelectedModelLabel.mockResolvedValue('');
  persistEnhancementForm.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  window.location.hash = '';
});

describe('功能增强卡子设置的无障碍可达性', () => {
  it('选中卡（未 hover、未聚焦）：子设置 aria-hidden=false，role=switch 按无障碍树口径查得到', async () => {
    // 12-08：列表页第一张卡换成「列表增强总闸」，进页面默认上屏的卡也跟着换，
    // 而总闸是单开关卡（没有子设置区）。本用例断的是「被选中卡的子设置可达」，
    // 所以直接把地址栏指到内容过滤这张带子设置的卡上，不再依赖默认选中位。
    window.location.hash = toDashboardHash(encodeFeatureHash('content-filter'));
    await mountPageLoaded();
    const stage = document.querySelector('section.enh-v4-stage-active');
    expect(stage?.getAttribute('data-enhancement-feature')).toBe('内容过滤');
    // 页面只改 CSS 不回写 hover 态：卡头仍是收拢态，但子设置常驻在屏幕上
    expect(stage?.getAttribute('data-expanded')).toBe('0');

    const details = detailsOf('内容过滤');
    expect(details.getAttribute('aria-hidden')).toBe('false');
    expect(details.classList.contains('is-open')).toBe(true);
    expect(reachableRoles(details, 'switch').length).toBeGreaterThan(0);
    expect(reachableControls(details).length).toBeGreaterThan(0);
  });

  it('未选中卡：不在上屏范围内，子设置 aria-hidden=true 且整块查不到任何控件', async () => {
    await mountPageLoaded();
    const sections = Array.from(document.querySelectorAll('section[data-enhancement-feature]'));
    // 注册表与实际渲染的卡一一对应（数量漂移说明卡名册与页面已经不一致）
    expect(sections.length).toBe(48);
    const others = sections.filter((section) => !section.classList.contains('enh-v4-stage-active'));
    expect(others.length).toBe(47);

    let checked = 0;
    for (const section of others) {
      const details = section.querySelector('.enhancement-feature-card__details');
      if (!details) continue;
      const name = section.getAttribute('data-enhancement-feature');
      expect(details.getAttribute('aria-hidden'), name).toBe('true');
      expect(reachableControls(details).length, name).toBe(0);
      expect(reachableRoles(details, 'switch').length, name).toBe(0);
      checked += 1;
    }
    // 当前带子设置的卡共 14 张（一张上屏 + 13 张未上屏）；按下限锁住覆盖面，
    // 防止选择器漂移让这条循环退化成空转的假绿。
    expect(checked).toBeGreaterThanOrEqual(13);
  });

  it('切卡后可达性跟着换：新上屏卡的子设置可达并含命中的那条设置，被切走的卡恢复整块不可达', async () => {
    await mountPageLoaded();
    await revealSearchHit('#previewDelay', '预览延迟时间 (ms)');

    expect(stageFeatureTitle()).toBe('视频预览');
    const details = detailsOf('视频预览');
    expect(details.getAttribute('aria-hidden')).toBe('false');
    expect(reachableControls(details)).toEqual(
      expect.arrayContaining([document.getElementById('previewDelay')]),
    );
    expect(reachableRoles(detailsOf('内容过滤'), 'switch').length).toBe(0);
  });
});
