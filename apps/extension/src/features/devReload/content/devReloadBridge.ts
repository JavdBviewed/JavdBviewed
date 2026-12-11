/**
 * @file devReloadBridge.ts
 * @description 内容脚本侧的远程重载桥：页面 postMessage → 校验 token → 转发 service worker
 * @module features/devReload/content
 *
 * 为什么需要这一层：Chrome DevTools 的 evaluate 只能进页面主世界，够不着隔离世界里的
 * `chrome.runtime`。所以页面侧发一条 postMessage，由内容脚本（隔离世界）转给后台。
 * token 在这里比一次、到后台再比一次——只在前端比等于把「谁能重载扩展」交给页面。
 *
 * 边界：所有失败都静默（不弹 UI、不写页面 DOM），回执只发给页面主世界，供 DevTools 控制台查看。
 */

import type {
    DevReloadPageResult,
    DevReloadResponse,
} from '../../../shared/protocols/devReload';
import {
    DEV_RELOAD_PAGE_MESSAGE,
    DEV_RELOAD_PAGE_RESULT,
    DEV_RELOAD_RUNTIME_MESSAGE,
} from '../../../shared/protocols/devReload';
import type { RuntimeMessage } from '../../../platform/browser/runtimeMessages';
import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import { readDevReloadRequest } from '../domain/devReloadGate';

/** 允许注入的最小窗口形状（测试用假窗口，不必是真 Window） */
export interface DevReloadBridgeWindow {
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    postMessage(message: unknown, targetOrigin: string): void;
}

export interface DevReloadBridgeOptions {
    /** 构建期注入的闸门 token；空串表示通道未启用，直接不挂监听 */
    readonly token: string;
    /** 发往 service worker 的通道（测试可替换） */
    readonly send?: (message: RuntimeMessage) => Promise<DevReloadResponse>;
    /** 监听的窗口，默认当前窗口 */
    readonly window?: DevReloadBridgeWindow;
    /** 回执目标 origin，默认当前页面 origin */
    readonly origin?: string;
}

/**
 * 安装桥接监听；返回解绑函数。
 * token 为空时返回空操作——正式构建里内容脚本本身就不存在，这条分支是第二道锁。
 */
export function installDevReloadBridge(options: DevReloadBridgeOptions): () => void {
    const { token } = options;
    if (!token) return () => undefined;
    const targetWindow = options.window ?? (window as unknown as DevReloadBridgeWindow);
    const sender = options.send ?? ((message: RuntimeMessage) => sendRuntimeMessage<DevReloadResponse>(message));
    const expectedOrigin = options.origin ?? (typeof location === 'undefined' ? '' : location.origin);
    // 页面自己 postMessage 时 origin 一定等于本页 origin；沙箱页/本地文件给的是字符串 'null'。
    const replyOrigin = expectedOrigin === '' || expectedOrigin === 'null' ? '*' : expectedOrigin;

    const postResult = (result: DevReloadPageResult) => {
        try {
            targetWindow.postMessage(result, replyOrigin);
        } catch {
            // 页面已卸载 / window 已失效：回执丢了不影响重载本身。
        }
    };

    const handleMessage = (event: MessageEvent) => {
        if (event.source !== targetWindow) return;
        if (expectedOrigin !== '' && event.origin !== expectedOrigin && event.origin !== 'null') return;
        const data: unknown = event.data;
        if (!data || typeof data !== 'object') return;
        if ((data as { type?: unknown }).type !== DEV_RELOAD_PAGE_MESSAGE) return;
        const request = readDevReloadRequest(data, token);
        if (!request) return;

        const runtimeMessage: RuntimeMessage = {
            type: DEV_RELOAD_RUNTIME_MESSAGE,
            token: request.token,
            strict: request.strict,
        };
        if (request.targetVersion !== undefined) runtimeMessage.targetVersion = request.targetVersion;

        void sender(runtimeMessage)
            .then((response) => {
                postResult({ type: DEV_RELOAD_PAGE_RESULT, ...response });
            })
            .catch(() => {
                postResult({ type: DEV_RELOAD_PAGE_RESULT, success: false, error: '重载请求未送达后台' });
            });
    };

    targetWindow.addEventListener('message', handleMessage);
    return () => targetWindow.removeEventListener('message', handleMessage);
}