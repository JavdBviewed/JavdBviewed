/**
 * @file installers/reviewUnlockJavbus.ts
 * @description 评论解锁 installer（JavBus）：详情页原生无评论区，挂载「评论」解锁面板，
 *   点击后以 ReviewBreakerService（JAV-JHS 同源 API）取全量评论渲染。
 *   门控=videoEnhancement 主开关 ∧ enableReviewBreaker 子开关——与 JavDB 侧
 *   runReviewBreaker 同一开关，不新增设置项；JavDB 链路（videoDetail/enhancer.ts）不动。
 * @module apps/content/installers
 */
import { createReviewUnlockJavbusMount } from '../../../features/reviewUnlock/javbusMount';
import { isVideoEnhancementSubOn } from '../../../features/videoDetail/videoEnhancementGate';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export function isReviewUnlockJavbusEnabled(settings: ExtensionSettings): boolean {
    return isVideoEnhancementSubOn(settings, 'enableReviewBreaker');
}

export const reviewUnlockJavbusInstaller: EnhancementInstaller = {
    id: 'reviewUnlockJavbus',
    features: [
        {
            feature: '评论区增强',
            sites: ['javbus'],
            note: 'JavBus 详情页挂「评论」解锁面板：点击以 ReviewBreakerService 取全量评论渲染（作者/评分/日期/点赞），失败保留重试；门控=videoEnhancement 主开关 ∧ enableReviewBreaker 子开关（与 JavDB 侧同一开关），不新增设置项',
        },
    ],
    assembleOn: ['javbus'],
    create(_ctx, settings) {
        let current = settings;
        const controller = createReviewUnlockJavbusMount({
            isEnabled: () => isReviewUnlockJavbusEnabled(current),
        });
        return {
            update: (page: SitePage) => { controller.update(page); },
            reconfigure: (next: ExtensionSettings) => { current = next; },
            dispose: () => controller.dispose(),
        };
    },
};