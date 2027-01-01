/**
 * @file statusFaviconOverlay.ts
 * @description 标签图标的临时态单一来源：推送中（橙）/推送失败（红）。
 *              与记录状态（已看/想看/已浏览）解耦，由 JavDB 遗留 statusManager
 *              和 JavBus/MissAV 的 statusFavicon 控制器共同订阅，窗口关闭即随页面销毁。
 * @module features/videoStatus
 */

/** 推送临时态：null 表示不覆盖记录状态。 */
export type StatusFaviconOverlay = 'pushPending' | 'pushFailed';

let currentOverlay: StatusFaviconOverlay | null = null;
const listeners = new Set<(overlay: StatusFaviconOverlay | null) => void>();

/** 当前生效的推送临时态。 */
export function getStatusFaviconOverlay(): StatusFaviconOverlay | null {
    return currentOverlay;
}

/** 设置推送临时态并通知所有在用的图标展示方。 */
export function setStatusFaviconOverlay(overlay: StatusFaviconOverlay | null): void {
    if (currentOverlay === overlay) return;
    currentOverlay = overlay;
    // 复制后遍历，允许回调内再次读写状态而不影响本轮通知
    for (const listener of Array.from(listeners)) {
        try {
            listener(currentOverlay);
        } catch {
            // 单个订阅方异常不应影响其他页面/控制器更新
        }
    }
}

/** 订阅推送临时态变化，返回取消订阅函数。 */
export function subscribeStatusFaviconOverlay(
    listener: (overlay: StatusFaviconOverlay | null) => void,
): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}
