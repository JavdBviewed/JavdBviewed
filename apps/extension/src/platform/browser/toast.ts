/**
 * @file toast.ts
 * @description 页面 Toast 消息系统 —— 在网页右上角显示轻量通知
 * @module platform/browser
 *
 * 支持 success/error/warning/info 四种类型，自动淡出，最多同时显示 3 条。
 */

import { enqueuePersistentLog } from '../logging/persistentLogQueue';
import { redactCodeTokens } from '../logging/codeRedaction';

/** Toast 配置常量 */
const TOAST_CONFIG = {
    FADE_DURATION: 500,                               // 淡出动画时长（毫秒）
    DISPLAY_DURATION: 3000,                            // 显示时长（毫秒）
    MAX_MESSAGES: 3,                                   // 最大同时显示数
    Z_INDEX: 1000002                                     // 层级
};

// --- Toast Message System ---

function loadFontAwesome(): void {
    // 检查是否已经加载了Font Awesome
    if (document.querySelector('link[href*="font-awesome"]') || document.querySelector('link[href*="fontawesome"]')) {
        return;
    }

    // 使用扩展内置 Font Awesome，避免页面运行时请求外部 CDN。
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = chrome.runtime.getURL('assets/fontawesome/css/all.min.css');
    document.head.appendChild(link);
}

