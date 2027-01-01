/**
 * @file pushFavicon.ts
 * @description 推送磁力链接（115 / OpenList）期间的标签图标临时态：
 *              开始推送→橙色（处理中/排队等待），失败→红色（异常/需要处理），
 *              全部结束后恢复记录状态。并发推送用计数 + 失败标记兜底。
 * @module features/videoStatus
 */

import { setStatusFaviconOverlay } from './statusFaviconOverlay';

let activePushes = 0;
let failed = false;

/** 开始一次推送：立即显示处理中；首个推送开始时清掉上一次的失败标记。 */
export function beginMagnetPushFavicon(): void {
    if (activePushes === 0) failed = false;
    activePushes += 1;
    setStatusFaviconOverlay('pushPending');
}

/** 结束一次推送：全部结束后按本次是否失败决定显示红色还是恢复记录状态。 */
export function endMagnetPushFavicon(succeeded: boolean): void {
    activePushes = Math.max(0, activePushes - 1);
    if (!succeeded) failed = true;
    if (activePushes > 0) {
        setStatusFaviconOverlay('pushPending');
        return;
    }
    if (failed) {
        setStatusFaviconOverlay('pushFailed');
        return;
    }
    setStatusFaviconOverlay(null);
}

/** 标记一次失败（复用的推送任务已失败等未走 begin/end 的路径）。 */
export function failMagnetPushFavicon(): void {
    failed = true;
    setStatusFaviconOverlay(activePushes > 0 ? 'pushPending' : 'pushFailed');
}

/** 复用已有成功结果时清掉失败态（仍有推送进行中则保持橙色）。 */
export function clearMagnetPushFavicon(): void {
    failed = false;
    if (activePushes > 0) return;
    setStatusFaviconOverlay(null);
}
