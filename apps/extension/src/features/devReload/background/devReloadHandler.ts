/**
 * @file devReloadHandler.ts
 * @description service worker 侧的远程重载通道：二次校验 token → 灰度判定 → 落盘 → 重载
 * @module features/devReload/background
 *
 * 三层闸门，缺一层都不成立：
 * 1. 构建开关（`VITE_JAVDB_DEV_RELOAD=1`）决定注册不注册这个监听器，token 为空时直接不挂；
 * 2. token 二次比对：内容脚本对任何页面都可见，只在前端比等于让页面自己说「我是自己人」；
 * 3. `sender.id` 必须是本扩展——别的扩展/网页的 runtime 消息根本不进这条分支。
 *
 * 灰度：带 `targetVersion` 时把当前运行版本一起回执并落盘；严格模式下版本对不上就不重载。
 * 落盘的记录只留最后一次，刷新后可以回看「上次请求要哪一版、当时跑的是哪一版」。
 */

import type {
    DevReloadRecord,
    DevReloadResponse,
} from '../../../shared/protocols/devReload';
import {
    DEV_RELOAD_LAST_STORAGE_KEY,
    DEV_RELOAD_RUNTIME_MESSAGE,
} from '../../../shared/protocols/devReload';
import { readDevReloadRequest, resolveDevReloadPlan } from '../domain/devReloadGate';

/** 回执先发出去、再重载：重载会掐断消息通道，0 延迟会把结果一起掐掉 */
const DEV_RELOAD_DELAY_MS = 150;

export interface DevReloadHandlerDeps {
    /** 构建期注入的闸门 token */
    readonly token: string;
    /** 当前扩展实际运行的版本 */
    readonly getRunningVersion: () => string;
    /** 真正触发重载 */
    readonly reloadExtension: () => void;
    /** 落盘最近一次请求（失败不影响判定） */
    readonly saveRecord: (record: DevReloadRecord) => Promise<void>;
    /** 延迟执行重载（测试可换成受控调度） */
    readonly scheduleReload: (callback: () => void) => void;
    readonly log?: (message: string, data?: Record<string, unknown>) => void;
}

/** 默认依赖：直连 chrome API；只在 service worker 里调用 */
export function createDefaultDevReloadDeps(token: string): DevReloadHandlerDeps {
    return {
        token,
        getRunningVersion: () => {
            try {
                return chrome.runtime.getManifest?.().version ?? '';
            } catch {
                return '';
            }
        },
        reloadExtension: () => chrome.runtime.reload(),
        saveRecord: (record) => new Promise<void>((resolve) => {
            try {
                chrome.storage.local.set({ [DEV_RELOAD_LAST_STORAGE_KEY]: record }, () => {
                    void chrome.runtime.lastError;
                    resolve();
                });
            } catch {
                resolve();
            }
        }),
        scheduleReload: (callback) => {
            setTimeout(callback, DEV_RELOAD_DELAY_MS);
        },
        log: (message, data) => console.info(message, data),
    };
}

/**
 * 处理一条重载请求。
 * 任何不合法输入都返回同一句短错误，不回显 token、不带页面信息。
 */
export async function handleDevReloadMessage(
    raw: unknown,
    deps: DevReloadHandlerDeps,
): Promise<DevReloadResponse> {
    if (!raw || typeof raw !== 'object') return { success: false, error: '重载请求无效' };
    if ((raw as { type?: unknown }).type !== DEV_RELOAD_RUNTIME_MESSAGE) {
        return { success: false, error: '重载请求无效' };
    }
    const request = readDevReloadRequest(raw, deps.token);
    if (!request) return { success: false, error: '重载请求无效' };

    const plan = resolveDevReloadPlan(request, deps.getRunningVersion());
    const record: DevReloadRecord = { ...plan, requestedAt: Date.now() };
    try {
        await deps.saveRecord(record);
    } catch {
        // 落盘只是留证据，写不进去不能连累重载判定。
    }

    if (plan.outcome === 'skip') {
        deps.log?.('[DevReload] 跳过重载：目标版本与当前运行版本不一致', {
            targetVersion: plan.targetVersion,
            runningVersion: plan.runningVersion,
        });
        return {
            success: true,
            outcome: plan.outcome,
            reason: plan.reason,
            runningVersion: plan.runningVersion,
            targetVersion: plan.targetVersion,
        };
    }

    deps.log?.('[DevReload] 收到开发期重载请求', {
        reason: plan.reason,
        targetVersion: plan.targetVersion,
        runningVersion: plan.runningVersion,
    });
    deps.scheduleReload(deps.reloadExtension);
    return {
        success: true,
        outcome: plan.outcome,
        reason: plan.reason,
        runningVersion: plan.runningVersion,
        targetVersion: plan.targetVersion,
    };
}

/**
 * 注册 SW 侧监听；返回解绑函数。
 * token 为空（正式构建）时直接不挂监听器——产物里连一个「谁来试试重载我」的入口都没有。
 */
export function registerDevReloadChannel(
    options: { readonly token: string } & Partial<DevReloadHandlerDeps> = { token: '' },
): () => void {
    const defaults = createDefaultDevReloadDeps(options.token);
    // 逐字段兜底而不是整体展开：调用方显式传了 undefined 时也要落回默认实现。
    const deps: DevReloadHandlerDeps = {
        token: options.token,
        getRunningVersion: options.getRunningVersion ?? defaults.getRunningVersion,
        reloadExtension: options.reloadExtension ?? defaults.reloadExtension,
        saveRecord: options.saveRecord ?? defaults.saveRecord,
        scheduleReload: options.scheduleReload ?? defaults.scheduleReload,
        log: options.log ?? defaults.log,
    };
    if (!deps.token) return () => undefined;

    const listener = (
        message: unknown,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response?: DevReloadResponse) => void,
    ): boolean | void => {
        if (!message || typeof message !== 'object') return false;
        if ((message as { type?: unknown }).type !== DEV_RELOAD_RUNTIME_MESSAGE) return false;
        if (sender?.id !== chrome.runtime.id) {
            sendResponse({ success: false, error: '重载请求无效' });
            return false;
        }
        void handleDevReloadMessage(message, deps)
            .then(sendResponse)
            .catch(() => sendResponse({ success: false, error: '重载请求无效' }));
        return true;
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
}