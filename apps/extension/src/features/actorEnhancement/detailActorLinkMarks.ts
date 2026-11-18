/**
 * @file detailActorLinkMarks.ts
 * @description WP-C2 范围3（矩阵 #13）：非 JavDB 站详情页「演员名称增强」链接标记控制器。
 *   纯消费站点适配器已解析的 `snapshot.movies[0].actors` 字段（JavBus/MissAV 均已有 parse，
 *   禁碰 javbusDetail/missavDetail 的前提下零解析改动）：把库内状态（黑名单/收藏/订阅）
 *   标注到详情页演员链接上，口径复用 actorPenetration 的 resolveActorMarkFor + applyActorMarkToLink
 *   （与 JavDB 遗留 markActorsOnPage 同一套判定与配色）。
 *   库内身份键=站点前缀（`javbus:<starId>` / `missav:actresses/<slug>`），与 JavDB 裸数字 id 键空间不重叠：
 *   存量用户在两站看到的是零变化（无记录即无标记）；跨站身份归一口径待拍板。
 *   订阅态差异说明：applyActorMarkToLink 的 🔔 走 pendingSubBadges 暂存、依赖穿透行挂载时 flush；
 *   详情锚点不在穿透行内，本控制器对「仅订阅」态直接落徽章（同 class/文案），
 *   残留 pending 条目由 flushSubBadges 的 `badge.parentElement!==null` 分支自动清理，不会双挂。
 *   R1：本文件不含站点 DOM 选择器——演员链接宿主来自 bindings.movies[0].root 内泛型 a[href] 匹配。
 * @module features/actorEnhancement
 */
import type { SitePage } from '../siteSupport/domain/types';
import type { ActorIndexRecord } from '../../types';
import { resolveActorMarkFor } from '../listEnhancement/actorPenetration/actorMarks';
import { applyActorMarkToLink } from '../listEnhancement/actorPenetration/renderActorRow';

export interface DetailActorLinkMarksDeps {
    siteId: string;
    /** 每次更新前求值：详情主门 ∧ enableActorNameMarks 子开关（设置流热更）。 */
    isEnabled: () => boolean;
    getActorById: (id: string) => Promise<ActorIndexRecord | null | undefined>;
    getSubscribedActorIds: () => Promise<Set<string>>;
    logger?: (message: string, error?: unknown) => void;
}

export interface DetailActorLinkMarksController {
    update(page: SitePage): Promise<void>;
    dispose(): void;
}

/** 已处理锚点标记属性：值=当轮命中的 mark.status（未命中记 'none'），同值跳过保幂等。 */
const MARKED_ATTR = 'data-x-anm';

export function detailActorLinkMarksNamespacedId(siteId: string, externalId: string): string {
    return `${siteId}:${externalId}`;
}

export function createDetailActorLinkMarks(deps: DetailActorLinkMarksDeps): DetailActorLinkMarksController {
    const log = deps.logger ?? ((message, error) => console.debug(`[detailActorLinkMarks:${deps.siteId}] ${message}`, error ?? ''));
    let disposed = false;

    function subBadge(): HTMLSpanElement {
        const badge = document.createElement('span');
        badge.className = 'x-ap-actor-sub';
        badge.textContent = '🔔';
        badge.title = '已订阅';
        badge.setAttribute('aria-label', '已订阅');
        return badge;
    }

    async function update(page: SitePage): Promise<void> {
        if (disposed || !deps.isEnabled()) return;
        if (page.snapshot.kind !== 'detail') return;
        const entities = (page.snapshot.movies[0]?.actors?.value ?? []).filter(entity => entity.ref.kind === 'actor');
        if (entities.length === 0) return;
        const root = page.bindings.movies[0]?.root;
        if (!root) return;
        const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'));
        if (anchors.length === 0) return;
        let subscribed: Set<string>;
        try {
            subscribed = await deps.getSubscribedActorIds();
        } catch (error) {
            log('订阅集合读取失败，跳过本轮', error);
            return;
        }
        for (const entity of entities) {
            const name = entity.name?.trim();
            const url = entity.url;
            if (!name || !url) continue;
            const id = detailActorLinkMarksNamespacedId(deps.siteId, entity.ref.externalId);
            let mark;
            try {
                mark = await resolveActorMarkFor(id, { getActorById: deps.getActorById, subscribedActorIds: subscribed });
            } catch (error) {
                log(`演员 ${id} 标识解析失败`, error);
                continue;
            }
            for (const anchor of anchors) {
                if (anchor.href !== url) continue;
                const status = mark?.status ?? 'none';
                if (anchor.getAttribute(MARKED_ATTR) === status) continue;
                anchor.setAttribute(MARKED_ATTR, status);
                if (!mark) continue;
                if (anchor.nextElementSibling?.classList.contains('x-ap-actor-sub')) {
                    anchor.nextElementSibling.remove();
                }
                applyActorMarkToLink(anchor, mark);
                // 仅订阅态：详情锚点不在穿透行内，pendingSubBadges 无人 flush，这里直接落徽章
                if (mark.status === 'subscribed' && !anchor.nextElementSibling?.classList.contains('x-ap-actor-sub')) {
                    anchor.insertAdjacentElement('afterend', subBadge());
                }
            }
        }
    }

    return { update, dispose: () => { disposed = true; } };
}
