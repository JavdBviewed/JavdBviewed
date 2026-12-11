/**
 * @file devReloadBridge.ts
 * @description 开发期远程重载通道的内容脚本入口
 * @module content
 *
 * 这个文件只有在构建带 `VITE_JAVDB_DEV_RELOAD=1` 时才会被写进 manifest（见
 * scripts/devReloadManifest.ts）。开关关掉时它连产物都不在，这里再按配置自检一次，
 * 防止将来有人把它手工加进 manifest 却忘了带 token。
 *
 * 用法（正式构建里没有这条通道，以下命令都只影响本地 dist）：
 *   VITE_JAVDB_DEV_RELOAD=1 VITE_JAVDB_DEV_RELOAD_TOKEN=<自定口令> pnpm run build:extension
 *   然后在装了该构建的浏览器里，于任意页面控制台执行：
 *     window.postMessage({ type: 'JAVDB_DEV_RELOAD', token: '<自定口令>' }, '*')
 *     // 指定版本（灰度）：带 targetVersion，strict=true 时版本不匹配就不重载
 *     window.postMessage({ type: 'JAVDB_DEV_RELOAD', token: '<自定口令>', targetVersion: '3.0.0', strict: true }, '*')
 *   回执是一条 `JAVDB_DEV_RELOAD_RESULT` 消息（含 outcome / runningVersion / targetVersion）。
 */

import { installDevReloadBridge } from '../features/devReload';
import { readDevReloadBuildConfig } from '../shared/utils/devReloadBuildConfig';

const config = readDevReloadBuildConfig(import.meta.env);
if (config.enabled) {
    installDevReloadBridge({ token: config.token });
}
