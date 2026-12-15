/**
 * @file messageCenterBootstrap.ts
 * @description dashboard 侧挂载消息中心（顶栏铃铛 + 面板），失败不阻塞页面
 * @module apps/dashboard
 */
import { mountMessageCenterBell } from '../../features/messageCenter';

export async function mountDashboardMessageCenter(): Promise<void> {
  try {
    await mountMessageCenterBell();
  } catch (error) {
    console.warn('[Dashboard] 消息中心挂载失败:', error);
  }
}
