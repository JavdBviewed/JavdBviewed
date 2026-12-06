/**
 * @file mountActorSubscriptionManager.tsx
 * @description 演员库页上的「演员订阅管理」挂载：把订阅的检查频率、暂停/恢复、立即检查、
 *              停止与进度交到一个用户导航得到的页面（信息库 → 演员库）
 * @module apps/dashboard/components
 *
 * 为什么要搬（12-06）：后台只要有一条在跑的订阅计划就会建一条每 1 分钟一次的闹钟
 * （`apps/background/sourceSubscriptionRuntime.ts`），而改频率／暂停／停止原先只在
 * 「来源资料」页——那页的入口已按用户要求撤下，等于界面外的活动没地方关。
 * 这一段的实现与消息都复用 `SourceSubscriptions.tsx`（同一个组件、同一批 SOURCE_SUBSCRIPTION:*
 * 消息），不是再抄一份；「来源资料」页里的订阅段随之撤掉，发现段留在原页未动。
 *
 * 挂载点 id 的对应关系由 tests/regression/actorSubscriptionManagerMount.test.ts 钉住：
 * 12-01 那次「媒体影片资料同步」面板因模板删了节点而整块静默消失，就是缺这种锁。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourceSubscriptions } from './SourceSubscriptions';
// 演员库页默认不带 Tailwind（真浏览器读数：进 #tab-actors 时 head 里 0 个 globals 样式表，
// 一个 class 为 flex 的探针算出来是 display:block），而这块复用的组件走的是 Tailwind 类，
// 所以和 sources.ts / media.ts 一样把 globals 带进来。
// 12-06 实测过 preflight 的影响：注入后 #tab-actors 上 .actors-page / .actors-filter-panel /
// #actorSearchInput / #actorGenderFilter / #toggleActorViewModeBtn / .pagination-controls /
// .actors-section-header h4 七处的背景、边框、圆角、display、margin、padding、字号、字重、颜色
// 逐项对比，改动条目为 0；这里因此不需要像 mountSettingsSubpageShell 那样绕开 globals。
import '../../../ui/styles/globals.css';

/**
 * 演员库页上这块的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/actors.html，改名要两处一起改。
 */
export const ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID = 'actor-subscription-management';

let root: Root | undefined;
/** 演员库页当前是不是摆在用户面前：隐藏时拆掉，别在后台空转每两秒一次的检查状态读取。 */
let visible = false;

function paint(): void {
  if (!root) return;
  // 页面不在眼前就清空这块：轮询随组件卸载一起停，回到页面时重新读取最新进度。
  root.render(visible ? createElement(SourceSubscriptions, { mode: 'subscriptions', refreshKey: 0 }) : null);
}

/** 进演员库时挂上这块；节点不在就在控制台留一条指回模板的告警，界面上不向用户报错。 */
export function mountActorSubscriptionManager(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID);
  if (!container) {
    console.warn(`[actors] 演员库页没有 id 为 "${ACTOR_SUBSCRIPTION_MANAGER_MOUNT_ID}" 的节点，演员订阅管理不会出现；请检查 apps/extension/src/dashboard/partials/tabs/actors.html`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 离开演员库（切走标签页）时收起这块，停掉它的读取与轮询；页面内容留在原处。 */
export function hideActorSubscriptionManager(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态。 */
export function unmountActorSubscriptionManager(): void {
  visible = false;
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
