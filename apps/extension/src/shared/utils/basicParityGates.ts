/**
 * @file basicParityGates.ts
 * @description 基础数据行为增强（访问录入 / 状态图标）开关判定的单一入口。
 *              JavDB 遗留管线（pageHandler / statusManager）与新运行时 installer
 *              （movieStatus / statusFavicon）必须经由本模块读开关，禁止各处直读字段。
 *              语义（2026-11-18 多站点对齐拍板）：两能力均为 JavDB 既有行为复刻，
 *              默认开——读侧一律 `!== false`，存量用户 storage 无键时视为开。
 * @module shared/utils
 */

type MaybeSettings = {
    userExperience?: {
        enableVisitRecording?: boolean;
        enableVisitRecordingDetail?: boolean;
        enableStatusFavicon?: boolean;
    };
} | null | undefined;

function readUserExperience(settings: MaybeSettings): NonNullable<MaybeSettings>['userExperience'] {
    return settings?.userExperience || {};
}

/** 访问录入番号库·主开关（默认开）。 */
export function isVisitRecordingEnabled(settings: MaybeSettings): boolean {
    return readUserExperience(settings)?.enableVisitRecording !== false;
}

/** 访问录入番号库·详情页进入即录入（子开关，主开关关闭时恒关）。 */
export function isVisitRecordingDetailEnabled(settings: MaybeSettings): boolean {
    if (!isVisitRecordingEnabled(settings)) return false;
    return readUserExperience(settings)?.enableVisitRecordingDetail !== false;
}

/** 按记录状态更换网页标签图标（无子维度：图标集固定三态+原图标恢复，默认开）。 */
export function isStatusFaviconEnabled(settings: MaybeSettings): boolean {
    return readUserExperience(settings)?.enableStatusFavicon !== false;
}
