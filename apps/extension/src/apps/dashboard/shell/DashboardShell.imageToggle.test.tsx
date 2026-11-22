/**
 * @vitest-environment jsdom
 * @file DashboardShell.imageToggle.test.tsx
 * @description React 壳 topbar 图片显示开关：位于 privacy-timer 与 star 之间；
 *   图标/title/aria-pressed 随闸状态翻转；点击即时写闸（设备本地）。
 * @module apps/dashboard/shell
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DashboardShell } from './DashboardShell';
import { setImageDisplayEnabled, isDashboardImagesEnabled } from '../imageDisplay';
import { TOPBAR_IMAGE_TOGGLE_BTN_ID } from '../../../dashboard/topbar/imageToggleButton';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('DashboardShell topbar image toggle button', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    setImageDisplayEnabled(true);
    document.body.innerHTML = '';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(createElement(DashboardShell));
    });
  });

  afterEach(() => {
    setImageDisplayEnabled(true);
    act(() => root.unmount());
  });

  function toggleBtn(): HTMLButtonElement {
    const el = container.querySelector<HTMLButtonElement>(`#${TOPBAR_IMAGE_TOGGLE_BTN_ID}`);
    if (!el) throw new Error('image toggle button not rendered');
    return el;
  }

  it('渲染在 .topbar-right、privacy-timer 之后、star 按钮之前', () => {
    const btn = toggleBtn();
    expect(btn.closest('.topbar-right')).toBeTruthy();
    const star = container.querySelector('#topbar-star-btn');
    expect(btn.nextElementSibling).toBe(star);
  });

  it('开启态：fa-eye + title「隐藏图片」+ aria-pressed=false', () => {
    const btn = toggleBtn();
    expect(btn.querySelector('.fas.fa-eye')).toBeTruthy();
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.title).toBe('隐藏图片');
    expect(btn.getAttribute('aria-label')).toBe('隐藏图片');
  });

  it('点击关闭 → fa-eye-slash + title「显示图片」+ aria-pressed=true（闸同步翻转）', () => {
    const btn = toggleBtn();
    act(() => {
      btn.click();
    });
    expect(isDashboardImagesEnabled()).toBe(false);
    expect(btn.querySelector('.fas.fa-eye-slash')).toBeTruthy();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.title).toBe('显示图片');
  });

  it('外部写闸（如第二个面板）→ 按钮即时同步翻转', () => {
    act(() => {
      setImageDisplayEnabled(false);
    });
    const btn = toggleBtn();
    expect(btn.querySelector('.fas.fa-eye-slash')).toBeTruthy();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('再点一次恢复显示图片', () => {
    const btn = toggleBtn();
    act(() => { btn.click(); });
    act(() => { btn.click(); });
    expect(isDashboardImagesEnabled()).toBe(true);
    expect(btn.querySelector('.fas.fa-eye')).toBeTruthy();
  });
});
