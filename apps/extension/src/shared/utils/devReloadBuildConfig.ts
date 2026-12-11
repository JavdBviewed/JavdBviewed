/**
 * @file devReloadBuildConfig.ts
 * @description 读取「开发期远程重载通道」的构建开关与 token（build 与运行时共用同一份解析）
 * @module shared/utils
 *
 * 为什么放在 shared 而不是各处各写一遍：开关决定三件事必须**同时**成立或不成立——
 * manifest 里有没有那条内容脚本、内容脚本里有没有 token、SW 侧有没有注册监听器。
 * 三处各写一份字符串比较，迟早有一处漂移成「脚本在、token 空」或「token 在、脚本没注入」。
 * 所以解析只有这一份，构建脚本传 `process.env`，扩展运行时传 `import.meta.env`。
 */

/** 打开通道的开关值；只认 `1`，`true`/`yes` 一律不当真，免得手滑留下一条后台通道 */
export const DEV_RELOAD_FLAG_VALUE = '1';

/** 未显式指定 token 时的本地默认值；它只出现在带开关的本地构建里，正式构建连代码都没有 */
export const DEV_RELOAD_DEFAULT_TOKEN = 'jdb-dev-reload';

/** 只关心这两个键，避免把整份 env 的类型带进调用方 */
export interface DevReloadBuildEnv {
    readonly VITE_JAVDB_DEV_RELOAD?: string;
    readonly VITE_JAVDB_DEV_RELOAD_TOKEN?: string;
}

export interface DevReloadBuildConfig {
    /** 本次构建是否注入远程重载通道 */
    readonly enabled: boolean;
    /** 闸门 token；`enabled=false` 时为空串（空串的语义是「谁都别想通过」） */
    readonly token: string;
    /** token 是否用了内置默认值（仅用于构建日志提示） */
    readonly usingDefaultToken: boolean;
}

/**
 * 解析构建开关。
 * `enabled=false` 时 token 直接收敛成空串：即使哪一天有人把内容脚本单独打进了产物，
 * 空 token 也会让闸门全拒（`readDevReloadRequest` 对空期望值直接返回 null）。
 */
export function readDevReloadBuildConfig(env: DevReloadBuildEnv | undefined): DevReloadBuildConfig {
    const enabled = (env?.VITE_JAVDB_DEV_RELOAD ?? '').trim() === DEV_RELOAD_FLAG_VALUE;
    if (!enabled) return { enabled: false, token: '', usingDefaultToken: false };
    const raw = (env?.VITE_JAVDB_DEV_RELOAD_TOKEN ?? '').trim();
    return {
        enabled: true,
        token: raw || DEV_RELOAD_DEFAULT_TOKEN,
        usingDefaultToken: raw.length === 0,
    };
}