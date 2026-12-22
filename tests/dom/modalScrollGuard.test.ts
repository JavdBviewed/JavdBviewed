/**
 * @file modalScrollGuard.test.ts
 * @description 弹窗滚动守卫测试 —— 弹窗出现锁背景、关闭还原、滚轮/触摸不穿透、遮罩内正常滚动
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installModalScrollGuard,
  isModalScrollLocked,
  syncModalScrollLock,
  MODAL_INLINE_EMBED_ATTR,
  MODAL_OVERLAY_CLASS_NAMES,
  MODAL_OVERLAY_SELECTOR,
  MODAL_SCROLL_LOCK_CLASS_NAME,
} from '../../apps/extension/src/dashboard/ui/modalScrollGuard';

/** 当前这轮装的守卫卸载函数 */
let disposeGuard: (() => void) | null = null;

function mount(html: string): void {
  document.body.innerHTML = html;
}

function installGuard(): () => void {
  disposeGuard = installModalScrollGuard();
  return disposeGuard;
}

function isBodyLocked(): boolean {
  return document.body.classList.contains(MODAL_SCROLL_LOCK_CLASS_NAME);
}

function dispatchWheel(target: Element, deltaY: number): WheelEvent {
  const event = new WheelEvent('wheel', { cancelable: true, bubbles: true, deltaY });
  target.dispatchEvent(event);
  return event;
}

function dispatchTouchMove(target: Element): Event {
  const event = new Event('touchmove', { cancelable: true, bubbles: true });
  target.dispatchEvent(event);
  return event;
}

