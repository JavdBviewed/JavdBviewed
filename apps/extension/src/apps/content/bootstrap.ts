/**
 * @file bootstrap.ts
 * @description 先选择站点能力，再延迟加载页面业务
 * @module apps/content
 */
import { getSettings } from '../../utils/storage';
import { createContentBootstrap } from './contentBootstrapLifetime';
import { installCrosslineLogoutEvidence } from './crosslineLogoutEvidence';

export function onExecute() {
    // 退出取证必须在读配置与延迟加载站点分块之前挂上：用户在页面刚可用时就点「退出登录」
    // 是真实路径，晚装的监听会漏掉这次退出，24 小时抑制也就无从生效。
    installCrosslineLogoutEvidence();
    return createContentBootstrap({
        host: window,
        document,
        loadSettings: getSettings,
        startJavdb: async settings => {
            const { startJavdbContent } = await import('./javdbContent');
            // 来源资料使用共同适配层；旧站状态/媒体功能继续由原入口负责。
            try {
                const { startJavdbSourceContent } = await import('./javdbSourceContent');
                startJavdbSourceContent(settings);
            } catch { console.warn('[JavDB Ext] Source data could not be initialized.'); }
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
