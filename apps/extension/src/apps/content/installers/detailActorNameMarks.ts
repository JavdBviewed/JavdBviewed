/**
 * @file installers/detailActorNameMarks.ts
 * @description 演员名称增强 installer（WP-C2 范围3 #13）：JavBus/MissAV 详情页演员链接标记。
 *   门控=详情主开关 ∧ videoEnhancement.enableActorNameMarks（与 JavDB 遗留 markActorsOnPage 同一子开关，
 *   onByDefault）；gatedByDetailMaster=true 交装配器统一拦详情主门。
 *   身份键=站点前缀（javbus:<starId> / missav:actresses|actors/<slug>），存量无对应库记录即零可见变化；
 *   与 JavDB 数字 id 的归一口径待拍板（见交付文档）。
 * @module apps/content/installers
 */
import { actorManager } from '../../../features/actors';
import { newWorksManager } from '../../../features/newWorks';
import { isVideoEnhancementSubOn } from '../../../features/videoDetail/videoEnhancementGate';
import { createDetailActorLinkMarks } from '../../../features/actorEnhancement/detailActorLinkMarks';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementInstaller } from './types';

export function isDetailActorNameMarksEnabled(settings: ExtensionSettings): boolean {
    return isVideoEnhancementSubOn(settings, 'enableActorNameMarks');
}

export const detailActorNameMarksInstaller: EnhancementInstaller = {
    id: 'detailActorNameMarks',
    features: [
        {
            feature: '演员名称增强',
            sites: ['javbus', 'missav'],
            note: '详情页演员链接按本地库状态标记（黑名单红/收藏绿/订阅🔔），消费两站详情适配器既有 actors 字段；身份键带站点前缀与 JavDB 数字 id 键空间不重叠，归一口径待拍板；订阅源=newWorksManager（#25 按钮写入）；JavDB 侧由遗留 pageHandler.markActorsOnPage 承担',
        },
    ],
    assembleOn: ['javbus', 'missav'],
    gatedByDetailMaster: true,
    create(ctx, settings) {
        let current = settings;
        const controller = createDetailActorLinkMarks({
            siteId: ctx.siteId,
            isEnabled: () => isDetailActorNameMarksEnabled(current),
            getActorById: (id: string) => actorManager.getActorById(id),
            getSubscribedActorIds: async () => {
                const subs = await newWorksManager.getSubscriptions();
                return new Set(subs.map(sub => sub.actorId));
            },
        });
        return {
            update: (page: SitePage) => { void controller.update(page); },
            reconfigure: (next: ExtensionSettings) => { current = next; },
            dispose: () => controller.dispose(),
        };
    },
};
