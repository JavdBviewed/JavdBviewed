/**
 * @file siteContent.ts
 * @description 新站点只读页面会话的装配、变化与释放
 * @module apps/content
 */
import type { ExtensionSettings } from '../../types';
import { createSitePageSession } from '../../features/siteSupport';
import { getPageInstanceId } from '../../platform/browser/pageContext';
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry, selectContentRuntime, type SiteContentTarget } from './contentSiteRouting';

export function startSiteContent(settings: ExtensionSettings, target: SiteContentTarget): () => void {
    if (target.page.snapshot.kind === 'unsupported') throw new Error('A content page is required to start the site runtime');
    const siteId = target.page.snapshot.context.siteId;
    const pageInstanceId = getPageInstanceId();
    let disposed = false;
    let lastUrl = '';
    let pending = Promise.resolve();
    let session = createSession(settings);
    // 已识别内容页切路由时，DOM可能晚于URL到达；只在缺内容期间观察后续渲染。
    const navigationObserver = new MutationObserver(() => { if (!disposed) readCurrentPage(); });
    const timer = window.setInterval(refresh, 500);
    window.addEventListener('popstate', refresh);
    window.addEventListener('hashchange', refresh);
    window.addEventListener('beforeunload', dispose, { once: true });
    chrome.runtime.onMessage.addListener(onMessage);
    try { refresh(); } catch (error) { dispose(); throw error; }
    return dispose;

    function createSession(current: ExtensionSettings) {
        return createSitePageSession({
            registry: createContentSiteRegistry(current),
            // 这里只保留本页内存快照；身份写桥和共享界面由后续消费者接入。
            onPage: page => {
                if (disposed) return;
                // pushState不会发popstate；旧观察先到时立即切代，不能挂旧URL的新资料。
                if (lastUrl !== window.location.href) { readCurrentPage(); return; }
                target.page = page;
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
        navigationObserver.disconnect();
        if (target.page.snapshot.kind === 'unsupported' && target.page.snapshot.reason === 'missing-content') {
            navigationObserver.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'src', 'class', 'id'] });
        }
    }

    function onMessage(message: { type?: string; settings?: Partial<ExtensionSettings> }): void {
        if (message?.type !== 'settings-updated' || disposed) return;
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
        window.removeEventListener('beforeunload', dispose);
        chrome.runtime.onMessage.removeListener(onMessage);
        navigationObserver.disconnect();
        session.dispose();
    }
}
