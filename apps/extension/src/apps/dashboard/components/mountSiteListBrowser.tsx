/**
 * @file mountSiteListBrowser.tsx
 * @description 收藏中心里的「按站点看清单」：把一份本地清单里的影片按各自记录的站点摆开，
 *              在这一站清单里有哪些片、要撤出哪一片，都在收藏中心这一页看完做完
 * @module apps/dashboard/components
 *
 * 为什么要搬（12-06）：这段混看原先只在「来源资料」页，而那页的入口已按用户要求撤下；
 * 收藏中心只有清单名字，看不出某一份清单里装着哪几站的片，也点不到"从这一站撤出"。
 * 这一段的实现与消息都复用搬到之前那个组件（同一批 SITE_LIST:OPTIONS / SITE_LIST:QUERY /
 * SITE_LIST:REMOVE_LEGACY 与 SITE_MOVIE:SET_LIST 消息），不是再抄一份。
 *
 * 挂载点 id 的对应关系由 tests/regression/siteListBrowserMount.test.ts 钉住：
 * 12-01 那次「媒体影片资料同步」面板因模板删了节点而整块静默消失，就是缺这种锁。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourceLists } from './SourceLists';
import { parseSiteListBrowserHash } from '../../../shared/utils/siteListNavigation';
// 收藏中心页默认不带 Tailwind（与演员库页同一情况），这块复用的组件走的是 Tailwind 类。
// 注入前后该页若干处计算样式逐项对比的实测读数记在
// tests/regression/siteListBrowserMount.test.ts 的注释里，避免下一次改版又靠人回忆。
import '../../../ui/styles/globals.css';

/**
 * 收藏中心「按站点」那一类的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/lists.html，改名要两处一起改。
 */
export const SITE_LIST_BROWSER_MOUNT_ID = 'site-list-browser';

let root: Root | undefined;
/** 收藏中心当前是不是摆在用户面前：隐藏时拆掉，别在后台空转清单读取。 */
let visible = false;
/** 已经画上去的那一份清单：同一个清单不重画，避免每次切回都打断正在读的翻页。 */
let paintedListId: string | undefined;

function routeListId(): string {
  return parseSiteListBrowserHash(location.hash)?.listId ?? '';
}

function paint(): void {
  if (!root) return;
  if (!visible) {
    root.render(null);
    paintedListId = undefined;
    return;
  }
  const listId = routeListId();
  if (paintedListId === listId) return;
  paintedListId = listId;
  root.render(createElement(SourceLists, { initialListId: listId, refreshKey: 0 }));
}

/** 进收藏中心的「按站点」时挂上这块；节点不在就在控制台留一条指回模板的告警。 */
export function mountSiteListBrowser(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(SITE_LIST_BROWSER_MOUNT_ID);
  if (!container) {
    console.warn(`[lists] 收藏中心没有 id 为 "${SITE_LIST_BROWSER_MOUNT_ID}" 的节点，按站点看清单不会出现；请检查 apps/extension/src/dashboard/partials/tabs/lists.html`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 离开收藏中心（切走标签页）时收起这块，停掉它的读取；页面内容留在原处。 */
export function hideSiteListBrowser(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态。 */
export function unmountSiteListBrowser(): void {
  visible = false;
  paintedListId = undefined;
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
