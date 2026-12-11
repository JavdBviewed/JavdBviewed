/**
 * @file earlyThemeBootManifest.ts
 * @description 构建期把早期主题预涂脚本接进产物 manifest：静态文件逐字节复制，条目按主内容脚本的站点段派生
 * @module scripts
 *
 * 为什么在构建期接、而不是写在 src/manifest.json 里：
 * @crxjs/vite-plugin 会把 manifest 登记的每个内容脚本包一层 `await import(chrome.runtime.getURL(...))`，
 * 于是 `document_start` 变成「document_start 排队一次动态导入」——站点 head 的内联脚本先跑，
 * 同步上装失效（12-11 e2e 实测）。预涂脚本必须是不经打包器的裸文件，因此只能由构建脚本
 * 复制进 dist 并把条目补进 dist/manifest.json。
 *
 * 条目里的 matches 从主内容脚本派生，不在两处各写一遍域名表（加镜像域只改一处）。
 */

/** 预涂脚本在 dist 内的相对路径（manifest 引用它；与 assets 下其它运行期资源同处）。 */
export const EARLY_THEME_BOOT_FILE = 'assets/early-theme-boot.js';

/** 早期预涂脚本的源文件（相对仓库根）。 */
export const EARLY_THEME_BOOT_SOURCE = 'apps/extension/src/assets/early-theme-boot.js';

interface ContentScriptEntry {
  matches?: string[];
  js?: string[];
  run_at?: string;
  [key: string]: unknown;
}

interface ManifestLike {
  content_scripts?: ContentScriptEntry[];
  [key: string]: unknown;
}

function isEarlyThemeBootEntry(entry: ContentScriptEntry): boolean {
  return Array.isArray(entry.js) && entry.js.includes(EARLY_THEME_BOOT_FILE);
}

/**
 * 返回接好预涂条目的新 manifest（不改动入参）：
 * - 主条目取 `content_scripts[0]`（构建产物里它恒为站点主内容脚本，站点域两表对齐锁也按这个索引认领）；
 * - 预涂条目紧跟其后、`run_at: 'document_start'`；执行时机由 run_at 决定，与数组位置无关；
 * - 重复调用不会堆出第二条（重建产物幂等）。
 *
 * 主条目缺失或没有 matches 时直接抛错：那时补一条空 matches 的条目只会静默不生效。
 */
export function withEarlyThemeBootEntry<T extends ManifestLike>(manifest: T): T {
  const entries = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  const mainEntry = entries[0];
  const mainMatches = mainEntry?.matches;
  if (!mainEntry || !Array.isArray(mainMatches) || mainMatches.length === 0) {
    throw new Error('[build] 主内容脚本条目缺失或没有 matches，无法派生早期主题预涂条目');
  }

  const rest = entries.filter((entry) => !isEarlyThemeBootEntry(entry));
  const earlyEntry: ContentScriptEntry = {
    matches: [...mainMatches],
    js: [EARLY_THEME_BOOT_FILE],
    run_at: 'document_start',
  };
  // 主条目仍在数组第一位
  rest.splice(1, 0, earlyEntry);

  return { ...manifest, content_scripts: rest };
}