function createToastContainer(): HTMLElement {
    let container = document.getElementById('javdb-ext-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'javdb-ext-toast-container';
        container.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            z-index: ${TOAST_CONFIG.Z_INDEX};
            pointer-events: none;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            display: flex;
            flex-direction: column-reverse;
            align-items: flex-end;
            gap: 8px;
        `;
        document.body.appendChild(container);
    }
    return container;
}


// 以 message+type 为 key 的活动 toast 映射，用于合并与续命。
// fadeTimeoutId：fadeOutToast 里「淡出后摘 DOM」定时器的句柄——此前不记句柄、也无任何
// clearTimeout，用例在 fadeOut 之后结束时该表迟到触发会撞已拆掉的 document（定时器生命周期缺陷）。
// 收编进记录后，续命/淘汰/重入淡出三条既有清理路径都能撤掉在途摘除表。
const activeToasts = new Map<string, { el: HTMLElement; count: number; timeoutId: number | null; fadeTimeoutId: number | null }>();

// 落库副本统一走 platform/logging/codeRedaction 的番号规则（与存储边界同一把尺，避免两套正则漂移）。
// UI 原文不动，只脱敏写进日志中心的那份。
/**
 * Toast 是一次性 DOM，淡出后现场就没了；测试与排障需要它留下痕迹。
 * 这里直接进日志中心（DB:LOGS_BULK 批量队列），不走 console，避免与 consoleProxy 互相触发。
 * 面板/内容脚本都可用；无 chrome.runtime.id 的上下文由队列自身降级为丢弃。
 */
function recordToastForLog(message: string, type: 'info' | 'success' | 'error' | 'warning', count: number): void {
    try {
        const level = type === 'error' ? 'ERROR' : type === 'warning' ? 'WARN' : 'INFO';
        enqueuePersistentLog({
            timestamp: new Date().toISOString(),
            level,
            message: `[Toast] ${redactCodeTokens(message)}`,
            data: { kind: 'toast', type, count },
        });
    } catch { /* 日志中心不可用不影响提示本身 */ }
}

export function showToast(message: string, type: 'info' | 'success' | 'error' | 'warning' = 'info'): void {
    // 确保Font Awesome已加载
    loadFontAwesome();

    const container = createToastContainer();
    const key = `${type}:${message}`;

    // 若已有同类 toast，合并并续命
    const existing = activeToasts.get(key);
    if (existing) {
        // 合并态只在失败类提示上补记一条（含累计次数），信息/成功类不重复落库，免得刷屏。
        if (type === 'error' || type === 'warning') recordToastForLog(message, type, existing.count + 1);
        existing.count += 1;
        const countEl = existing.el.querySelector('.javdb-ext-toast-count') as HTMLElement | null;
        if (countEl) {
            countEl.textContent = `×${existing.count}`;
            countEl.style.display = existing.count > 1 ? 'inline' : 'none';
        }
        // 续命：重置自动消失计时器
        if (existing.timeoutId != null) {
            clearTimeout(existing.timeoutId);
        }
        if (existing.fadeTimeoutId != null) {
            // 淡出已在途也要撤掉在途摘除表：摘除动作改由新一轮 fadeOutToast 统管，
            // 保证任一时刻每条记录至多一枚活定时器，不再存在无人持有的浮表。
            clearTimeout(existing.fadeTimeoutId);
            existing.fadeTimeoutId = null;
        }
        existing.timeoutId = window.setTimeout(() => {
            fadeOutToast(existing.el);
        }, TOAST_CONFIG.DISPLAY_DURATION);
        return;
    }

    // 超过上限时，优先同步移除最旧的一条（避免 while + 异步导致死循环）
    if (container.children.length >= TOAST_CONFIG.MAX_MESSAGES) {
        const oldest = container.firstElementChild as HTMLElement | null;
        if (oldest) {
            const oldKey = oldest.getAttribute('data-toast-key') || '';
            if (oldKey && activeToasts.has(oldKey)) {
                const rec = activeToasts.get(oldKey)!;
                if (rec.timeoutId != null) clearTimeout(rec.timeoutId);
                if (rec.fadeTimeoutId != null) {
                    // 淘汰即销毁路径：在途摘除表一并撤销，防止旧定时器稍后摘错同键新 toast 的记录
                    clearTimeout(rec.fadeTimeoutId);
                    rec.fadeTimeoutId = null;
                }
                activeToasts.delete(oldKey);
            }
            oldest.remove();
        }
    }

    // 创建新 toast
    const toast = document.createElement('div');

    // 根据类型设置渐变背景
    let backgroundGradient: string;
    let iconClass: string;

    switch (type) {
        case 'success':
            backgroundGradient = 'linear-gradient(to right, #2a9d8f, #4CAF50)';
            iconClass = 'fas fa-check-circle';
            break;
        case 'error':
            backgroundGradient = 'linear-gradient(to right, #e76f51, #d90429)';
            iconClass = 'fas fa-exclamation-circle';
            break;
        case 'warning':
            backgroundGradient = 'linear-gradient(to right, #f4a261, #e9c46a)';
            iconClass = 'fas fa-exclamation-triangle';
            break;
        case 'info':
        default:
            backgroundGradient = 'linear-gradient(to right, #2a9d8f, #264653)';
            iconClass = 'fas fa-info-circle';
            break;
    }

    toast.style.cssText = `
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 16px 22px;
        border-radius: 10px;
        background: ${backgroundGradient};
        color: #fff;
        font-family: "Microsoft YaHei", "Segoe UI", Roboto, sans-serif;
        font-size: 15px;
        font-weight: 500;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.2);
        min-width: 280px;
        max-width: 350px;
        opacity: 0;
        transform: translateX(100%);
        transition: all 0.5s cubic-bezier(0.68, -0.55, 0.27, 1.55);
        word-wrap: break-word;
    `;

    // 结构：icon + 文本 + 计数
    const icon = document.createElement('i');
    icon.className = iconClass;
    icon.style.cssText = `
        font-size: 22px;
        line-height: 1;
        flex-shrink: 0;
    `;

    const textElement = document.createElement('span');
    textElement.className = 'javdb-ext-toast-message';
    // 10-05-list-filter-toast：支持多行消息（过滤 toast 两行）；无换行消息零影响
    textElement.style.whiteSpace = 'pre-line';
    textElement.textContent = message;

    const countElement = document.createElement('span');
    countElement.className = 'javdb-ext-toast-count';
    countElement.style.cssText = `margin-left: 4px; font-weight: 600;`;
    countElement.textContent = '×1';
    countElement.style.display = 'none';

    toast.setAttribute('data-toast-key', key);

    toast.appendChild(icon);
    toast.appendChild(textElement);
    toast.appendChild(countElement);
    container.appendChild(toast);

    // 触发入场动画
    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateX(0)';
    });

    // 自动消失
    const timeoutId = window.setTimeout(() => {
        fadeOutToast(toast);
    }, TOAST_CONFIG.DISPLAY_DURATION);

    // 记录到映射
    activeToasts.set(key, { el: toast, count: 1, timeoutId, fadeTimeoutId: null });
    recordToastForLog(message, type, 1);
}

function fadeOutToast(toast: HTMLElement): void {
    // 首行早退守卫：用例在 fadeOut 之后结束（dom 套件用真定时器）时，自动消失表会在环境
    // 拆除后迟到调入本函数——此时继续往下摸 window.setTimeout 排摘除表就是在已拆的现场上
    // 续命，撞 undefined 全局。生产上下文 document 恒在，正常淡出路径零影响。
    if (typeof document === 'undefined') {
        return;
    }
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';

    // 「淡出后摘 DOM」定时器收编进 activeToasts 记录句柄（此前是裸 setTimeout：句柄即抛、
    // 全文件无任何 clearTimeout，用例在 fadeOut 之后结束就撞到已拆环境——生命周期缺陷本体）。
    const key = toast.getAttribute('data-toast-key') || '';
    const rec = key ? activeToasts.get(key) : undefined;
    const live = rec && rec.el === toast ? rec : undefined;
    if (live && live.fadeTimeoutId != null) {
        clearTimeout(live.fadeTimeoutId); // 重入防护：重复淡出先撤旧摘除表，活定时器至多一枚
    }
    const fadeTimeoutId = window.setTimeout(() => {
        // 存活判定选 typeof document 而非 toast.isConnected：用例在 fadeOut 之后拆掉容器时
        // isConnected 已为 false，若据此早退会拦下「摘 DOM + 清记录」的收尾，反把记录泄漏在
        // activeToasts；摘除对脱离节点本就是安全 no-op。真正要挡的是环境整体拆除后的迟到触发
        // ——裸全局已不存在，早退即可。生产内容脚本上下文 document 恒在，行为不变。
        if (typeof document === 'undefined') {
            return;
        }
        if (live && live.fadeTimeoutId === fadeTimeoutId) {
            live.fadeTimeoutId = null; // 本表已触发，句柄作废
        }
        if (toast.parentNode) {
            toast.parentNode.removeChild(toast);
        }
        // 仅当记录仍指向本 toast 才删，防止旧定时器把同键新记录冒名清掉
        if (key && activeToasts.get(key)?.el === toast) {
            activeToasts.delete(key);
        }
    }, TOAST_CONFIG.FADE_DURATION);
    if (live) {
        live.fadeTimeoutId = fadeTimeoutId;
    }
}
