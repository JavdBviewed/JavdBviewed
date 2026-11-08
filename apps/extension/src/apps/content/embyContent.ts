/**
 * @file embyContent.ts
 * @description 媒体服务器页独立启动与设置刷新，不装配目录站点业务
 * @module apps/content
 */
import type { ExtensionSettings } from '../../types';
import { STATE } from '../../features/contentState';
import { embyEnhancementManager } from '../../features/embyEnhancement/content';
import { getSettings } from '../../utils/storage';
import { selectContentRuntime } from './contentSiteRouting';
import { getPageInstanceId } from '../../platform/browser/pageContext';

export async function startEmbyContent(settings: ExtensionSettings): Promise<() => void> {
    let disposed = false;
    let pending = Promise.resolve();

    const onMessage = (message: { type?: string; settings?: Partial<ExtensionSettings> }): void => {
        if (message?.type !== 'settings-updated' || disposed) return;
        pending = pending.then(async () => {
            if (disposed) return;
            const loaded = await getSettings();
            if (disposed) return;
            const next = message.settings
                ? { ...loaded, ...message.settings, emby: { ...loaded.emby, ...message.settings.emby } }
                : loaded;
            STATE.settings = next;
            const target = selectContentRuntime(next, { url: window.location.href, document, pageInstanceId: getPageInstanceId() });
            if (target.kind !== 'emby') {
                embyEnhancementManager.destroy();
                return;
            }
            await embyEnhancementManager.refresh();
            if (disposed) embyEnhancementManager.destroy();
        }).catch(() => {
            console.error('[JavDB Ext] Media page settings refresh failed.');
        });
    };
    chrome.runtime.onMessage.addListener(onMessage);
    window.addEventListener('beforeunload', dispose, { once: true });
    STATE.settings = settings;
    // 先登记生命周期；初始化中的消息排在同一条队列，关闭后清理晚到的初始化结果。
    pending = embyEnhancementManager.initialize();
    try {
        await pending;
        if (disposed) embyEnhancementManager.destroy();
    } catch (error) {
        dispose();
        throw error;
    }
    return dispose;

    function dispose(): void {
        if (disposed) return;
        disposed = true;
        chrome.runtime.onMessage.removeListener(onMessage);
        window.removeEventListener('beforeunload', dispose);
        embyEnhancementManager.destroy();
    }
}
