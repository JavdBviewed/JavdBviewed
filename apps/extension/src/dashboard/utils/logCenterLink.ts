/**
 * @file logCenterLink.ts
 * @description 日志中心深链：生成/解析 `#tab-reports-logs?query=...&category=...&source=...&level=...`。
 *
 * 深链参数可刷新、可收藏；同页跳转直接发 `logs-query-request` 事件，让已初始化的日志页当场应用筛选。
 */

/** 日志页支持的初始筛选参数（module 是 category 的别名；无法识别时按关键词搜索）。 */
export interface LogCenterLinkTarget {
    query?: string;
    category?: string;
    source?: string;
    level?: string;
    module?: string;
}

const LINK_PARAM_KEYS = ['query', 'category', 'source', 'level', 'module'] as const;

/** 生成日志中心深链（不含 `?` 参数时保留旧短锚点）。 */
export function buildLogCenterHash(target: LogCenterLinkTarget = {}): string {
    const params = new URLSearchParams();
    for (const key of LINK_PARAM_KEYS) {
        const value = target[key];
        if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
    }
    const search = params.toString();
    return search ? `#tab-reports-logs?${search}` : '#tab-reports-logs';
}

/** 从地址栏 hash 解析日志中心筛选参数；非日志页或没有参数时返回空对象。 */
export function parseLogCenterHash(hash: string): LogCenterLinkTarget {
    const raw = String(hash || '').replace(/^#/, '');
    const queryIndex = raw.indexOf('?');
    if (queryIndex < 0) return {};
    const target: LogCenterLinkTarget = {};
    const params = new URLSearchParams(raw.slice(queryIndex + 1));
    for (const key of LINK_PARAM_KEYS) {
        const value = params.get(key);
        if (typeof value === 'string' && value.trim()) target[key] = value.trim();
    }
    return target;
}

/** 打开日志中心并应用初始筛选；已在目标深链时直接通知当前日志页，不重复导航。 */
export function openLogCenter(target: LogCenterLinkTarget | string = {}): void {
    const resolved: LogCenterLinkTarget = typeof target === 'string' ? { query: target } : target;
    const hash = buildLogCenterHash(resolved);
    if (window.location.hash === hash) {
        document.dispatchEvent(new CustomEvent('logs-query-request', { detail: resolved }));
        return;
    }
    window.location.hash = hash;
}

/** 旧入口：按关键字打开日志中心（保留给原有调用方）。 */
export function openLogCenterWithQuery(query: string): void {
    openLogCenter({ query });
}
