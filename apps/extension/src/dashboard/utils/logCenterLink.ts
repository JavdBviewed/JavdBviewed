/**
 * 日志中心入口：跳到日志页并把关键字填进搜索框。
 *
 * 两个页面同在一个控制台页面里，日志页可能还没初始化，所以先把关键字记在模块里，
 * 等日志页初始化完再取走；已经在日志页时直接发事件让它当场搜。
 */

let pendingLogQuery: string | null = null;

/** 打开日志中心并按关键字过滤 */
export function openLogCenterWithQuery(query: string): void {
    const trimmed = query.trim();
    pendingLogQuery = trimmed || null;
    const hash = window.location.hash;
    if (hash === '#tab-reports-logs' || hash.startsWith('#tab-reports-logs/')) {
        pendingLogQuery = null;
        document.dispatchEvent(new CustomEvent('logs-query-request', { detail: { query: trimmed } }));
        return;
    }
    window.location.hash = '#tab-reports-logs';
}

/** 日志页初始化完成后取走待填入的关键字 */
export function consumePendingLogQuery(): string | null {
    const query = pendingLogQuery;
    pendingLogQuery = null;
    return query;
}
