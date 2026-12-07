/**
 * @file mountSiteFavorites.tsx
 * @description 收藏中心的「各站的拓展收藏」挂载：进这一类才挂，切走收起，释放拆掉
 * @module apps/dashboard/components
 *
 * 为什么要有这块（12-07）：站点页面上的"收藏到拓展"按钮一直还在，汇总视图却随
 * 「来源资料」页整页删除一起没了——用户点完收藏，在任何地方都找不到自己收藏了什么，
 * 也没法在那里取消。这里把它接回收藏中心，读写的还是原来那两条消息。
 *
 * 挂载手法照 `mountSiteListBrowser.tsx` 那一族：模板给节点、按导出的常量查找、
 * 缺节点留一条指回模板的可定位告警、切走收起、释放拆掉。
 *
 * 对应关系由 tests/regression/siteFavoritesMount.test.ts 钉住。立约原因：
 * 12-01「媒体影片资料同步」面板与 11-xx 同步结果条都因为改版删掉宿主节点而整块静默消失——
 * 挂载找不到节点就什么都不做，不报错、类型检查不出声、用例里也没有一条断言指着它。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SiteFavorites } from './SiteFavorites';
// 收藏中心页默认不带 Tailwind（与演员库页、按站点那块同一情况），这块复用的组件走 Tailwind 类。
import '../../../ui/styles/globals.css';

/**
 * 收藏中心「各站收藏」那一类的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/lists.html，改名要两处一起改。
 */
export const SITE_FAVORITES_MOUNT_ID = 'site-favorites';

let root: Root | undefined;
/** 收藏中心当前是不是摆在用户面前：切走就拆掉，别在后台空转一次全库收藏扫描。 */
let visible = false;

function paint(): void {
  if (!root) return;
  root.render(visible ? createElement(SiteFavorites, { refreshKey: 0 }) : null);
}

/** 进收藏中心的「各站收藏」时挂上这块；节点不在就在控制台留一条指回模板的告警。 */
export function mountSiteFavorites(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(SITE_FAVORITES_MOUNT_ID);
  if (!container) {
    console.warn(`[lists] 收藏中心没有 id 为 "${SITE_FAVORITES_MOUNT_ID}" 的节点，各站的拓展收藏不会出现；请检查 apps/extension/src/dashboard/partials/tabs/lists.html`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 离开这一类（切走标签页或换分类）时收起这块，停掉它的读取；页面内容留在原处。 */
export function hideSiteFavorites(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态。 */
export function unmountSiteFavorites(): void {
  visible = false;
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