/** jsdom 无布局，滚动高度要显式给 */
function defineScrollMetrics(element: HTMLElement, metrics: { scrollHeight: number; clientHeight: number }): void {
  Object.defineProperty(element, 'scrollHeight', { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(element, 'clientHeight', { value: metrics.clientHeight, configurable: true });
}

describe('弹窗滚动守卫', () => {
  beforeEach(() => {
    mount('');
    document.documentElement.style.overflow = '';
    document.documentElement.removeAttribute('class');
  });

  afterEach(() => {
    disposeGuard?.();
    disposeGuard = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.className = '';
    document.body.innerHTML = '';
    document.documentElement.style.overflow = '';
  });

  it('弹窗出现时锁住背景：body 挂锁类、html 不再滚', () => {
    mount('<div id="confirmModal" class="modal-overlay"></div>');

    installGuard();

    expect(isModalScrollLocked()).toBe(true);
    expect(isBodyLocked()).toBe(true);
    expect(document.documentElement.style.overflow).toBe('hidden');
  });

  it('弹窗关干净后还原：锁类与内联 overflow 都回到打开前的值', () => {
    document.documentElement.style.overflow = 'visible';
    mount('<div id="confirmModal" class="modal-overlay"></div>');
    installGuard();

    document.getElementById('confirmModal')?.classList.add('hidden');
    syncModalScrollLock();

    expect(isModalScrollLocked()).toBe(false);
    expect(isBodyLocked()).toBe(false);
    expect(document.documentElement.style.overflow).toBe('visible');
  });

  it('藏着没显示的遮罩不算开：.hidden、opacity:0、祖先 display:none 都不锁', () => {
    mount(`
      <div id="waiting" class="modal-overlay hidden"></div>
      <div id="fading" class="modal-overlay" style="opacity: 0;"></div>
      <div style="display: none;"><div id="nested" class="webdav-config-modal-overlay"></div></div>
    `);

    installGuard();

    expect(isModalScrollLocked()).toBe(false);
    expect(isBodyLocked()).toBe(false);
  });

  it('内嵌到正文的遮罩不锁页面；标记移除后才按普通弹窗处理', () => {
    mount(`<div id="embedded" class="modal-overlay visible" ${MODAL_INLINE_EMBED_ATTR}="1"></div>`);

    installGuard();
    expect(isModalScrollLocked()).toBe(false);
    expect(isBodyLocked()).toBe(false);

    document.getElementById('embedded')?.removeAttribute(MODAL_INLINE_EMBED_ATTR);
    syncModalScrollLock();
    expect(isModalScrollLocked()).toBe(true);
    expect(isBodyLocked()).toBe(true);
  });

  it('后开的弹窗（class 变化）也会锁上，不需要调用方额外上报', async () => {
    mount('<div id="late" class="modal-overlay hidden"></div>');
    installGuard();
    expect(isModalScrollLocked()).toBe(false);

    document.getElementById('late')?.classList.remove('hidden');
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(isModalScrollLocked()).toBe(true);
  });

  it('滚轮压在背景上不会滚到背后，遮罩上滑动同样拦住', () => {
    mount('<div id="pwd" class="custom-confirm-modal"></div>');
    installGuard();

    expect(dispatchWheel(document.body, 120).defaultPrevented).toBe(true);
    expect(dispatchTouchMove(document.body).defaultPrevented).toBe(true);
  });

  it('遮罩内部的滚动区照常滚，不会被守卫吃掉', () => {
    mount(`
      <div id="restore" class="modal-overlay">
        <div id="body" style="overflow-y: auto;"><p>内容</p></div>
      </div>
    `);
    installGuard();

    const scroller = document.getElementById('body');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    defineScrollMetrics(scroller, { scrollHeight: 800, clientHeight: 200 });

    expect(dispatchWheel(scroller, 120).defaultPrevented).toBe(false);

    scroller.scrollTop = 400;
    expect(dispatchWheel(scroller, 120).defaultPrevented).toBe(false);
    expect(dispatchWheel(scroller, -120).defaultPrevented).toBe(false);
  });

  it('滚到头的遮罩内区域再滚就交给守卫拦，背景不会跟着动', () => {
    mount(`
      <div id="restore" class="modal-overlay">
        <div id="body" style="overflow-y: auto;"><p>内容</p></div>
      </div>
    `);
    installGuard();

    const scroller = document.getElementById('body');
    expect(scroller).not.toBeNull();
    if (!scroller) return;
    defineScrollMetrics(scroller, { scrollHeight: 200, clientHeight: 200 });

    expect(dispatchWheel(scroller, 120).defaultPrevented).toBe(true);
  });

  it('没有弹窗时滚轮不受影响', () => {
    mount('<div id="page">正文</div>');
    installGuard();

    expect(dispatchWheel(document.body, 120).defaultPrevented).toBe(false);
  });

  it('叠层弹窗关掉一层仍锁着，别的弹窗顺手清掉锁类后守卫会补回来', () => {
    mount(`
      <div id="outer" class="modal-overlay"></div>
      <div id="inner" class="custom-confirm-modal"></div>
    `);
    installGuard();

    document.getElementById('inner')?.classList.add('hidden');
    // dataViewModal / confirmModal 这类弹窗关闭时会顺手清 body 内联 overflow
    document.body.classList.remove(MODAL_SCROLL_LOCK_CLASS_NAME);
    document.documentElement.style.overflow = '';
    syncModalScrollLock();

    expect(isModalScrollLocked()).toBe(true);
    expect(isBodyLocked()).toBe(true);
    expect(document.documentElement.style.overflow).toBe('hidden');
  });

  it('锁定时被 overflow 切换打回顶部会拉回原位', () => {
    let reads = 0;
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get() {
        reads += 1;
        // 第一次读是上锁前的位置，之后按“已经被打回顶部”算
        return reads === 1 ? 640 : 0;
      },
    });
    const scrollTo = vi.fn();
    Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: scrollTo });

    mount('<div id="confirmModal" class="modal-overlay"></div>');
    installGuard();

    expect(scrollTo).toHaveBeenCalledWith(0, 640);
  });

  it('重复安装只有一套监听，卸载后还原', () => {
    mount('<div id="confirmModal" class="modal-overlay"></div>');

    const first = installModalScrollGuard();
    const second = installModalScrollGuard();
    disposeGuard = first;
    expect(second).toBe(first);
    expect(isModalScrollLocked()).toBe(true);

    first();
    disposeGuard = null;

    expect(isModalScrollLocked()).toBe(false);
    expect(isBodyLocked()).toBe(false);
    expect(document.documentElement.style.overflow).toBe('');
    // 卸载后监控也停了：再来弹窗不会自己锁
    mount('<div class="modal-overlay"></div>');
    syncModalScrollLock();
    expect(isModalScrollLocked()).toBe(false);
  });

  it('淡出过渡结束（transitionend）会再判一次，不会一直锁着不放', async () => {
    mount('<div id="confirmModal" class="modal-overlay"></div>');
    installGuard();
    expect(isModalScrollLocked()).toBe(true);

    // 模拟 0.3s 淡出：computed 已经看不见了，但 DOM 上一点 mutation 都没有
    vi.stubGlobal('getComputedStyle', () => ({
      display: 'block',
      visibility: 'hidden',
      opacity: '0',
      overflowX: 'visible',
      overflowY: 'visible',
    }));
    document.dispatchEvent(new Event('transitionend'));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(isModalScrollLocked()).toBe(false);
    expect(isBodyLocked()).toBe(false);
  });

  it('所有登记的遮罩家族都能被同一个选择器认出来', () => {
    expect(MODAL_OVERLAY_CLASS_NAMES.length).toBeGreaterThan(0);
    for (const className of MODAL_OVERLAY_CLASS_NAMES) {
      const element = document.createElement('div');
      element.className = className;
      expect(element.matches(MODAL_OVERLAY_SELECTOR)).toBe(true);
    }
  });
});