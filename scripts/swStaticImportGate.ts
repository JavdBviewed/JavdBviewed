import * as fs from 'fs';
import * as path from 'path';

/**
 * @file swStaticImportGate.ts
 * @description 构建门禁：MV3 service worker 的模块图里不允许出现「只能靠运行时 import() 才拿得到」的 chunk。
 *
 * 起因（11-23 三批质检）：3a 的旧库→继承行联动桥在 platform/storage/indexedDb.ts 里用
 * `void import('../../features/siteData/legacyWriteBridge')` 懒加载（为躲 platform→features 的层级倒置）。
 * vitest 全绿，但构建产物在容器里实测完全不触发，SW 抛：
 *   `import() is disallowed on ServiceWorkerGlobalScope by the HTML specification.`
 *   （见 w3c/ServiceWorker#1356；容器 Chromium 156.0.8078.79 复现）
 * 差异在于：仓库存量的 `await import('../../features/cloudSync/enqueueLocalChange')` 被 Rollup 就地内联
 * （该模块已被静态引入），产物里没有真正的运行时 import()；而只被动态引入的模块会留在初始图外，
 * 产物就是字面量 `import("./xxx-<hash>.js")` —— 在 SW 里必炸，且被 `.catch(() => {})` 吞掉，静默失效。
 *
 * 规则：从 service worker 入口沿**静态** import 遍历得到初始模块图；图内任何 chunk 出现的运行时
 * `import("./x.js")`，其目标必须也已在该图内（即已被某处静态引入，Rollup 会内联掉），否则构建失败。
 */

const STATIC_EDGE = /(?:^|[;}\n])\s*(?:import|export)\b[^;'"()\n]*?from\s*['"](\.[^'"]+\.js)['"]|(?:^|[;}\n])\s*import\s*['"](\.[^'"]+\.js)['"]/g;
const RUNTIME_IMPORT = /\bimport\(\s*['"](\.[^'"]+\.js)['"]\s*\)/g;

function resolveChunk(fromFile: string, spec: string): string | null {
  const target = path.resolve(path.dirname(fromFile), spec);
  return fs.existsSync(target) ? target : null;
}

/** 从 SW 入口沿静态 import 遍历，返回初始模块图（绝对路径集合）。 */
export function collectServiceWorkerModuleGraph(entryFile: string): Set<string> {
  const graph = new Set<string>();
  const queue: string[] = [entryFile];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (graph.has(file)) continue;
    graph.add(file);
    const code = fs.readFileSync(file, 'utf8');
    STATIC_EDGE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = STATIC_EDGE.exec(code)) !== null) {
      const target = resolveChunk(file, m[1] ?? m[2]);
      if (target && !graph.has(target)) queue.push(target);
    }
  }
  return graph;
}

/** 找出「SW 图内、运行时 import() 指向图外 chunk」的违规点。 */
export function findRuntimeImportViolations(graph: Set<string>): Array<{ chunk: string; spec: string }> {
  const violations: Array<{ chunk: string; spec: string }> = [];
  for (const file of graph) {
    const code = fs.readFileSync(file, 'utf8');
    RUNTIME_IMPORT.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RUNTIME_IMPORT.exec(code)) !== null) {
      const spec = m[1];
      const target = resolveChunk(file, spec);
      if (target && !graph.has(target)) violations.push({ chunk: path.basename(file), spec });
    }
  }
  return violations;
}

/**
 * 构建门禁入口。distDir 为扩展产物根目录（含 service-worker-loader.js）。
 * 找不到 SW 入口时只告警不失败（例如只做页面构建的场景）。
 */
export function assertSwStaticImportGate(distDir: string): void {
  const loader = path.join(distDir, 'service-worker-loader.js');
  if (!fs.existsSync(loader)) {
    console.warn('[build] service-worker-loader.js 不存在，跳过 SW 运行时 import() 门禁');
    return;
  }
  const entrySpec = /import\s*['"](\.[^'"]+\.js)['"]/.exec(fs.readFileSync(loader, 'utf8'))?.[1];
  if (!entrySpec) throw new Error('[build] 无法从 service-worker-loader.js 解析 SW 入口 chunk');
  const entry = path.resolve(distDir, entrySpec);
  if (!fs.existsSync(entry)) throw new Error(`[build] SW 入口 chunk 缺失: ${entrySpec}`);

  const graph = collectServiceWorkerModuleGraph(entry);
  const violations = findRuntimeImportViolations(graph);
  if (violations.length > 0) {
    const detail = violations.map(v => `  - ${v.chunk} 运行时 import(${v.spec})`).join('\n');
    throw new Error(
      `[build] SW 模块图存在运行时动态 import 的图外 chunk（MV3 service worker 会直接拒绝，` +
      `懒加载等于静默失效，必须改为静态 import）：\n${detail}`,
    );
  }
  console.log(`[build] SW 运行时 import() 静态可达性 gate passed（图内 ${graph.size} 个 chunk，无图外懒加载）.`);
}
