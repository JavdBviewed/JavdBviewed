/**
 * @file features/devReload 稳定导出入口
 * @description 开发期远程重载通道（内容脚本桥 + service worker 处理器 + 纯判定）
 * @module features/devReload
 *
 * 只在带 `VITE_JAVDB_DEV_RELOAD=1` 的本地构建里被 `apps` 装配；正式构建不注册监听器、
 * manifest 里也没有对应的内容脚本（见 scripts/devReloadManifest.ts）。
 */

export { readDevReloadBuildConfig, DEV_RELOAD_DEFAULT_TOKEN } from '../../shared/utils/devReloadBuildConfig';
export type { DevReloadBuildConfig, DevReloadBuildEnv } from '../../shared/utils/devReloadBuildConfig';
export { installDevReloadBridge } from './content/devReloadBridge';
export type { DevReloadBridgeOptions, DevReloadBridgeWindow } from './content/devReloadBridge';
export {
    createDefaultDevReloadDeps,
    handleDevReloadMessage,
    registerDevReloadChannel,
} from './background/devReloadHandler';
export type { DevReloadHandlerDeps } from './background/devReloadHandler';
export { readDevReloadRequest, resolveDevReloadPlan, tokensMatch } from './domain/devReloadGate';