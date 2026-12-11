/**
 * @file devReloadManifest.ts
 * @description 构建期把「开发期远程重载通道」的内容脚本条目注入 manifest（默认不注入）
 * @module scripts
 *
 * 为什么不直接把条目写进 `apps/extension/src/manifest.json`：那是提交进仓库的正式清单，
 * 写进去等于每个正式产物都带一条 `<all_urls>` 的内容脚本 + 一个能把扩展重载掉的入口。
 * 这里做成纯函数，由 `apps/extension/vite.config.ts` 在打包时按开关调用；
 * 关掉时返回的 manifest 与输入逐字节等价（`scripts/devReloadManifest.test.ts` 钉住这条）。
 */

/** 内容脚本入口的相对路径（相对 vite root = `apps/extension/src`） */
export const DEV_RELOAD_CONTENT_ENTRY = 'content/devReloadBridge.ts';

/** 注入的那条 content_scripts 配置 */
export function createDevReloadContentScript(): Record<string, unknown> {
    return {
        matches: ['<all_urls>'],
        js: [DEV_RELOAD_CONTENT_ENTRY],
        // 页面脚本一加载就要能接住 postMessage，所以是 document_start；
        // 只挂顶层文档，全站每个 iframe 都挂没有意义也增加噪声。
        run_at: 'document_start',
        all_frames: false,
    };
}

type ManifestLike = Record<string, unknown>;

function contentScriptsOf(manifest: ManifestLike): unknown[] {
    const existing = manifest.content_scripts;
    return Array.isArray(existing) ? [...existing] : [];
}

/** manifest 里是否已经带着远程重载通道的内容脚本（产物自检用） */
export function hasDevReloadContentScript(manifest: ManifestLike): boolean {
    return contentScriptsOf(manifest).some((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const js = (entry as { js?: unknown }).js;
        return Array.isArray(js) && js.includes(DEV_RELOAD_CONTENT_ENTRY);
    });
}

/**
 * 按开关注入/不注入。
 * `enabled=false` 时返回**同一个引用**——调用方拿到的就是源 manifest，没有克隆也没有多余字段，
 * 这样「关掉时产物里没有这条」不依赖任何调用方记得清理。
 */
export function applyDevReloadContentScript<T extends ManifestLike>(
    manifest: T,
    options: { readonly enabled: boolean },
): T {
    if (!options.enabled) return manifest;
    if (hasDevReloadContentScript(manifest)) return manifest;
    return {
        ...manifest,
        content_scripts: [...contentScriptsOf(manifest), createDevReloadContentScript()],
    } as T;
}