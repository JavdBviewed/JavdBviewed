/**
 * @file installers/actorPageActions.ts
 * @description 演员操作按钮 installer（WP-C2 范围2 #25）：挂 JavBus 演员页；
 *   JavDB 侧由遗留 actorEnhancementManager 承担（账本在册），本 installer 不在 javdb 装配。
 *   门控=站点化 actorEnhancementGate（全局门 ∪ actorEnhancement.sites.javbus，默认关）
 *   ∧ 子开关 enableActionButtons（缺省开，站点位放行后与 JavDB 侧语义一致）。
 * @module apps/content/installers
 */
import { actorManager } from '../../../features/actors';
import { newWorksManager } from '../../../features/newWorks';
import { isActorEnhancementEnabledForSite } from '../../../features/actorEnhancement/actorEnhancementGate';
import { createActorPageActions } from '../../../features/actorEnhancement/actorPageActions';
import { showToast } from '../../../platform/browser/toast';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export function isActorPageActionsEnabled(settings: ExtensionSettings, siteId: string): boolean {
    if (!isActorEnhancementEnabledForSite(settings, siteId)) return false;
    const ae = settings.actorEnhancement as { enableActionButtons?: boolean } | undefined;
    return ae?.enableActionButtons !== false;
}

export const actorPageActionsInstaller: EnhancementInstaller = {
    id: 'actorPageActions',
    features: [
        {
            feature: '演员操作按钮',
            sites: ['javbus'],
            note: 'JavBus 演员页页头收藏/拉黑/订阅三按钮：走本地演员库与订阅管理（键带站点前缀 javbus:<starId>）；默认关闭（全局演员页增强门 ∧ 站点位显式开）；不接 JavDB 站点收藏端点（JavBus 无对应端点已证）、无扫描新作品（JavDB 后台任务语义）；按钮位按适配器页头宿主推断，待真机转正。JavDB 侧由遗留 actorEnhancementManager 承担',
        },
    ],
    assembleOn: ['javbus'],
    create(ctx, settings) {
        let current = settings;
        const controller = createActorPageActions({
            siteId: ctx.siteId,
            isEnabled: () => isActorPageActionsEnabled(current, ctx.siteId),
            library: actorManager,
            subscriptions: newWorksManager,
            notify: (message, kind) => { showToast(message, kind); },
        });
        return {
            update: (page: SitePage) => controller.update(page),
            reconfigure: (next: ExtensionSettings) => { current = next; },
            dispose: () => controller.dispose(),
        };
    },
};
