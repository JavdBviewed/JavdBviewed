/**
 * @file index.ts
 * @description 站点增强 installer 注册表：现有九个控制器逐一登记，siteContent 主干只遍历本表装配。
 *              新增增强=本表加一项（或新建 installer 文件后在此导出），生命周期即自动接管。
 *              未在 ENHANCEMENT_LIFECYCLE_ORDER 中登记的新 id：按其 gatedByStateControls 追加到
 *              gated/plain 更新尾；句柄带 refresh/reconfigure 则同样追加；dispose 恒包含全部句柄。
 * @module apps/content/installers
 */
import { createActorSubscriptionController } from '../../../features/sourceSubscriptions';
import { actorPageActionsInstaller } from './actorPageActions';
import { detailActorNameMarksInstaller } from './detailActorNameMarks';
import { contentFilterManager } from '../../../features/contentFilter';
import { detailEntryPanelInstaller } from './detailEntryPanel';
import { detailAnchorsInstaller } from './detailAnchors';
import { titleTranslationInstaller } from './titleTranslation';
import { createSiteCardActorPenetration } from '../../../features/listEnhancement/actorPenetration/siteCardActorPenetration';
import { getMovieCardActorFilter } from '../../../features/workMetadata/content/movieCardActorFilter';
import { isSiteCardActorPenetrationEnabled } from '../../../features/listEnhancement/domain/config';
import { normalizeMagnetSortMode } from '../../../features/magnets/application/resultSort';
import { createNativeMagnetController } from '../../../features/magnets/ui/nativeMagnetController';
import { applyJavbusSiteAdRemoval, applyMissavSiteAdRemoval } from '../../../features/siteAdRemoval';
import { statusFaviconInstaller } from './statusFavicon';
import { isVisitRecordingDetailEnabled, isVisitRecordingEnabled } from '../../../shared/utils/basicParityGates';
import { isActorSubscriptionPanelEnabled, isFavoriteImportPanelEnabled, isRightClickBackgroundEnabled, isSourceInfoPanelEnabled } from '../../../shared/utils/builtinPromoteGates';
import { createScrollPagingConsumer } from '../../../features/listEnhancement/application/listScrollPagingConsumer';
import { createListClickBehaviorController } from '../../../features/listEnhancement/ui/listClickBehavior';
import { createListPreviewBehaviorController } from '../../../features/listEnhancement/ui/listPreviewBehavior';
import { log } from '../../../features/contentState';
import { showToast } from '../../../platform/browser/toast';
import { createContentSiteRegistry } from '../../shared/siteRegistry';
import {
    createCollectionFavoriteController,
    createMovieCardStatusController,
    createMovieStatusController,
    createSourceMovieCaptureController,
} from '../../../features/workMetadata';
import { fetchCollectionDocument, waitForCollectionPage } from '../../../platform/browser/collectionPageFetch';
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { ContentSiteId, EnhancementHandle, EnhancementInstaller, InstallerContext } from './types';
import { CONTENT_SITE_IDS } from './types';

export { CONTENT_SITE_IDS } from './types';
export type { ContentSiteId, EnhancementHandle, EnhancementInstaller, InstallerContext, InstallerFeatureDeclaration } from './types';

