/**
 * @file contentScreenshotBlurRuntime.ts
 * @description 内容页截图模糊的页面级装配：旧站入口与新站点入口共用一份，一条页面只装一个控制器
 * @module apps/content
 *
 * 为什么要抽这一处：控制器此前只在 `javdbContent.ts` 里装配，而 `javdbContent` 只在
 * 「站点身份 = javdb」时才启动；JavBus / MissAV 走的是 `siteContent.ts` 这条多站点入口，
 * 那条路上根本没装过模糊。所以哪怕配置里逐站开关都写着开，这些页面也一条都不会糊——
 * 用户看不见任何异常。现在两个入口都调这一处，装配范围按站点名册走，
 * 新站点登记进名册并补上内容页档案就自动生效，不需要再往入口里加站点分支。
 *
 * 幂等：一条页面上 javdb 与 site 两条入口可能都会跑到这里（JavDB 来源页就是这样），
 * 所以控制器与存储监听都只建一次，重复调用只重算范围。
 */
import {
    ContentScreenshotBlurController,
    getContentPageKind,
    resolveContentScreenshotSettings,
} from '../../features/privacy/content/contentScreenshotBlur';
import type { ExtensionSettings } from '../../types';
import { STORAGE_KEYS } from '../../utils/config';

/**
 * 页面级单例：一条页面一个控制器，重复调用只重算范围（不产生第二个观察器）。
 * 控制器绑定的是它被建出来时那条页面的地址——真实页面本来就只有一个地址，
 * 换页面等于换文档；测试要模拟另一条页面时先 `disposeContentScreenshotBlur()` 再装。
 */
let controller: ContentScreenshotBlurController | null = null;
let removeStorageListener: (() => void) | null = null;

/** 测试用的页面地址注入点：生产调用一律省略，默认取当前页面。 */
export interface ContentScreenshotBlurOptions {
    location?: Pick<Location, 'hostname' | 'pathname'> | URL;
}

function ensureController(options?: ContentScreenshotBlurOptions): ContentScreenshotBlurController {
    if (!controller) controller = new ContentScreenshotBlurController(document, options?.location ?? window.location);
    if (!removeStorageListener) removeStorageListener = installSettingsListener(controller);
    return controller;
}

/** 设置写入后重算范围；没有 chrome（测试环境）就是空操作。 */
function installSettingsListener(instance: ContentScreenshotBlurController): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
        if (area !== 'local' || !changes[STORAGE_KEYS.SETTINGS]) return;
        instance.update(resolveContentScreenshotSettings(changes[STORAGE_KEYS.SETTINGS].newValue as ExtensionSettings | undefined));
    };
    chrome.storage.onChanged.addListener(onStorageChanged);
    return () => chrome.storage.onChanged.removeListener(onStorageChanged);
}

/**
 * 装配内容页截图模糊：认出这一页是受保护站点的内容页就装观察器，否则什么都不做。
 * 返回值只说明「这一页装上了」，不代表页面上一定有元素被糊（子范围全关时本来就是空集）。
 */
export function installContentScreenshotBlur(settings?: ExtensionSettings, options?: ContentScreenshotBlurOptions): boolean {
    return ensureController(options).initialize(resolveContentScreenshotSettings(settings));
}

/** 这一页是不是本功能管的内容页；入口用它决定要不要把模糊排进初始化任务。 */
export function isContentScreenshotPage(
    settings?: ExtensionSettings,
    location?: Pick<Location, 'hostname' | 'pathname'> | URL,
): boolean {
    return getContentPageKind(location ?? window.location, settings?.routes) !== null;
}

/** 设置变化后重算（新站点入口收到设置消息时用；没装过就先装）。 */
export function updateContentScreenshotBlur(settings?: ExtensionSettings, options?: ContentScreenshotBlurOptions): boolean {
    if (!controller) return installContentScreenshotBlur(settings, options);
    return controller.update(resolveContentScreenshotSettings(settings));
}

/** 页面释放：停观察、清类名与样式、撤存储监听。 */
export function disposeContentScreenshotBlur(): void {
    removeStorageListener?.();
    removeStorageListener = null;
    controller?.destroy();
    controller = null;
}
