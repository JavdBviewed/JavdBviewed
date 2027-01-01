/**
 * @file detailEntryPanel.ts
 * @description 外部入口面板 installer（WP-B）：详情页「在线可看」源探测 + 外部搜索 + 字幕搜索入口
 *              挂 JavBus/MissAV；123AV 番号页另挂「FC2 弹窗」入口（P1-d，fc2Breaker 打开）。
 *              JavDB 侧由遗留 onlineAvailability/detailSearchPanel 链路承担，
 *              本 installer 不在 javdb 装配（assembleOn），老链路行为逐字不变。
 * @module apps/content/installers
 */
import { createDetailEntryPanelController } from '../../../features/detailEntryPanel';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export const detailEntryPanelInstaller: EnhancementInstaller = {
    id: 'detailEntryPanel',
    features: [
        { feature: '外部入口面板', sites: ['javbus', 'missav', '123av'], note: '详情在线可看探测+外部搜索+字幕搜索入口（G1 点击触发）；123AV 番号页另挂 FC2 弹窗入口；JavDB 侧由遗留 onlineAvailability/detailSearchPanel 链路承担' },
    ],
    gatedByDetailMaster: true,
    assembleOn: ['javbus', 'missav', '123av'],
    create(_ctx, settings) {
        const controller = createDetailEntryPanelController(settings);
        return {
            update: (page: SitePage) => controller.update(page),
            reconfigure: (next: ExtensionSettings) => { controller.configure(next); },
            dispose: () => controller.dispose(),
        };
    },
};
