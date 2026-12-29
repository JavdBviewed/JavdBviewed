/**
 * @file siteContent.ts
 * @description 新站点页面会话的装配、变化与释放；增强控制器全部经 installers 注册表装配，主干不再逐个接线。
 * @module apps/content
 */
import { captureSourceActorPage } from '../../features/sourceSubscriptions';
import { createSitePageSession } from '../../features/siteSupport';
import type { ExtensionSettings } from '../../types';
import { getPageInstanceId } from '../../platform/browser/pageContext';
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry, selectContentRuntime, type SiteContentTarget } from './contentSiteRouting';
import { installContentConsoleSettingsBridge } from './consoleSettingsBridge';
import { createEnhancementRuntime } from './installers';
import { inlinePlayerEntryController } from '../../features/inlinePlayer';
import { installContentScreenshotBlur, updateContentScreenshotBlur } from './contentScreenshotBlurRuntime';

export function startSiteContent(settings: ExtensionSettings, target: SiteContentTarget, options: { stateControls?: boolean } = {}): () => void {
    if (target.page.snapshot.kind === 'unsupported') throw new Error('A content page is required to start the site runtime');
    // 站点域入口此前没装 console 代理（只有 javdbContent 装了），导致 JavBus/MissAV 上扩展自身的
    // 日志一条都不进日志中心，排查只能靠外部 CDP 探针；这里与 javdbContent 对齐。
    const disposeConsoleSettingsBridge = installContentConsoleSettingsBridge();
    const siteId = target.page.snapshot.context.siteId;
    const pageInstanceId = getPageInstanceId();
    let disposed = false;
    let lastUrl = '';
    let pending = Promise.resolve();
    let collectionRegistry = createContentSiteRegistry(settings);
    const enhancements = createEnhancementRuntime({
        siteId,
        pageInstanceId,
        stateControlsEnabled: options.stateControls !== false,
        getCollectionRegistry: () => collectionRegistry,
        refreshStatuses: () => refreshStatuses(),
        contentFilterProfile: target.page.snapshot.context.contentFilterProfile,
    }, settings);
    // 页内播放：JavBus/MissAV 入口不在 javdbContent 的首屏同步范围内，这里按设置补一次（幂等）；
    // MissAV 上 isJavdbHost 不命中，sync 只走释放分支，无副作用。
    inlinePlayerEntryController.sync(settings);
    let session = createSession(settings);
    // 设置消息带来的新值要跟着换：入口参数 `settings` 只是启动时的快照。
    let currentSettings: ExtensionSettings = settings;
    // 内容页截图模糊：这条入口此前没装过，所以 JavBus / MissAV 上配置开着也不糊（隐私功能静默不生效）。
    // 管哪几站由站点名册决定，这里不写站点名；站内换路由时（列表↔作品页）随 readCurrentPage 重算。
    installContentScreenshotBlur(currentSettings);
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
                enhancements.update(page);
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
        enhancements.update(target.page);
        navigationObserver.disconnect();
        // 站内换路由（例如从列表进作品页）要重算模糊范围：形态不同，要糊的元素不同。
        // 放在 disconnect 之后，避免自己写的类名反过来把页面观察器再点一次。
        installContentScreenshotBlur(currentSettings);
        if (target.page.snapshot.kind === 'unsupported' && target.page.snapshot.reason === 'missing-content') {
            navigationObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'src', 'class', 'id'] });
        }
    }

    function refreshStatuses(): void {
        enhancements.refresh();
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
            enhancements.reconfigure(next);
            inlinePlayerEntryController.sync(next);
            session = createSession(next);
            currentSettings = next;
            updateContentScreenshotBlur(currentSettings);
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
        enhancements.dispose();
        inlinePlayerEntryController.dispose();
        window.removeEventListener('beforeunload', dispose);
        chrome.runtime.onMessage.removeListener(onMessage);
        chrome.storage.onChanged.removeListener(onStorageChanged);
        navigationObserver.disconnect();
        disposeConsoleSettingsBridge();
        session.dispose();
    }
}
