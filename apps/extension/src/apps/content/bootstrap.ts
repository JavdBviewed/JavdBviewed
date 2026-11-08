/**
 * @file bootstrap.ts
 * @description 先选择站点能力，再延迟加载页面业务
 * @module apps/content
 */
import { getSettings } from '../../utils/storage';
import { createContentBootstrap } from './contentBootstrapLifetime';

export function onExecute() {
    return createContentBootstrap({
        host: window,
        document,
        loadSettings: getSettings,
        startJavdb: async settings => {
            const { startJavdbContent } = await import('./javdbContent');
            await startJavdbContent(settings);
        },
        startEmby: async settings => {
            const { startEmbyContent } = await import('./embyContent');
            await startEmbyContent(settings);
        },
        startSite: async (settings, target) => {
            const { startSiteContent } = await import('./siteContent');
            startSiteContent(settings, target);
        },
        reportFailure: () => console.error('[JavDB Ext] Content initialization failed. Reload the page to retry.'),
    })();
}
