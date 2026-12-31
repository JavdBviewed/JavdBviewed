/**
 * @file installers/actorPageRemarks.ts
 * @description 演员备注 installer（JavBus）：演员页（/star/<id>）页头 + 详情页演员链接挂备注徽章。
 *   门控=videoEnhancement 主开关 ∧ enableActorRemarks 子开关（offByDefault）——与 JavDB 遗留
 *   runActorRemarksOnActorPage / runActorRemarksQuick 同一开关，不新增设置项；
 *   模式/TTL/超时沿用 videoEnhancement.actorRemarksMode / actorRemarksTTLDays / actorRemarksTaskTimeoutSeconds。
 *   备注查询以演员名为键（与 JavDB 侧同口径）；库内身份键 javbus:<starId> 只服务收藏/拉黑/订阅按钮，不参与备注。
 *   徽章与 actorPageActions 按钮（同页头宿主）、detailActorNameMarks 🔔（同锚点后）并存不遮挡，位置说明见 javbusMount.ts。
 * @module apps/content/installers
 */
import { actorExtraInfoService } from '../../../features/actorRemarks';
import { createActorRemarksJavbusMount } from '../../../features/actorRemarks/javbusMount';
import { isVideoEnhancementSubOn } from '../../../features/videoDetail/videoEnhancementGate';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export function isActorPageRemarksEnabled(settings: ExtensionSettings): boolean {
    return isVideoEnhancementSubOn(settings, 'enableActorRemarks');
}

export const actorPageRemarksInstaller: EnhancementInstaller = {
    id: 'actorPageRemarks',
    features: [
        {
            feature: '演员备注',
            sites: ['javbus'],
            note: 'JavBus 演员页（/star/<id>）页头与详情页演员链接挂备注徽章（年龄/身高/罩杯/引退，无字段时 Wiki/xslist 外链）；复用 JavDB 侧同一查询服务与节点构建器，门控=videoEnhancement 主开关 ∧ enableActorRemarks 子开关（offByDefault），不新增设置项；备注查询以演员名为键（库内身份键 javbus:<starId> 只服务收藏/拉黑/订阅按钮）；徽章与演员操作按钮、演员名称增强 🔔 并存不遮挡',
        },
    ],
    assembleOn: ['javbus'],
    create(ctx, settings) {
        let current = settings;
        const controller = createActorRemarksJavbusMount({
            siteId: ctx.siteId,
            isEnabled: () => isActorPageRemarksEnabled(current),
            getSettings: () => current,
            service: actorExtraInfoService,
        });
        return {
            update: (page: SitePage) => { controller.update(page); },
            reconfigure: (next: ExtensionSettings) => { current = next; },
            dispose: () => controller.dispose(),
        };
    },
};