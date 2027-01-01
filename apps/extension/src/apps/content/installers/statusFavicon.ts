/**
 * @file statusFavicon.ts
 * @description 「更换网页图标」新运行时 installer（JavBus/MissAV）：详情页按本机记录状态
 *              更换标签页 favicon（已看/想看/已浏览），离开详情或无记录时恢复站点原图标。
 *              与 JavDB 遗留 statusManager 管线共用 features/videoStatus/statusFavicon 映射与
 *              图标资源；开关门控走 shared/utils/basicParityGates 单一入口。
 *              复用 movieStatus 同一 SITE_MOVIE 消息管道读取状态，不触碰状态面板内部状态。
 * @module apps/content/installers
 */
import { createStatusFaviconController } from '../../../features/videoStatus/statusFavicon';
import { requestLocalMovie } from '../../../features/workMetadata/localMovieClient';
import { isStatusFaviconEnabled } from '../../../shared/utils/basicParityGates';
import { siteMovieKey } from '../../../shared/protocols/siteMovie';
import type { SiteMovieRef } from '../../../shared/protocols/siteMovie';
import type { EnhancementInstaller } from './types';

export const statusFaviconInstaller: EnhancementInstaller = {
    id: 'statusFavicon',
    features: [
        { feature: '更换网页图标', sites: ['javbus', 'missav'], note: '详情页标签图标跟随本机记录状态；JavDB 侧由遗留 statusManager 管线承担' },
    ],
    // 图标是只读回显，不依赖拓展状态控件所有权。
    gatedByStateControls: false,
    assembleOn: ['javbus', 'missav'],
    create(ctx, settings) {
        void ctx;
        let current = settings;
        const favicon = createStatusFaviconController();
        let detailRef: SiteMovieRef | null = null;
        let serial = 0;
        async function sync(): Promise<void> {
            const ref = detailRef;
            const token = ++serial;
            if (!ref || !isStatusFaviconEnabled(current)) {
                favicon.restore();
                return;
            }
            try {
                // 走批量读端点承载单 ref：GET 是状态面板专属管道，favicon 作为次级消费者
                // 复用卡片/列表同一 GET_MANY 语义（只读不建、无副作用），避免干扰面板的读取时序锁。
                const response = await requestLocalMovie({ type: 'SITE_MOVIE:GET_MANY', refs: [ref] });
                if (token !== serial) return;
                favicon.applyStatus(response.movies?.[0]?.status ?? null);
            } catch {
                // 读取失败不动图标；下一次页面更新或状态刷新（SITE_MOVIE:CHANGED→refresh）再试。
            }
        }
        return {
            update: (page) => {
                const movie = page.snapshot.kind === 'detail' ? page.snapshot.movies[0] : undefined;
                const nextRef: SiteMovieRef | null = movie && movie.ref.kind === 'movie'
                    ? { siteId: movie.ref.siteId, kind: 'movie', externalId: movie.ref.externalId }
                    : null;
                const same = (!nextRef && !detailRef)
                    || (!!nextRef && !!detailRef && siteMovieKey(nextRef) === siteMovieKey(detailRef));
                if (same) return;
                detailRef = nextRef;
                void sync();
            },
            // 状态回环（自动录入/手动标记）后重读一次，图标跟上最新记录。
            refresh: () => { void sync(); },
            reconfigure: (next) => {
                current = next;
                void sync();
            },
            dispose: () => {
                serial += 1;
                detailRef = null;
                favicon.restore();
                favicon.dispose();
            },
        };
    },
};
