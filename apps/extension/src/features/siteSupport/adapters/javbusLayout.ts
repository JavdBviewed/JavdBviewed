/** @file javbusLayout.ts @description JavBus原生瀑布流的有限重排入口，函数可序列化到MAIN世界 @module features/siteSupport */
export function refreshJavbusListLayout(expectedUrl: string): boolean {
  // 此函数由scripting序列化执行，不引用模块变量或接收页面传入的选择器/脚本。
  if (location.href !== expectedUrl) return false;
  const root = document.querySelector('#waterfall');
  if (!root) return true;
  interface Masonry {
    options: { itemSelector?: string };
    reload?(): void;
    reloadItems(): void;
    layout(): void;
    __javdbOriginalSelector?: { value: string | undefined };
  }
  const jq = (window as unknown as { jQuery?: (element: Element) => { data(name: string): Masonry | undefined } }).jQuery;
  const masonry = typeof jq === 'function' ? jq(root).data('masonry') : undefined;
  if (!masonry || (typeof masonry.reload !== 'function' && (typeof masonry.reloadItems !== 'function' || typeof masonry.layout !== 'function'))) {
    return ![...root.querySelectorAll('.item')].some(item => getComputedStyle(item).position === 'absolute');
  }
  // 两类扩展隐藏都要从 masonry 砖块集合里排除：
  // - data-site-movie-filter-hidden：状态/演员/类别过滤（workMetadata movieCardFiltering）
  // - data-hidden-by-filter / content-filter-hidden：关键词过滤规则（contentFilterManager）
  // display:none 的砖块若仍留在 itemSelector 里会被量成 0 宽高，导致后续列塌陷/错位。
  const hiddenByExtension = '[data-site-movie-filter-hidden],[data-hidden-by-filter="true"],.content-filter-hidden';
  const filtered = !!root.querySelector(hiddenByExtension);
  if (filtered) {
    if (!masonry.__javdbOriginalSelector && masonry.options.itemSelector !== '.item') return false;
    if (!masonry.__javdbOriginalSelector) masonry.__javdbOriginalSelector = { value: masonry.options.itemSelector };
    // 注册样本的原生选择器是.item；不能更改未知页面选择器的语义。
    if (masonry.__javdbOriginalSelector.value !== '.item') return false;
    masonry.options.itemSelector = '.item:not([data-site-movie-filter-hidden]):not([data-hidden-by-filter="true"]):not(.content-filter-hidden)';
  } else if (masonry.__javdbOriginalSelector) {
    masonry.options.itemSelector = masonry.__javdbOriginalSelector.value;
    delete masonry.__javdbOriginalSelector;
  }
  try {
    // 真站旧版layout要求$bricks参数；reload自行重取砖块并重置列高。
    if (typeof masonry.reload === 'function') masonry.reload();
    else { masonry.reloadItems(); masonry.layout(); }
    return true;
  }
  catch {
    if (masonry.__javdbOriginalSelector) {
      masonry.options.itemSelector = masonry.__javdbOriginalSelector.value;
      delete masonry.__javdbOriginalSelector;
    }
    return false;
  }
}
