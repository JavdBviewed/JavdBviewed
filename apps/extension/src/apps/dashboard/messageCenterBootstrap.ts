/**
 * @file messageCenterBootstrap.ts
 * @description dashboard 侧挂载消息中心（顶栏铃铛 + 面板），失败不阻塞页面
 * @module apps/dashboard
 */
import {
  mountMessageCenterBell,
  type MessageCenterBellHandle,
} from '../../features/messageCenter';

/** 已挂载的铃铛句柄：重复调用不再挂第二份，卸载时统一销毁 */
let mountedBell: MessageCenterBellHandle | null = null;
let mountInFlight: Promise<void> | null = null;
let unloadListenerBound = false;

export function mountDashboardMessageCenter(): Promise<void> {
  if (mountedBell) return Promise.resolve();
  if (mountInFlight) return mountInFlight;
  mountInFlight = doMount().finally(() => {
    mountInFlight = null;
  });
  return mountInFlight;
}

async function doMount(): Promise<void> {
  try {
    const handle = await mountMessageCenterBell();
    if (!handle) return;
    mountedBell = handle;
    bindUnloadListeners();
  } catch (error) {
    console.warn('[Dashboard] 消息中心挂载失败:', error);
  }
}

/** 页面卸载（含 bfcache 进 pagehide）时销毁铃铛：一并摘掉 storage 监听，避免重复挂 */
export function disposeDashboardMessageCenter(): void {
  const handle = mountedBell;
  mountedBell = null;
  try {
    handle?.destroy();
  } catch (error) {
    console.warn('[Dashboard] 消息中心卸载失败:', error);
  }
  unbindUnloadListeners();
}

/** 进 bfcache 时什么都别拆：页面还活着，回来继续用同一份监听 */
function onPageHide(event: PageTransitionEvent): void {
  if (event.persisted) return;
  disposeDashboardMessageCenter();
}

function bindUnloadListeners(): void {
  if (unloadListenerBound) return;
  unloadListenerBound = true;
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', disposeDashboardMessageCenter);
}

function unbindUnloadListeners(): void {
  if (!unloadListenerBound) return;
  unloadListenerBound = false;
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('beforeunload', disposeDashboardMessageCenter);
}
