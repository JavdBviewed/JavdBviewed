/**
 * @file devReload.ts
 * @description 开发期远程重载通道的线格式（页面 → 内容脚本 → service worker）
 * @module shared/protocols
 *
 * 这条通道只活在本地开发构建里：manifest 条目、内容脚本入口、SW 监听器三处都由构建开关
 * `VITE_JAVDB_DEV_RELOAD=1` 注入，正式构建三者都不存在（见 scripts/devReloadManifest.ts）。
 *
 * 链路照 javbuddy 的第 318 行做法（页面 postMessage → 隔离世界校验 token → 转发 background →
 * `chrome.runtime.reload()`），差异有三处，都是针对我们自己的坑：
 * 1. 页面上可能同时装着别的扩展（javbuddy 自己就监听 `JB_DEV_RELOAD`），消息类型改成
 *    `JAVDB_DEV_RELOAD`，避免两家的重载通道互相串门；
 * 2. token 不只在内容脚本里比，SW 侧再比一次——内容脚本在任何页面都能被触发，只有一处闸门
 *    等于把「谁能重载扩展」的判定权交给了页面；
 * 3. 支持指定目标版本（灰度）：带 `targetVersion` 时把当前运行版本一起回执并落盘，
 *    严格模式下版本对不上就不重载，避免「以为重载到了指定包，其实还是旧包」。
 */

/** 页面主世界 → 内容脚本的 postMessage 类型 */
export const DEV_RELOAD_PAGE_MESSAGE = 'JAVDB_DEV_RELOAD' as const;

/** 内容脚本 → 页面主世界的回执 postMessage 类型 */
export const DEV_RELOAD_PAGE_RESULT = 'JAVDB_DEV_RELOAD_RESULT' as const;

/** 内容脚本 → service worker 的 runtime 消息类型（沿用 `DOMAIN:ACTION` 命名） */
export const DEV_RELOAD_RUNTIME_MESSAGE = 'JAVDB_DEV:RELOAD' as const;

/** 上一次重载请求的落盘位置（`chrome.storage.local`），只留最后一次，供刷新后回看 */
export const DEV_RELOAD_LAST_STORAGE_KEY = 'devReloadLast' as const;

/** `targetVersion` 允许的形态：1–4 段纯数字（`3.0.0` / `3.0.0.57`），超长或带字母一律拒绝 */
export const DEV_RELOAD_TARGET_VERSION_PATTERN = /^\d+(?:\.\d+){0,3}$/;

/** 已通过 token 闸门的重载请求 */
export interface DevReloadRequest {
    /** 已通过校验的 token（保留原值，供 SW 侧二次比对） */
    readonly token: string;
    /** 目标版本；缺省表示「不挑版本，直接重载」 */
    readonly targetVersion?: string;
    /** 严格模式：目标版本与当前运行版本不一致时不重载 */
    readonly strict: boolean;
}

/** 灰度判定结果 */
export interface DevReloadPlan {
    /** reload=执行重载；skip=版本不匹配且处于严格模式 */
    readonly outcome: 'reload' | 'skip';
    readonly reason: 'no-target' | 'version-match' | 'version-mismatch';
    /** 当前扩展实际运行的版本（`chrome.runtime.getManifest().version`） */
    readonly runningVersion: string;
    readonly targetVersion?: string;
}

/** 落盘记录：判定结果 + 请求时刻（Unix 毫秒） */
export interface DevReloadRecord extends DevReloadPlan {
    readonly requestedAt: number;
}

/** SW 侧响应 */
export interface DevReloadResponse {
    readonly success: boolean;
    readonly outcome?: DevReloadPlan['outcome'];
    readonly reason?: DevReloadPlan['reason'];
    readonly runningVersion?: string;
    readonly targetVersion?: string;
    /** 失败时的短原因，不含 token 与页面信息 */
    readonly error?: string;
}

/** 页面收到的回执 */
export interface DevReloadPageResult extends DevReloadResponse {
    readonly type: typeof DEV_RELOAD_PAGE_RESULT;
}