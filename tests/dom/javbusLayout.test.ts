/** @file javbusLayout.test.ts @description 原生Masonry选择器、序列化与异常恢复 @module tests/dom */
import { afterEach, expect, it, vi } from 'vitest';
import { refreshJavbusListLayout } from '../../apps/extension/src/features/siteSupport/adapters/javbusLayout';
afterEach(() => { delete (window as any).jQuery; document.body.replaceChildren(); });
const FILTERED_SELECTOR = '.item:not([data-site-movie-filter-hidden]):not([data-hidden-by-filter="true"]):not(.content-filter-hidden)';
function setup(selector = '.item') {
  document.body.innerHTML = '<div id="waterfall"><div class="item" data-site-movie-filter-hidden></div><div class="item"></div></div>';
  const masonry = { options: { itemSelector: selector }, reloadItems: vi.fn(), layout: vi.fn() };
  (window as any).jQuery = () => ({ data: () => masonry }); return masonry;
}
it('serializes without module closures, excludes only owned hidden nodes and restores native selector', () => {
  const masonry = setup(); const serialized = new Function(`return (${refreshJavbusListLayout.toString()})`)();
  expect(serialized(location.href)).toBe(true); expect(masonry.options.itemSelector).toBe(FILTERED_SELECTOR);
  expect(document.querySelectorAll(masonry.options.itemSelector)).toHaveLength(1); expect(masonry.reloadItems).toHaveBeenCalledOnce(); expect(masonry.layout).toHaveBeenCalledOnce();
  document.querySelector('[data-site-movie-filter-hidden]')!.removeAttribute('data-site-movie-filter-hidden');
  expect(serialized(location.href)).toBe(true); expect(masonry.options.itemSelector).toBe('.item');
});
it('does not change an unrecognized native selector or layout a stale URL', () => {
 const masonry = setup('.foreign'); expect(refreshJavbusListLayout(location.href)).toBe(false); expect(masonry.options.itemSelector).toBe('.foreign'); expect(masonry.layout).not.toHaveBeenCalled();
 expect(refreshJavbusListLayout(`${location.href}#old`)).toBe(false);
});
it('does not treat missing absolute-positioned layout as normal flow', () => {
 document.body.innerHTML = '<div id="waterfall"><div class="item" style="position:absolute"></div></div>';
 expect(refreshJavbusListLayout(location.href)).toBe(false); (document.querySelector('.item') as HTMLElement).style.position = 'static'; expect(refreshJavbusListLayout(location.href)).toBe(true);
});
it('rolls back the native selector if layout throws instead of leaving a partial override', () => {
 const masonry = setup(); masonry.layout.mockImplementationOnce(() => { throw new Error('Native failure'); });
 expect(refreshJavbusListLayout(location.href)).toBe(false); expect(masonry.options.itemSelector).toBe('.item');
});
it('uses the native reload entry when layout requires a brick collection', () => {
  const masonry = setup(); const reload = vi.fn(); Object.assign(masonry, { reload }); masonry.layout.mockImplementation(() => { throw new TypeError('Expected brick collection'); });
  expect(refreshJavbusListLayout(location.href)).toBe(true); expect(reload).toHaveBeenCalledOnce(); expect(masonry.layout).not.toHaveBeenCalled(); expect(masonry.options.itemSelector).toBe(FILTERED_SELECTOR);
});
it('excludes keyword-hidden bricks from masonry and restores them when the keyword rule no longer hides', () => {
  document.body.innerHTML = '<div id="waterfall">'
    + '<div class="item content-filter-hidden" data-hidden-by-filter="true" data-filter-applied="hide" style="display:none !important"></div>'
    + '<div class="item"></div></div>';
  const masonry = { options: { itemSelector: '.item' }, reloadItems: vi.fn(), layout: vi.fn() };
  (window as any).jQuery = () => ({ data: () => masonry });
  expect(refreshJavbusListLayout(location.href)).toBe(true);
  expect(masonry.options.itemSelector).toBe(FILTERED_SELECTOR);
  // 关键词隐藏的 display:none 砖块不能被量进列高：只留下真正可见的卡。
  expect(document.querySelectorAll(masonry.options.itemSelector)).toHaveLength(1);
  const hidden = document.querySelector<HTMLElement>('.content-filter-hidden');
  hidden?.classList.remove('content-filter-hidden'); hidden?.removeAttribute('data-hidden-by-filter'); hidden?.style.removeProperty('display');
  expect(refreshJavbusListLayout(location.href)).toBe(true);
  expect(masonry.options.itemSelector).toBe('.item');
  expect(masonry.reloadItems).toHaveBeenCalledTimes(2);
});
it('restores the original selector once the keyword-hidden class is gone', () => {
  document.body.innerHTML = '<div id="waterfall"><div class="item content-filter-hidden"></div></div>';
  const masonry = { options: { itemSelector: '.item' }, reloadItems: vi.fn(), layout: vi.fn() };
  (window as any).jQuery = () => ({ data: () => masonry });
  expect(refreshJavbusListLayout(location.href)).toBe(true);
  expect(masonry.options.itemSelector).toBe(FILTERED_SELECTOR);
  (document.querySelector('.item') as HTMLElement).className = '';
  expect(refreshJavbusListLayout(location.href)).toBe(true);
  expect(masonry.options.itemSelector).toBe('.item');
});
