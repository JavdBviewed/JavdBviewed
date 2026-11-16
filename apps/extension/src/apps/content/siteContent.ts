import { createActorSubscriptionController, captureSourceActorPage } from '../../features/sourceSubscriptions';
/**
 * @file siteContent.ts
 * @description 新站点页面会话的装配、变化与释放
 * @module apps/content
 */
import { createNativeMagnetController } from '../../features/magnets/ui/nativeMagnetController';
import { contentFilterManager } from '../../features/contentFilter';
import { applyJavbusSiteAdRemoval } from '../../features/siteAdRemoval';
import { normalizeMagnetSortMode } from '../../features/magnets/application/resultSort';
import type { ExtensionSettings } from '../../types';
import { createMovieStatusController, createMovieCardStatusController, createSourceMovieCaptureController, createCollectionFavoriteController } from '../../features/workMetadata';
import { createSitePageSession } from '../../features/siteSupport';
import { fetchCollectionDocument, waitForCollectionPage } from '../../platform/browser/collectionPageFetch';
import { getPageInstanceId } from '../../platform/browser/pageContext';
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry, selectContentRuntime, type SiteContentTarget } from './contentSiteRouting';

export function startSiteContent(settings: ExtensionSettings, target: SiteContentTarget, options: { stateControls?: boolean } = {}): () => void {
    if (target.page.snapshot.kind === 'unsupported') throw new Error('A content page is required to start the site runtime');
    const siteId = target.page.snapshot.context.siteId;
    const pageInstanceId = getPageInstanceId();
    let disposed = false;
    let lastUrl = '';
    let pending = Promise.resolve();
    const movieStatus = createMovieStatusController();
    const movieCards = createMovieCardStatusController({ ...settings.listEnhancement }, { ...settings.display });
    const actorSubscriptions = createActorSubscriptionController();
    const sourceMovies = createSourceMovieCaptureController();
    const nativeMagnets = createNativeMagnetController({ enabled: options.stateControls !== false && settings.userExperience.enableMagnetSearch, sortMode: normalizeMagnetSortMode(settings.magnetSearch?.sortMode) }, refreshStatuses);
    // JavBus 去广告与 JavDB 共用 siteAdRemoval.enabled 总开关；其余站点零 DOM 变更。
    let adRemovalDispose: (() => void) | undefined = siteId === 'javbus' ? applyJavbusSiteAdRemoval(settings.siteAdRemoval) : undefined;
    // 内容过滤按适配器声明面装配：仅显式声明 DOM 形态的站点进入引擎（JavDB 走老链路，此处不重复 initialize）。
    const contentFilterProfile = target.page.snapshot.context.contentFilterProfile;
    if (options.stateControls !== false && contentFilterProfile) {
        configureContentFilter(settings);
    }
    let collectionRegistry = createContentSiteRegistry(settings);
    const collectionFavorites = createCollectionFavoriteController(refreshStatuses, {
        resolve: url => collectionRegistry.resolve(url),
        waitForPage: waitForCollectionPage,
        readPage: async (url, signal) => {
            const parsed = new URL(url);
            const document = await fetchCollectionDocument(url, window.location.origin, signal);
            return collectionRegistry.parse({ url: parsed.href, document, pageInstanceId: crypto.randomUUID() });
        },
    });
    let session = createSession(settings);
    // 已识别内容页切路由时，DOM可能晚于URL到达；只在缺内容期间观察后续渲染。
    const navigationObserver = new MutationObserver(() => { if (!disposed) readCurrentPage(); });
    const timer = window.setInterval(refresh, 500);
    window.addEventListener('popstate', refresh);
    window.addEventListener('hashchange', refresh);
    window.addEventListener('focus', refreshStatuses);
    window.addEventListener('beforeunload', dispose, { once: true });
    chrome.runtime.onMessage.addListener(onMessage);
    chrome.storage.onChanged.addListener(onStorageChanged);
    try { refresh(); } catch (error) { dispose(); throw error; }
    return dispose;

    function createSession(current: ExtensionSettings) {
        collectionRegistry = createContentSiteRegistry(current);
        return createSitePageSession({
            registry: createContentSiteRegistry(current),
            // 正常详情页同步更新本地状态控件；站点资料仍由只读解析器提供。
            onPage: page => {
                if (disposed) return;
                // pushState不会发popstate；旧观察先到时立即切代，不能挂旧URL的新资料。
                if (lastUrl !== window.location.href) { readCurrentPage(); return; }
                target.page = page;
                if (options.stateControls !== false) { movieStatus.update(page); movieCards.update(page); collectionFavorites.update(page); actorSubscriptions.update(page); }
                sourceMovies.update(page);
                nativeMagnets.update(page);
            },
        });
    }

    function refresh(): void {
        const url = window.location.href;
        if (disposed || lastUrl === url) return;
        readCurrentPage();
    }

    function readCurrentPage(): void {
        const url = window.location.href;
        lastUrl = url;
        target.page = session.update({ url, document, pageInstanceId });
        if (options.stateControls !== false) { movieStatus.update(target.page); movieCards.update(target.page); collectionFavorites.update(target.page); actorSubscriptions.update(target.page); }
        sourceMovies.update(target.page);
        nativeMagnets.update(target.page);
        navigationObserver.disconnect();
        if (target.page.snapshot.kind === 'unsupported' && target.page.snapshot.reason === 'missing-content') {
            navigationObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'src', 'class', 'id'] });
        }
    }

    function configureContentFilter(current: ExtensionSettings): void {
        if (!current.userExperience.enableContentFilter) {
            // 用户开关关闭：撤销规则效果并断开观察（本页单例，不影响 JavDB 所在 tab）。
            contentFilterManager.destroy();
            return;
        }
        contentFilterManager.updateConfig({ siteProfile: contentFilterProfile, showFilteredCount: false });
        contentFilterManager.updateKeywordRules(current.contentFilter?.keywordRules ?? []);
        void contentFilterManager.initialize();
    }

    function refreshStatuses(): void {
        if (options.stateControls !== false) { movieStatus.refresh(); movieCards.refresh(); void actorSubscriptions.refresh(); }
    }
    function onStorageChanged(changes: Record<string, chrome.storage.StorageChange>, areaName: string): void {
        if (disposed || areaName !== 'local') return;
        if ([STORAGE_KEYS.EMBY_LIBRARY_STATE, STORAGE_KEYS.DRIVE115_LIBRARY_STATE, STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE, STORAGE_KEYS.MEDIA_WATCH_EVIDENCE, STORAGE_KEYS.MEDIA_DELETION_HISTORY, 'settings']
            .some(key => Object.hasOwn(changes, key))) refreshStatuses();
    }

    function onMessage(message: { type?: string; expectedUrl?: string; settings?: Partial<ExtensionSettings> }, sender?: chrome.runtime.MessageSender, sendResponse?: (response: unknown) => void): void {
        if (disposed) return;
        if (message?.type === 'SOURCE_SUBSCRIPTION:PAGE') {
            if (sender?.id !== chrome.runtime.id || sender.tab || message.expectedUrl !== window.location.href) { sendResponse?.({ success: false }); return; }
            try { readCurrentPage(); sendResponse?.({ success: true, page: captureSourceActorPage(target.page) }); }
            catch { sendResponse?.({ success: false }); }
            return;
        }
        if (message?.type === 'SITE_MOVIE:CHANGED') { refreshStatuses(); return; }
        if (message?.type !== 'settings-updated') return;
        pending = pending.then(async () => {
            if (disposed) return;
            const loaded = await getSettings();
            if (disposed) return;
            const next = message.settings ? { ...loaded, ...message.settings, routes: { ...loaded.routes, ...message.settings.routes } } : loaded;
            const match = createContentSiteRegistry(next).resolve(window.location.href);
            const selection = selectContentRuntime(next, { url: window.location.href, document, pageInstanceId });
            if ('snapshot' in match || match.adapter.siteId !== siteId || selection.kind === 'emby'
                || (selection.kind === 'unsupported' && selection.reason === 'ambiguous-origin')) {
                dispose();
                return;
            }
            session.dispose();
            collectionFavorites.dispose();
            movieCards.configure(next.listEnhancement, next.display);
            nativeMagnets.configure({ enabled: options.stateControls !== false && next.userExperience.enableMagnetSearch, sortMode: normalizeMagnetSortMode(next.magnetSearch?.sortMode) });
            if (contentFilterProfile) configureContentFilter(next);
            // 设置变更后重建 JavBus 去广告（总开关关闭时 dispose 撤样式并断观察）。
            adRemovalDispose?.();
            adRemovalDispose = siteId === 'javbus' ? applyJavbusSiteAdRemoval(next.siteAdRemoval) : undefined;
            session = createSession(next);
            lastUrl = '';
            refresh();
        }).catch(() => console.error('[JavDB Ext] Site page settings refresh failed.'));
    }

    function dispose(): void {
        if (disposed) return;
        disposed = true;
        window.clearInterval(timer);
        window.removeEventListener('popstate', refresh);
        window.removeEventListener('hashchange', refresh);
        window.removeEventListener('focus', refreshStatuses);
        movieStatus.dispose();
        movieCards.dispose();
        sourceMovies.dispose();
        nativeMagnets.dispose();
        adRemovalDispose?.();
        adRemovalDispose = undefined;
        collectionFavorites.dispose();
        actorSubscriptions.dispose();
        window.removeEventListener('beforeunload', dispose);
        chrome.runtime.onMessage.removeListener(onMessage);
        chrome.storage.onChanged.removeListener(onStorageChanged);
        navigationObserver.disconnect();
        session.dispose();
    }
}
