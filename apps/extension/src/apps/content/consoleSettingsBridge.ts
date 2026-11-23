/**
 * @file consoleSettingsBridge.ts
 * @description consoleSettingsBridge
 * @module apps/content
 */
import { getSettings } from '../../utils/storage';
import { installConsoleProxy } from '../../platform/logging/consoleProxy';
import {
    getActiveManagedTaskIds,
    installTaskHeartbeatReporter,
    installTaskVisibilityReporter,
} from '../../platform/tasks';

async function applyConsoleSettingsFromStorage(): Promise<void> {
    try {
        const settings = await getSettings();
        const logging: any = settings.logging || {};
        const ctrl: any = (window as any).__JDB_CONSOLE__;
        if (!ctrl) return;
        if (logging.consoleLevel) ctrl.setLevel(logging.consoleLevel);
        if (logging.consoleFormat) {
            ctrl.setFormat({
                showTimestamp: logging.consoleFormat.showTimestamp ?? true,
                showSource: logging.consoleFormat.showSource ?? true,
                color: logging.consoleFormat.color ?? true,
                timeZone: logging.consoleFormat.timeZone || 'Asia/Shanghai',
            });
        }

        const modules = logging.logModules || logging.consoleCategories || {};
        const cfg = ctrl.getConfig();
        const allKeys = Object.keys(cfg?.categories || {});
        for (const key of allKeys) {
            const flag = modules[key];
            if (flag === false) ctrl.disable(key);
            else if (flag === true) ctrl.enable(key);
        }
    } catch (e) {
        console.warn('[ConsoleProxy] Failed to apply settings in CS:', e);
    }
}

export function installContentConsoleSettingsBridge(): () => void {
    // 展示阈值与入库阈值是两回事：代理在 shouldPrint 不通过时连原生 console 都不调用，
    // 所以这里必须是 DEBUG，否则 console.debug 降级掉的开发流水会在 DevTools 里彻底消失。
    // 入库阈值由 consoleProxy 内部的 `level !== 'DEBUG'` 把守，DEBUG 不落日志中心。
    installConsoleProxy({
        level: 'DEBUG',
        format: { showTimestamp: true, timestampStyle: 'hms', timeZone: 'Asia/Shanghai', showSource: true, color: true },
        categories: {
            general: { enabled: true, match: () => true, label: 'CS', color: '#27ae60' },
        },
    });

    const disposeVisibilityReporter = installTaskVisibilityReporter(() => getActiveManagedTaskIds());
    const disposeHeartbeatReporter = installTaskHeartbeatReporter(() => getActiveManagedTaskIds());

    applyConsoleSettingsFromStorage();

    let disposeStorageListener = () => {};
    try {
        const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if (area === 'local' && changes['settings']) {
                applyConsoleSettingsFromStorage();
            }
        };
        chrome.storage.onChanged.addListener(onStorageChanged);
        disposeStorageListener = () => chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch {}

    return () => {
        disposeVisibilityReporter();
        disposeHeartbeatReporter();
        disposeStorageListener();
    };
}
