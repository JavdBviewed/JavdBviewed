/**
 * @file mountSourceDiscoveryBoard.tsx
 * @description 新作品页上的「新站发现」：把检查订阅后攒下来的新发现合并卡，
 *              交到一个用户导航得到的页面上来（信息库 → 新作品）
 * @module apps/dashboard/components
 *
 * 为什么要搬（12-06）：这些合并卡是"这一站在某位演员名下发现了哪些片子、读没读过、
 * 要不要在本机列表里显示"的唯一去处，标已读／恢复显示只有这里能点。原先它只在
 * 「来源资料」页——那页的入口已按用户要求撤下，等于用户每天产生的新发现没地方看。
 * 这一段的实现与消息都复用 `SourceSubscriptions.tsx`（同一个组件、同一批
 * SOURCE_SUBSCRIPTION:GROUPS / GROUP_STATE 消息），不是再抄一份；「来源资料」页里的
 * 发现段随之撤掉，演员订阅管理那段 12-06 已先一步搬到演员库页。
 *
 * 挂载点 id 的对应关系由 tests/regression/sourceDiscoveryBoardMount.test.ts 钉住：
 * 12-01 那次「媒体影片资料同步」面板因模板删了节点而整块静默消失，就是缺这种锁。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourceSubscriptions } from './SourceSubscriptions';
// 新作品页默认不带 Tailwind（和演员库页同一情况），这块复用的组件走的是 Tailwind 类，
// 所以与 sources.ts / mountActorSubscriptionManager 一样把 globals 带进来。
// 注入前后该页七处计算样式逐项对比的实测读数记在 tests/regression/sourceDiscoveryBoardMount.test.ts
// 的注释里，避免下一次改版又靠人回忆。
import '../../../ui/styles/globals.css';

/**
 * 新作品页上这块的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/new-works.html，改名要两处一起改。
 */
export const SOURCE_DISCOVERY_BOARD_MOUNT_ID = 'source-discovery-board';

let root: Root | undefined;
/** 新作品页当前是不是摆在用户面前：隐藏时拆掉，别在后台空转列表读取。 */
let visible = false;

function paint(): void {
  if (!root) return;
  // 页面不在眼前就清空这块：读取随组件卸载一起停，回到页面时重新读最新发现。
  root.render(visible ? createElement(SourceSubscriptions, { mode: 'discoveries', refreshKey: 0 }) : null);
}

/** 进新作品时挂上这块；节点不在就在控制台留一条指回模板的告警，界面上不向用户报错。 */
export function mountSourceDiscoveryBoard(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(SOURCE_DISCOVERY_BOARD_MOUNT_ID);
  if (!container) {
    console.warn(`[new-works] 新作品页没有 id 为 "${SOURCE_DISCOVERY_BOARD_MOUNT_ID}" 的节点，新站发现不会出现；请检查 apps/extension/src/dashboard/partials/tabs/new-works.html`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 离开新作品（切走标签页）时收起这块，停掉它的读取；页面内容留在原处。 */
export function hideSourceDiscoveryBoard(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态。 */
export function unmountSourceDiscoveryBoard(): void {
  visible = false;
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
