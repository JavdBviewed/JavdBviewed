/**
 * @file detailStateButtons.ts
 * @description 详情页快捷按钮四状态 installer（设计稿 F8）：JavBus/JAVLibrary/AVMOO 详情
 *              标题行之后挂「屏蔽 / 收藏 / 已下载 / 已看」四枚胶囊按钮。
 *              宿主锚点取适配器 bindings 的 badgeHost（标题行宿主），无绑定页时 DOM 兜底
 *              （选择器表见 features/videoDetail/stateButtons.ts）；三站标题宿主同构，
 *              故一并装配。JavDB 详情走遗留链路（javdbContent → pageHandler，
 *              favoriteRating 同宿主区域），不在本 installer 装配面内。
 *              门控与「影片页收藏与评分」共用子开关 videoEnhancement.enableVideoFavoriteRating
 *              （四状态含收藏、同挂标题行区域，设置卡同名），主开关关闭一并压制。
 * @module apps/content/installers
 */
import { createDetailStateButtonsController } from '../../../features/videoDetail/stateButtons';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export const detailStateButtonsInstaller: EnhancementInstaller = {
    id: 'detailStateButtons',
    features: [
        { feature: '影片页收藏与评分', sites: ['javbus', 'javlibrary', 'avmoo'], note: '详情标题行后四状态快捷按钮（屏蔽/收藏/已下载/已看）；与收藏评分共用子开关 enableVideoFavoriteRating；JavDB 侧由遗留详情链路（favoriteRating 同宿主）承担' },
    ],
    gatedByDetailMaster: true,
    assembleOn: ['javbus', 'javlibrary', 'avmoo'],
    create(ctx, settings) {
        const controller = createDetailStateButtonsController({ siteId: ctx.siteId, settings });
        return {
            update: (page: SitePage) => controller.update(page),
            reconfigure: (next: ExtensionSettings) => { controller.configure(next); },
            dispose: () => controller.dispose(),
        };
    },
};