export const ENHANCEMENT_INSTALLERS: readonly EnhancementInstaller[] = [
    {
        id: 'movieStatus',
        features: [
            { feature: '访问录入番号库', sites: ['javbus', 'missav'], note: '进入详情即录入由适配器 autoRecordViewedOnDetail 能力位声明、开关门控；JavDB 侧由遗留详情入库管线承担' },
        ],
        create(ctx, settings) {
            let current = settings;
            // 本页状态写成功（回包 statusUpdated，方案 B）后刷新本页依赖状态的外观：favicon 由 statusFavicon.refresh 跟进。
            const controller = createMovieStatusController({
                isAutoRecordViewedEnabled: () => isVisitRecordingDetailEnabled(current),
                onStatusUpdated: () => ctx.refreshStatuses(),
            });
            return {
                update: page => controller.update(page),
                refresh: () => controller.refresh(),
                reconfigure: (next: ExtensionSettings) => { current = next; },
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'movieCards',
        features: [
            { feature: '快捷操作', sites: ['javbus', 'missav'], note: '列表卡已看/想看/收藏按钮；JavDB 侧由遗留列表增强管线承担' },
            { feature: '内容过滤', sites: ['javbus', 'missav'], note: '列表卡状态行/关键词过滤引擎；JavDB 侧由遗留内容过滤管线承担' },
        ],
        create(ctx, settings) {
            // WP-2：演员判定数据就绪（库/订阅异步载入或解析结果更新）后触发复核，重走状态重读重算隐藏。
            const actorFilter = getMovieCardActorFilter(ctx.siteId);
            const offActorChange = actorFilter.onChange(() => ctx.refreshStatuses());
            const controller = createMovieCardStatusController({ ...settings.listEnhancement }, { ...settings.display }, {
                hasActive: config => actorFilter.hasActive(config),
                reasons: (ref, config) => actorFilter.reasons(ref, config),
            });
            return {
                update: page => controller.update(page),
                refresh: () => controller.refresh(),
                reconfigure: (next: ExtensionSettings) => { controller.configure(next.listEnhancement, next.display); },
                dispose: () => { offActorChange(); controller.dispose(); },
            };
        },
    },
    {
        id: 'actorSubscriptions',
        features: [
            { feature: '演员订阅入口', sites: ['javbus', 'missav'], note: '演员详情页 shadow DOM 订阅面板（添加/取消订阅）；内置升格 2026-11-19 门控 enableActorSubscriptionPanel' },
        ],
        create(ctx, settings) {
            void ctx;
            let current = settings;
            const controller = createActorSubscriptionController();
            // 内置升格 2026-11-19：「演员订阅入口」门控。关=不装配面板，并释放本页已装配的面板。
            const enabled = () => isActorSubscriptionPanelEnabled(current);
            return {
                update: page => {
                    if (!enabled()) {
                        controller.dispose();
                        return;
                    }
                    controller.update(page);
                },
                refresh: () => {
                    if (!enabled()) return;
                    controller.refresh();
                },
                reconfigure: (next: ExtensionSettings) => {
                    current = next;
                    if (!enabled()) controller.dispose();
                },
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'sourceMovies',
        features: [
            { feature: '来源资料面板', sites: [...CONTENT_SITE_IDS], note: '详情页「来源资料」折叠面板+番号采集；JavDB 经 javdbSourceContent 全量装配（stateControls:false），门控 enableSourceInfoPanel ×「访问录入番号库」主开关 enableVisitRecording' },
        ],
        gatedByStateControls: false,
        create(ctx, settings) {
            void ctx;
            let current = settings;
            const controller = createSourceMovieCaptureController();
            // 内置升格 2026-11-19：「来源资料面板」门控。关=不注入面板且不采集，并释放已注入面板。
            // G2.4 修复：「访问录入番号库」主开关=管住一切访问即录入（状态行/来源资料/heads），关闭后 capture 亦须停止；
            // 与面板同收口点=「关了就什么都不录」，不动后台 router（避免面板误报保存失败、误伤备份恢复等主动写入）。
            const enabled = () => isSourceInfoPanelEnabled(current) && isVisitRecordingEnabled(current);
            return {
                update: page => {
                    if (!enabled()) {
                        controller.dispose();
                        return;
                    }
                    controller.update(page);
                },
                reconfigure: (next: ExtensionSettings) => {
                    current = next;
                    if (!enabled()) controller.dispose();
                },
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'nativeMagnets',
        features: [
            { feature: '磁力资源搜索', sites: ['javbus'], note: '详情页原生磁链工具；装配覆盖三站但生效由适配器 nativeMagnets 绑定决定，JavDB 侧由遗留磁贴搜索管线承担' },
        ],
        gatedByStateControls: false,
        create(ctx, settings) {
            const controller = createNativeMagnetController({
                enabled: ctx.stateControlsEnabled && settings.userExperience.enableMagnetSearch,
                sortMode: normalizeMagnetSortMode(settings.magnetSearch?.sortMode),
            }, () => ctx.refreshStatuses());
            return {
                update: page => controller.update(page),
                reconfigure: (next: ExtensionSettings, inner: InstallerContext) => {
                    controller.configure({ enabled: inner.stateControlsEnabled && next.userExperience.enableMagnetSearch, sortMode: normalizeMagnetSortMode(next.magnetSearch?.sortMode) });
                },
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'siteAdRemoval',
        features: [
            { feature: '去除原站广告', sites: ['javbus'], note: 'JavBus 暗色遮罩广告移除；JavDB 侧由遗留 applySiteAdRemoval 承担' },
        ],
        gatedByStateControls: false,
        assembleOn: ['javbus'],
        create(ctx, settings) {
            void ctx;
            let disposeRemoval = applyJavbusSiteAdRemoval(settings.siteAdRemoval);
            return {
                update: (_page: SitePage) => {},
                reconfigure: (next: ExtensionSettings) => {
                    // 设置变更后重建（总开关关闭时 dispose 撤样式并断观察）。
                    disposeRemoval();
                    disposeRemoval = applyJavbusSiteAdRemoval(next.siteAdRemoval);
                },
                dispose: () => { disposeRemoval(); },
            };
        },
    },
    {
        id: 'contentFilter',
        features: [
            { feature: '内容过滤', sites: ['javbus'], note: '关键词过滤引擎（按适配器声明面装配）；状态行经列表卡过滤引擎；JavDB 侧由遗留内容过滤管线承担' },
        ],
        gatedByStateControls: false,
        create(ctx, settings) {
            const profile = ctx.contentFilterProfile;
            // 原装配闸：stateControls 不为 false 且站点有过滤声明面（JavDB 老链路/MissAV 无声明均不进引擎）。
            if (!ctx.stateControlsEnabled || !profile) {
                return { update: (_page: SitePage) => {}, dispose: () => {} };
            }
            const apply = (current: ExtensionSettings) => {
                if (!current.userExperience.enableContentFilter) {
                    // 用户开关关闭：撤销规则效果并断开观察（本页单例，不影响 JavDB 所在 tab）。
                    contentFilterManager.destroy();
                    return;
                }
                contentFilterManager.updateConfig({ siteProfile: profile, showFilteredCount: false });
                contentFilterManager.updateKeywordRules(current.contentFilter?.keywordRules ?? []);
                void contentFilterManager.initialize();
            };
            apply(settings);
            return {
                update: (_page: SitePage) => {},
                reconfigure: (next: ExtensionSettings) => apply(next),
                // 原主干未在释放时销毁引擎（页面生命周期内单例），这条保持一致；
                // 但引擎的分批初始化会跨多个让出点，页面释放后必须停下，否则会在
                // 已判定「不装配」的页面上重挂 MutationObserver 并继续改 DOM。
                dispose: () => { contentFilterManager.cancelInitialization(); },
            };
        },
    },
    {
        id: 'collectionFavorites',
        features: [
            { feature: '原站收藏导入面板', sites: ['javbus', 'missav'], note: '收藏/清单页「导入原站收藏」面板；内置升格 2026-11-19 门控 enableFavoriteImportPanel' },
        ],
        create(ctx, settings) {
            let current = settings;
            const controller = createCollectionFavoriteController(() => ctx.refreshStatuses(), {
                resolve: url => ctx.getCollectionRegistry().resolve(url),
                waitForPage: waitForCollectionPage,
                readPage: async (url, signal) => {
                    const parsed = new URL(url);
                    const document = await fetchCollectionDocument(url, window.location.origin, signal);
                    return ctx.getCollectionRegistry().parse({ url: parsed.href, document, pageInstanceId: crypto.randomUUID() });
                },
            });
            // 内置升格 2026-11-19：「原站收藏导入面板」门控。关=释放且不重建。
            const enabled = () => isFavoriteImportPanelEnabled(current);
            return {
                update: page => {
                    if (!enabled()) {
                        controller.dispose();
                        return;
                    }
                    controller.update(page);
                },
                // 原语义：设置变更即释放导入面板，后续页面更新时懒重建（门控关闭时 update 不再重建）。
                reconfigure: (next: ExtensionSettings) => {
                    current = next;
                    controller.dispose();
                },
                dispose: () => controller.dispose(),
            };
        },
    },
    detailEntryPanelInstaller,
    {
        id: 'listClickBehavior',
        features: [
            { feature: '点击增强', sites: ['javbus', 'missav'], note: '列表卡链接左键统一跳转+右键后台打开（受右键开关约束）；FC2 弹窗语义保留 JavDB 遗留链路' },
            { feature: '右键后台开新标签', sites: ['javbus', 'missav'], note: '本控制器右键消费维度独立上卡；JavDB 侧遗留链路经 javdbContent 读同名门控（内置升格 2026-11-19）' },
        ],
        assembleOn: ['javbus', 'missav'],
        create(ctx, settings) {
            void ctx;
            const controller = createListClickBehaviorController({
                document: window.document,
                navigateTo: url => { window.location.href = url; },
                sendRuntimeMessage: message => chrome.runtime.sendMessage(message),
                openWindow: url => { window.open(url, '_blank'); },
                showToast,
            });
            controller.reconfigure({ ...(settings.listEnhancement || {}), enableRightClickBackground: isRightClickBackgroundEnabled(settings) });
            return {
                update: page => controller.update(page),
                // 内置升格 2026-11-19：「右键后台开新标签」门控归一化——缺键按 !==false 语义写 true，
                // 修复裸传 settings.listEnhancement 时缺键 falsy=关 的偏差（D8）。
                reconfigure: (next: ExtensionSettings) => controller.reconfigure({ ...(next.listEnhancement || {}), enableRightClickBackground: isRightClickBackgroundEnabled(next) }),
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'listPreview',
        features: [
            { feature: '视频预览', sites: ['javbus'], note: '悬停站点封面宿主按番号解析第三方可见源；播放中音量联动仍 JavDB 独有，MissAV 用原生预览不做' },
        ],
        assembleOn: ['javbus'],
        create(ctx, settings) {
            void ctx;
            const controller = createListPreviewBehaviorController({
                document: window.document,
                window,
                runtimeSendMessage: message => chrome.runtime.sendMessage(message) as Promise<any>,
            });
            controller.reconfigure(settings.listEnhancement);
            return {
                update: page => controller.update(page),
                reconfigure: (next: ExtensionSettings) => controller.reconfigure(next.listEnhancement),
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'listScrollPaging',
        features: [
            { feature: '启用滚动翻页', sites: ['javbus'], note: 'spike：消费 a#next 绑定抓取下一页去重追加，重排经 SITE_LIST:REFLOW 走站点原生 masonry；不改地址栏、无加载指示器' },
        ],
        assembleOn: ['javbus'],
        create(ctx, settings) {
            let currentSettings = settings;
            let current = settings.listEnhancement.enableScrollPaging;
            const controller = createScrollPagingConsumer({
                document: window.document,
                window,
                fetchText: async url => {
                    const response = await fetch(url);
                    return { html: await response.text(), status: response.status };
                },
                parseDocument: (url, documentRef) =>
                    createContentSiteRegistry(currentSettings).parse({ url, document: documentRef, pageInstanceId: `${ctx.pageInstanceId}-scroll` }),
                sendRuntimeMessage: message => chrome.runtime.sendMessage(message),
                logger: (...args) => log(...args),
            });
            controller.setActive(current);
            return {
                update: page => controller.update(page),
                reconfigure: (next: ExtensionSettings) => {
                    currentSettings = next;
                    const enabled = next.listEnhancement.enableScrollPaging;
                    if (enabled !== current) {
                        current = enabled;
                        controller.setActive(enabled);
                    }
                },
                dispose: () => controller.dispose(),
            };
        },
    },
    {
        id: 'missavAdRemoval',
        features: [
            { feature: '去除原站广告', sites: ['missav'], note: 'MissAV widget iframe 清理 + 可配置域名清单（域级 DNR 拦截在后台侧）；JavDB 遗留/JavBus 清单各自独立' },
        ],
        gatedByStateControls: false,
        assembleOn: ['missav'],
        create(ctx, settings) {
            void ctx;
            let disposeRemoval = applyMissavSiteAdRemoval(settings.siteAdRemoval);
            return {
                update: (_page: SitePage) => {},
                reconfigure: (next: ExtensionSettings) => {
                    // 设置（含域名清单）变更后重建；总开关关闭时 dispose 撤样式并断观察。
                    disposeRemoval();
                    disposeRemoval = applyMissavSiteAdRemoval(next.siteAdRemoval);
                },
                dispose: () => { disposeRemoval(); },
            };
        },
    },
    {
        id: 'siteCardActors',
        features: [
            {
                feature: '演员穿透',
                sites: ['missav', 'javbus'],
                note: 'MissAV/JavBus 列表/收藏/演员页卡片的女演员行：详情抓取交适配器解析、缓存 7 天（键带站点前缀防跨站串号）；默认关闭（需站点位显式启用）。JavBus 半边复用同一链路：演员身份=裸 star id（无男优命名空间，全量保留），行位按推断实现（JavBus 卡无日期 class 时回落卡片末尾），待真机转正。JavDB 侧由遗留列表增强管线承担',
            },
        ],
        assembleOn: ['missav', 'javbus'],
        create(ctx, settings) {
            let current = settings;
            const actorFilter = getMovieCardActorFilter(ctx.siteId);
            const controller = createSiteCardActorPenetration({
                siteId: ctx.siteId,
                pageInstanceId: ctx.pageInstanceId,
                isEnabled: () => isSiteCardActorPenetrationEnabled(current.listEnhancement, ctx.siteId),
                getRegistry: () => ctx.getCollectionRegistry(),
                // WP-2：解析结果（含解析成功但无女演员的空数组）接入列表卡演员判定层；失败路径不通报。
                onActorsResolved: (key, actors) => { actorFilter.noteActors(key, actors); },
            });
            return {
                update: page => controller.update(page),
                reconfigure: (next: ExtensionSettings) => {
                    const wasEnabled = isSiteCardActorPenetrationEnabled(current.listEnhancement, ctx.siteId);
                    current = next;
                    // 站点位关闭：丢弃在途请求；已渲染行随下次页面重读自然消失（不做跨站行清理，避免误删遗留管线产物）。
                    if (wasEnabled && !isSiteCardActorPenetrationEnabled(next.listEnhancement, ctx.siteId)) { controller.reset(); actorFilter.reset(); }
                },
                dispose: () => { actorFilter.reset(); controller.dispose(); },
            };
        },
    },
    actorPageActionsInstaller,
    detailActorNameMarksInstaller,
    detailAnchorsInstaller,
    titleTranslationInstaller,
    statusFaviconInstaller,
];

/** 既有八控制器的精确生命周期顺序（行为零变化硬闸）；未登记的新 id 按注册表注释规则追加。 */
export const ENHANCEMENT_LIFECYCLE_ORDER = {
    gatedUpdate: ['movieStatus', 'movieCards', 'collectionFavorites', 'actorSubscriptions'],
    plainUpdate: ['sourceMovies', 'nativeMagnets'],
    refresh: ['movieStatus', 'movieCards', 'actorSubscriptions'],
    reconfigure: ['collectionFavorites', 'movieCards', 'nativeMagnets', 'contentFilter', 'siteAdRemoval'],
    // contentFilter 排在末尾：引擎本体仍是页面生命周期单例（不销毁、不撤销已完成的装配），
    // 释放时只作废「在途初始化」——分批初始化跨多个让出点，不拦的话会在已释放的页面上
    // 继续改 DOM 并留下一枚让出点计时器（见 2026-11-25 工单）。
    dispose: ['movieStatus', 'movieCards', 'sourceMovies', 'nativeMagnets', 'siteAdRemoval', 'collectionFavorites', 'actorSubscriptions', 'contentFilter'],
} as const;

export interface EnhancementRuntime {
    update(page: SitePage): void;
    refresh(): void;
    reconfigure(next: ExtensionSettings): void;
    dispose(): void;
}

/** 按注册表装配全部句柄并生成生命周期调用序；站点不符 assembleOn 的 installer 不创建句柄。 */
export function createEnhancementRuntime(ctx: InstallerContext, settings: ExtensionSettings): EnhancementRuntime {
    const installerById = new Map<string, EnhancementInstaller>(ENHANCEMENT_INSTALLERS.map(installer => [installer.id, installer]));
    const handles = new Map<string, EnhancementHandle>();
    for (const installer of ENHANCEMENT_INSTALLERS) {
        if (installer.assembleOn && !installer.assembleOn.includes(ctx.siteId as ContentSiteId)) continue;
        handles.set(installer.id, installer.create(ctx, settings));
    }
    const listed = new Set<string>(Object.values(ENHANCEMENT_LIFECYCLE_ORDER).flat());
    const unlisted = [...handles.keys()].filter(id => !listed.has(id));
    const orderFor = (list: readonly string[], extra: (handle: EnhancementHandle, id: string) => boolean = () => true): EnhancementHandle[] => {
        const ordered: EnhancementHandle[] = [];
        for (const id of list) { const handle = handles.get(id); if (handle) ordered.push(handle); }
        for (const id of unlisted) { const handle = handles.get(id)!; if (extra(handle, id)) ordered.push(handle); }
        return ordered;
    };
    const isGated = (id: string) => installerById.get(id)?.gatedByStateControls !== false;
    const gatedList = [...ENHANCEMENT_LIFECYCLE_ORDER.gatedUpdate.map(id => handles.get(id)!).filter(Boolean), ...unlisted.filter(isGated).map(id => handles.get(id)!)];
    const plainList = [...ENHANCEMENT_LIFECYCLE_ORDER.plainUpdate.map(id => handles.get(id)!).filter(Boolean), ...unlisted.filter(id => !isGated(id)).map(id => handles.get(id)!)];
    const refreshList = orderFor(ENHANCEMENT_LIFECYCLE_ORDER.refresh, handle => typeof handle.refresh === 'function');
    const reconfigureList = orderFor(ENHANCEMENT_LIFECYCLE_ORDER.reconfigure, handle => typeof handle.reconfigure === 'function');
    const disposeList = orderFor(ENHANCEMENT_LIFECYCLE_ORDER.dispose);
    return {
        update(page) {
            if (ctx.stateControlsEnabled) for (const handle of gatedList) handle.update(page);
            for (const handle of plainList) handle.update(page);
        },
        refresh() {
            if (!ctx.stateControlsEnabled) return;
            for (const handle of refreshList) void handle.refresh?.();
        },
        reconfigure(next) {
            for (const handle of reconfigureList) handle.reconfigure?.(next, ctx);
        },
        dispose() {
            for (const handle of disposeList) handle.dispose();
        },
    };
}
