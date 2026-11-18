/**
 * @file statusFavicon.ts
 * @description 站点无关的「按记录状态更换网页标签图标」封装：状态→图标态映射 + 图标 URL +
 *              可实例化控制器（懒捕获原始 favicon、覆盖/恢复、幂等记忆）。
 *              JavDB 遗留 statusManager 与新运行时 statusFavicon installer 共用本模块，
 *              保证三站图标口径一致；开关门控由调用方经 basicParityGates 判定。
 * @module features/videoStatus
 */
import { VIDEO_STATUS } from '../../utils/config';
import { setFavicon } from '../../platform/browser/domUtils';

/** 标签图标态：original=站点原图标；其余为扩展状态图标。 */
export type StatusFaviconState = 'original' | 'viewed' | 'want' | 'browsed';

const STATUS_ICON_PATHS: Record<Exclude<StatusFaviconState, 'original'>, string> = {
    viewed: 'assets/switch-viewed.png', // 绿色 - 已观看
    want: 'assets/switch-want.png',     // 蓝色 - 想看
    browsed: 'assets/switch-browsed.png', // 黄色 - 已浏览
};

/** 记录状态 → 图标态（与 JavDB 既有映射一致：无记录/untracked 恢复原图标，其余已跟踪状态归黄）。 */
export function statusFaviconStateFor(status: string | null | undefined): StatusFaviconState {
    if (!status || status === VIDEO_STATUS.UNTRACKED) return 'original';
    if (status === VIDEO_STATUS.VIEWED) return 'viewed';
    if (status === VIDEO_STATUS.WANT) return 'want';
    return 'browsed';
}

/** 扩展状态图标的运行时 URL（original 无对应资源，调用方先判态）。 */
export function statusFaviconUrlFor(state: Exclude<StatusFaviconState, 'original'>): string {
    return chrome.runtime.getURL(STATUS_ICON_PATHS[state]);
}

export interface StatusFaviconController {
    /** 当前已应用的图标态（null=从未动过 favicon）。 */
    getAppliedState(): StatusFaviconState | null;
    /** 按记录状态贴图标；目标为原图标时等价 restore()。幂等：同态不重复写 DOM。 */
    applyStatus(status: string | null | undefined): void;
    /** 恢复站点原图标（未捕获到原图标或本就未动过时为无害空转）。 */
    restore(): void;
}

/**
 * 新建一个标签页生命周期内的图标控制器。
 * 创建即捕获当前 `link[rel*="icon"]` 作为原图标（页面尚无 icon link 时记 null，
 * 与遗留管线「No original favicon URL to restore」口径一致：不猜测、不强删站点图标）。
 */
export function createStatusFaviconController(): StatusFaviconController {
    const initialLink = document.querySelector<HTMLLinkElement>('link[rel*="icon"]');
    const originalUrl = initialLink?.href || null;
    let applied: StatusFaviconState | null = null;

    function restore(): void {
        if (applied === null || applied === 'original') return;
        if (!originalUrl) return; // 页面本来没有可恢复的 icon link：保持现状，不制造空图标
        setFavicon(originalUrl);
        applied = 'original';
    }

    return {
        getAppliedState: () => applied,
        applyStatus: (status) => {
            const target = statusFaviconStateFor(status);
            if (applied === target) return;
            if (target === 'original') {
                restore();
                return;
            }
            setFavicon(statusFaviconUrlFor(target));
            applied = target;
        },
        restore,
    };
}
